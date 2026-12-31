import { query, queryOne } from '../db.js';
import { config } from '../config.js';
import { deliver, profile } from '../delivery.js';
import { append, energySql } from '../metrics.js';
import { chargeStats, driveStats, longestDrive, type CarRow } from '../repos/reports.js';
import { cstDateKey, CST_OFFSET_MS, utcNaive } from '../time.js';
import type { StateStore } from '../state.js';
import type { OutgoingMessage } from '../messages/types.js';

export type Period = 'monthly' | 'yearly' | 'family';
const DAY = 86400000;
export function period(now: Date, kind: Period) {
  const d = new Date(+now + CST_OFFSET_MS);
  const year = d.getUTCFullYear(),
    month = d.getUTCMonth();
  const annual = kind === 'yearly';
  const start = new Date(Date.UTC(annual ? year - 1 : year, annual ? 0 : month - 1, 1) - CST_OFFSET_MS);
  const end = new Date(Date.UTC(year, annual ? 0 : month, 1) - CST_OFFSET_MS);
  return { start, end, key: cstDateKey(start).slice(0, annual ? 4 : 7) };
}

export async function costs(
  id: number,
  start: string,
  end: string,
  km: number,
  recorded: number,
  count: number,
  costed: number,
) {
  const p = profile(id);
  const row = await queryOne<{ km: number; kwh: number; estimated: number }>(
    `
    with selected as (select id,distance,duration_min,start_date from drives where car_id=$1 and start_date>=$2 and start_date<$3),
    energy as (${energySql})
    select sum(distance)::float8 km,sum(kwh)::float8 kwh,
    sum(greatest(kwh,0)*($4::float8[])[1+extract(hour from start_date+interval '8 hours')::int])::float8 estimated
    from selected join energy on id=drive_id where covered>0 and covered>=duration_min*48`,
    [id, start, end, p.prices?.length === 1 ? Array(24).fill(p.prices[0]) : (p.prices ?? null)],
  );
  const lines: string[] = [];
  if (row && row.km > 0)
    lines.push(`采样估算 ${((100 * row.kwh) / row.km).toFixed(1)} kWh/100 km（覆盖 ${row.km.toFixed(1)} km）`);
  const estimate = row?.estimated;
  if (estimate != null && row && row.km > 0) {
    lines.push(`估算行驶电费 ¥${estimate.toFixed(2)} · ¥${(estimate / row.km).toFixed(3)}/km`);
    if (p.fuelPrice && p.fuelPer100)
      lines.push(`对比燃油车估算节省 ¥${((row.km * p.fuelPrice * p.fuelPer100) / 100 - estimate).toFixed(2)}`);
  } else if (km && count && costed === count)
    lines.push('当期充电支出 / 里程 ¥' + (recorded / km).toFixed(3) + '/km');
  return lines;
}

interface Visit {
  day: string;
  km: number;
  place: string;
  city: string;
  lat: number | null;
  lon: number | null;
}
export function footprint(visits: Visit[]) {
  const points = visits.filter((v) => v.lat != null && v.lon != null);
  if (!points.length) return [];
  const xs = points.map((v) => v.lon!),
    ys = points.map((v) => v.lat!);
  const west = Math.min(...xs),
    north = Math.max(...ys);
  const scale = Math.min(15 / (Math.max(...xs) - west || 0.0001), 7 / (north - Math.min(...ys) || 0.0001));
  const grid = Array.from({ length: 8 }, () => Array<string>(16).fill('·'));
  for (const v of points) grid[Math.round((north - v.lat!) * scale)][Math.round((v.lon! - west) * scale)] = '●';
  return ['年度到访足迹 · 北 ↑  东 →（● 终点）', ...grid.map((r) => r.join(''))];
}

