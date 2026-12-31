import { telemetry } from './alerts.js';
import { query, queryOne } from './db.js';
import { profile, type Profile } from './delivery.js';
import type { TripRow } from './repos/drives.js';
import type { ChargeRow } from './repos/charges.js';
import type { OutgoingMessage } from './messages/types.js';
import { fmtLocalDateTime } from './time.js';
import { energyBreakdown, estimate, stopLabels, summarizeSegments } from './charging.js';

export function append(msg: OutgoingMessage, lines: string[]) {
  if (!lines.length) return msg;
  if (msg.markdown) msg.markdown += '\n\n' + lines.join('  \n');
  if (msg.template === 'html') {
    const safe = lines
      .filter((x) => !(x.startsWith('实驶 ') && msg.content.includes('续航达成率')))
      .map((s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'));
    if (!safe.length) return msg;
    msg.content +=
      '<div style="padding:12px;line-height:1.8;font-size:14px;background:#f1f5f9;color:#243245;border-radius:12px">' +
      safe.join('<br>') +
      '</div>';
  } else msg.content += '\n\n' + lines.join('  \n');
  return msg;
}

// 逐段积分，保留能量回收，超过一分钟的空档不外推。
export const energySql = `select drive_id, sum((power+prev)*seconds/7200.0)::float8 kwh,
  sum(seconds)::float8 covered from (
    select drive_id,power,lag(power) over w prev,extract(epoch from date-lag(date) over w) seconds
    from positions where drive_id in (select id from selected)
    window w as (partition by drive_id order by date,id)
  ) p where seconds between 0 and 60 and power is not null and prev is not null group by drive_id`;

export function price(p: Profile, hour: number) {
  return p.prices?.[p.prices.length === 1 ? 0 : hour];
}

export async function tripDetails(t: TripRow) {
  const p = profile(t.carId);
  const lines: string[] = [];
  const drop = t.startRange - t.endRange;
  if (drop > 0 && t.endRange > 0)
    lines.push(
      `实驶 ${t.distance.toFixed(1)} km · 表显消耗 ${drop.toFixed(1)} km · 达成率 ${((100 * t.distance) / drop).toFixed(0)}%`,
    );
  const row = await queryOne<{ kwh: number; covered: number; minutes: number; n: number }>(
    `
    with selected as (select * from drives where id=$1), energy as (${energySql})
    select kwh,covered,avg(h.duration_min)::float8 minutes,count(h.id)::int n
    from selected d left join energy on d.id=drive_id
    left join drives h on h.car_id=d.car_id and h.start_date<d.start_date and h.end_date is not null
      and coalesce(-h.start_geofence_id,h.start_address_id)=coalesce(-d.start_geofence_id,d.start_address_id)
      and coalesce(-h.end_geofence_id,h.end_address_id)=coalesce(-d.end_geofence_id,d.end_address_id)
    group by kwh,covered`,
    [t.id],
  );
  if (row && row.covered > 0 && row.covered >= t.durationMin * 48 && t.distance > 0) {
    const rate = price(p, Number(t.startLocal.slice(6, 8)));
    lines.push(
      `采样估算 ${row.kwh.toFixed(2)} kWh · ${((row.kwh * 100) / t.distance).toFixed(1)} kWh/100 km` +
        (rate !== undefined ? ` · 约 ¥${(Math.max(row.kwh, 0) * rate).toFixed(2)}` : ''),
    );
  }
  if (row?.n && row.minutes != null)
    lines.push(
      `同路线历史 ${row.n} 次均值 ${row.minutes.toFixed(0)} 分 · 本次${t.durationMin > row.minutes ? '慢' : '快'} ${Math.abs(t.durationMin - row.minutes).toFixed(0)} 分`,
    );
  const home = p.home ?? '家',
    work = p.work ?? '公司';
  if (t.startGeofence === home && t.endGeofence === work) lines.push('通勤 · 上班');
  if (t.startGeofence === work && t.endGeofence === home) lines.push('通勤 · 下班');
  return lines;
}

interface Sample {
  kw: number;
  level: number;
  hour: number;
  added: number;
  ts: number;
}
export function chargeMetrics(r: ChargeRow, samples: Sample[], p: Profile) {
  const lines: string[] = [];
  const last = samples.at(-1);
  if (!r.ended) {
    if (p.target) lines.push('配置目标 ' + p.target + '%');
    if (last && p.target && last.level != null && p.target > last.level && last.kw > 0) {
      const capacity =
        p.capacity ??
        (r.startBattery >= 0 && last.level - r.startBattery >= 2
          ? (100 * last.added) / (last.level - r.startBattery)
          : 0);
      if (capacity > 0)
        lines.push(
          '按当前功率预计完成 ' +
            fmtLocalDateTime(new Date(last.ts + (36000 * capacity * (p.target - last.level)) / last.kw)),
        );
    }
    return lines;
  }
  if (r.energyUsed > 0) {
    if (r.durationMin > 0) lines.push(`平均输入功率 ${((r.energyUsed * 60) / r.durationMin).toFixed(1)} kW`);
    if (r.energyAdded > 0 && r.energyAdded <= r.energyUsed)
      lines.push(
        `损耗 ${(r.energyUsed - r.energyAdded).toFixed(2)} kWh · 效率 ${((100 * r.energyAdded) / r.energyUsed).toFixed(1)}%`,
      );
  }
  const receipt = p.receipts?.[r.id];
  if (receipt) {
    lines.push(
      `订单实付 ¥${receipt.paid.toFixed(2)} · 计费 ${receipt.kwh.toFixed(3)} kWh · 均价 ¥${(receipt.paid / receipt.kwh).toFixed(4)}/kWh`,
    );
    if (receipt.reason) lines.push(`结束原因 ${stopLabels[receipt.reason] ?? stopLabels.unknown}`);
    lines.push(...energyBreakdown(receipt.kwh, r.energyUsed, r.energyAdded));
  }
  const stationPlan = p.stationTariffs?.[r.geofenceName] ?? p.stationTariffs?.[r.addressName];
  const single = p.chargePrices?.[r.id];
  if (single !== undefined && !receipt && !r.cost && r.energyUsed > 0)
    lines.push(
      `单次暂估 ¥${(r.energyUsed * single).toFixed(2)}（输入 ${r.energyUsed.toFixed(2)} kWh × ¥${single}/kWh）`,
    );
  if (samples.length) {
    const peak = Math.max(1, r.peakPower);
    const step = Math.ceil(samples.length / 32);
    const bars = [];
    for (let i = 0; i < samples.length; i += step) {
      const group = samples.slice(i, i + step);
      const mean = group.reduce((s, x) => s + x.kw, 0) / group.length;
      bars.push('▁▂▃▄▅▆▇█'[Math.min(7, Math.round((mean * 7) / peak))]);
    }
    lines.push('功率趋势 ' + bars.join(''));
    if (!receipt && !r.cost && r.energyUsed > 0) {
      if (stationPlan) {
        try {
          const cost = estimate(samples, r.energyUsed, r.energyAdded, stationPlan);
          if (cost !== undefined)
            lines.push(`按「${r.geofenceName || r.addressName}」站点电价估算 ¥${cost.toFixed(2)}`);
        } catch {
          /* 配置校验已保证格式，忽略异常 */
        }
      } else if (single === undefined && p.prices && p.prices.every((x) => Number.isFinite(x))) {
        const cost = estimate(samples, r.energyUsed, r.energyAdded, p.prices);
        if (cost !== undefined) lines.push('按分时电价估算 ¥' + cost.toFixed(2));
      }
    }
    lines.push(...summarizeSegments(samples));
  }
  return lines;
}

export async function chargeDetails(r: ChargeRow) {
  const samples = await query<Sample>(
    `select coalesce(charger_power,0)::float8 kw,battery_level as "level",
    extract(hour from date+interval '8 hours')::int as "hour", charge_energy_added::float8 added,
    extract(epoch from date)::float8*1000 ts from charges where charging_process_id=$1 order by date,id`,
    [r.id],
  );
  const f = telemetry(r.carId).fields;
  if (!r.ended && f.charging_state === 'Charging' && f.charge_limit_soc) {
    const lines = ['车辆目标 ' + f.charge_limit_soc + '%'];
    if (Number(f.time_to_full_charge) > 0)
      lines.push(
        '车辆预计完成 ' + fmtLocalDateTime(new Date(Date.now() + Number(f.time_to_full_charge) * 3600000)),
      );
    return lines;
  }
  return chargeMetrics(r, samples, profile(r.carId));
}