async function highlights(id: number, start: Date, end: Date, annual: boolean) {
  const args = [id, utcNaive(start), utcNaive(end)];
  const visits = await query<Visit>(
    `select to_char(d.start_date+interval '8 hours','YYYY-MM-DD') as "day",
    d.distance::float8 km,coalesce(g.name,a.name,a.road,a.neighbourhood) place,a.city,
    p.latitude::float8 lat,p.longitude::float8 lon from drives d
    left join addresses a on a.id=d.end_address_id left join geofences g on g.id=d.end_geofence_id
    left join positions p on p.id=d.end_position_id
    where d.car_id=$1 and d.start_date>=$2 and d.start_date<$3 and d.end_date is not null`,
    args,
  );
  const days = new Map<string, number>(),
    places = new Map<string, number>(),
    cities = new Set<string>();
  for (const v of visits) {
    days.set(v.day, (days.get(v.day) ?? 0) + v.km);
    if (v.place) places.set(v.place, (places.get(v.place) ?? 0) + 1);
    if (v.city) cities.add(v.city);
  }
  const lines = ['每日里程 · · 无 / ░ <20 / ▒ <50 / ▓ <100 / █ ≥100 km'];
  let line = '';
  for (let t = +start; t < +end; t += DAY) {
    const day = cstDateKey(new Date(t));
    if (day.endsWith('-01')) {
      if (line) lines.push(line);
      line = day.slice(5, 7) + '月 ';
    }
    const km = days.get(day) ?? 0;
    line += km === 0 ? '·' : km < 20 ? '░' : km < 50 ? '▒' : km < 100 ? '▓' : '█';
  }
  lines.push(line);
  if (places.size)
    lines.push(
      '常去地点 ' +
        [...places]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5)
          .map(([k, n]) => k + ' ×' + n)
          .join('、'),
    );
  lines.push(cities.size ? `到访 ${cities.size} 城 · ${[...cities].slice(0, 15).join('、')}` : '未记录城市');
  if (annual) {
    lines.push(...footprint(visits));
    const health = await query<{ month: string; km: number }>(
      `select to_char(date+interval '8 hours','MM') as "month",
      percentile_cont(0.5) within group(order by rated_battery_range_km*100.0/battery_level)::float8 km
      from positions where car_id=$1 and date>=$2 and date<$3 and battery_level>=50 and rated_battery_range_km>0
      group by 1 order by 1`,
      args,
    );
    lines.push(
      health.length > 1
        ? '电池趋势参考 · 估算满电额定续航（非实测 SOH） ' +
            health.map((x) => x.month + '月 ' + x.km.toFixed(0) + 'km').join(' → ')
        : '电池趋势样本不足',
    );
  }
  return lines;
}

function feeText(n: number, cost: number, priced: number, estimated: number, estimates: number) {
  return (
    (priced ? ` · 已记 ¥${cost.toFixed(2)}` : '') +
    (estimates ? ` · ${estimates} 次暂估 ¥${estimated.toFixed(2)}` : '') +
    (n > priced + estimates ? ` · ${n - priced - estimates} 次未记费用` : '')
  );
}

export async function buildPeriod(
  kind: Period,
  list: CarRow[],
  now: Date,
  format: 'markdown' | 'html' = config.messages.format,
) {
  const { start, end, key } = period(now, kind);
  const from = utcNaive(start),
    to = utcNaive(end);
  const title = kind === 'family' ? '家庭月报' : list[0].name + (kind === 'monthly' ? ' 月报' : ' 年报');
  const msg: OutgoingMessage = { title: title + ' · ' + key, template: format, content: '' };
  const lines: string[] = [];
  let km = 0,
    kwh = 0,
    cost = 0,
    n = 0,
    priced = 0,
    estimated = 0,
    estimates = 0;
  for (const car of list) {
    const d = await driveStats(car.id, from, to),
      c = await chargeStats(car.id, from, to);
    km += d.km;
    kwh += c.kwh;
    cost += c.cost;
    n += c.n;
    priced += c.costed;
    estimated += c.estimated;
    estimates += c.estimates;
    lines.push(
      '🚗 ' + car.name + ' · ' + d.n + ' 次 · ' + d.km.toFixed(1) + ' km · ' + d.minutes + ' 分',
      `⚡ ${c.n} 次 · 充入 ${c.kwh.toFixed(2)} kWh` + feeText(c.n, c.cost, c.costed, c.estimated, c.estimates),
    );
    if (c.receipts) lines.push(`订单计费 ${c.billed.toFixed(3)} kWh（${c.receipts} 次）`);
    lines.push(...(await costs(car.id, from, to, d.km, c.cost, c.n, c.costed)));
    const longest = await longestDrive(car.id, from, to);
    if (longest) lines.push('最远行程 ' + longest.distance.toFixed(1) + ' km · ' + longest.startLocal);
    if (kind !== 'family') lines.push(...(await highlights(car.id, start, end, kind === 'yearly')));
  }
  if (kind === 'family')
    lines.unshift(
      `合计 ${km.toFixed(1)} km · ${kwh.toFixed(1)} kWh${feeText(n, cost, priced, estimated, estimates)}`,
    );
  return append(msg, lines);
}

export async function runPeriod(kind: Period, list: CarRow[], store: StateStore, now = new Date()) {
  const { key, end } = period(now, kind);
  const state = store.get();
  const due = +end + 8 * 3600000;
  if ((state.periods?.[kind] ?? '') >= key || +now < due || +now - due > config.weekly.catchUpHours * 3600000)
    return;
  await deliver(store.carId, kind, await buildPeriod(kind, list, now), store, key);
  (state.periods ??= {})[kind] = key;
  await store.save();
}
