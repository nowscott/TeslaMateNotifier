/**
 * HTML 模板消息（Pushplus template=html）：信息卡片 + 指标卡 + 路线图，比 markdown 更好看。
 * 样式全部内联，适配微信内置浏览器（不依赖 <style> / JS / 外链图片）。
 */
import { config } from '../config.js';
import { f0, f1, f2, fmtDur } from '../format.js';
import { landmarksAlong, zhPlace } from '../geo.js';
import { buildRouteMapHtml } from '../map.js';
import type { ChargeRow } from '../repos/charges.js';
import { fetchDriveTrack, type TripRow } from '../repos/drives.js';
import type { OutgoingMessage } from './types.js';
import type { DailyKm } from '../repos/reports.js';
import type { WeeklyData } from './weekly.js';

const FONT = "-apple-system,BlinkMacSystemFont,'PingFang SC','Helvetica Neue',Arial,sans-serif";
const BLUE = '#2563eb';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function wrap(inner: string): string {
  return `<div style="font-family:${FONT};color:inherit;font-size:15px;line-height:1.55;">${inner}</div>`;
}

function headerBig(text: string): string {
  return `<div style="font-size:24px;font-weight:800;color:inherit;letter-spacing:-0.3px;line-height:1.35;">${text}</div>`;
}

function metaLine(text: string): string {
  return `<div style="color:#8a94a6;font-size:13px;margin-top:3px;">${text}</div>`;
}

function infoLine(text: string): string {
  return `<div style="font-size:14px;color:inherit;opacity:0.86;margin-top:8px;">${text}</div>`;
}

/** 一个小指标卡（表格单元格，兼容性比 flex 好） */
function metricCell(label: string, value: string, unit = '', sub = ''): string {
  const unitHtml = unit ? `<span style="font-size:11px;font-weight:400;color:#8a94a6;"> ${esc(unit)}</span>` : '';
  const subHtml = sub ? `<div style="font-size:11px;color:#8a94a6;line-height:1.4;margin-top:2px;">${esc(sub)}</div>` : '';
  return (
    `<div style="background:rgba(148,163,184,0.16);border-radius:12px;padding:10px 4px;text-align:center;box-sizing:border-box;">` +
    `<div style="font-size:12px;color:#8a94a6;">${esc(label)}</div>` +
    `<div style="font-size:19px;font-weight:700;color:inherit;line-height:1.3;margin-top:2px;white-space:nowrap;">${esc(value)}${unitHtml}</div>` +
    subHtml +
    `</div>`
  );
}

function metricsRow(cells: string[]): string {
  return (
    `<table style="width:100%;border-collapse:collapse;margin:12px 0 0;table-layout:fixed;"><tr>` +
    cells
      .map((c, i) => {
        const pl = i === 0 ? 0 : 3;
        const pr = i === cells.length - 1 ? 0 : 3;
        return `<td style="padding:0 ${pr}px 0 ${pl}px;vertical-align:top;">${c}</td>`;
      })
      .join('') +
    `</tr></table>`
  );
}

/** 通栏信息块（标题 + 主值 + 说明） */
function blockCard(label: string, value: string, sub = ''): string {
  return (
    `<div style="background:rgba(148,163,184,0.16);border-radius:12px;padding:10px 14px;margin-top:10px;">` +
    `<div style="font-size:12px;color:#8a94a6;">${esc(label)}</div>` +
    `<div style="font-size:19px;font-weight:700;color:inherit;line-height:1.4;margin-top:1px;">${esc(value)}</div>` +
    (sub ? `<div style="font-size:12px;color:#8a94a6;margin-top:1px;">${esc(sub)}</div>` : '') +
    `</div>`
  );
}

function btn(href: string, text: string, kind: 'primary' | 'ghost' = 'primary'): string {
  const style =
    kind === 'primary'
      ? `display:block;padding:11px 0;text-align:center;background:${BLUE};color:#ffffff;border-radius:10px;text-decoration:none;font-weight:600;font-size:14px;`
      : `display:block;padding:11px 0;text-align:center;background:rgba(148,163,184,0.2);color:inherit;border-radius:10px;text-decoration:none;font-weight:600;font-size:14px;`;
  return `<a href="${esc(href)}" style="${style}">${esc(text)}</a>`;
}

function buttons(list: string[]): string {
  if (list.length === 1) return `<div style="margin-top:14px;">${list[0]}</div>`;
  return (
    `<table style="width:100%;border-collapse:collapse;margin:14px 0 0;table-layout:fixed;"><tr>` +
    list
      .map((b, i) => {
        const pl = i === 0 ? 0 : 3;
        const pr = i === list.length - 1 ? 0 : 3;
        return `<td style="padding:0 ${pr}px 0 ${pl}px;vertical-align:top;">${b}</td>`;
      })
      .join('') +
    `</tr></table>`
  );
}

// ---------------- 单次行程 ----------------

export async function buildTripHtmlMessage(t: TripRow): Promise<OutgoingMessage> {
  const km = t.distance;
  const mins = t.durationMin;
  const avg = mins > 0 ? km / (mins / 60) : 0;

  const parts: string[] = [];
  parts.push(headerBig(`${f1(km)} km · ${fmtDur(mins)}`));
  parts.push(metaLine(`🕐 ${esc(t.startLocal)} – ${esc(t.endLocal)}`));

  // 三张等结构指标卡（标签 + 数值，无副标题），高度天然一致
  const cells: string[] = [metricCell('全程均速', f0(avg), 'km/h')];
  if (t.movingAvgSpeed > 0) cells.push(metricCell('行驶均速', f0(t.movingAvgSpeed), 'km/h'));
  cells.push(metricCell('最高时速', f0(t.speedMax), 'km/h'));
  parts.push(metricsRow(cells));

  // 电量与续航：单独一栏，电量变化 + 表显变化 + 实际里程/达成率
  if (t.startBattery >= 0 && t.endBattery >= 0) {
    const b0 = t.startBattery;
    const b1 = t.endBattery;
    const drop = b0 - b1;
    const sign = drop > 0 ? '−' : drop < 0 ? '+' : '';
    const badge =
      drop === 0
        ? ''
        : `<span style="display:inline-block;padding:1px 8px;border-radius:10px;background:rgba(37,99,235,0.16);color:#3b82f6;font-size:13px;font-weight:700;line-height:1.5;white-space:nowrap;">${sign}${Math.abs(drop)}%</span>`;
    let rows = '';
    if (t.startRange > 0 && t.endRange > 0) {
      const dRange = t.startRange - t.endRange;
      const rsign = Math.abs(dRange)<0.05?'':dRange>0?'−':'+';
      rows += `<div style="font-size:13px;color:inherit;opacity:0.85;margin-top:3px;">表显续航 <b style="opacity:1;">${f1(t.startRange)} → ${f1(t.endRange)} km</b>（${rsign}${f1(Math.abs(dRange))} km）</div>`;
      const parts3: string[] = [`实际行驶 <b>${f1(km)} km</b>`];
      if (dRange > 0 && km > 0) {
        const rate = (km / dRange) * 100;
        parts3.push(`续航达成率 <b>${f0(rate)}%</b>`);
      }
      if (drop > 0 && km > 0) parts3.push(`每 1% 电量约 <b>${f1(km / drop)} km</b>`);
      rows += `<div style="font-size:12px;color:#8a94a6;margin-top:2px;">${parts3.join(' · ')}</div>`;
    } else if (drop !== 0) {
      rows += `<div style="font-size:13px;color:inherit;opacity:0.85;margin-top:3px;">实际行驶 <b style="opacity:1;">${f1(km)} km</b>${drop > 0 ? ` · 每 1% 电量约 <b style="opacity:1;">${f1(km / drop)} km</b>` : ''}</div>`;
    }
    parts.push(
      `<div style="background:rgba(148,163,184,0.16);border-radius:12px;padding:10px 14px;margin-top:10px;">` +
        `<div style="font-size:12px;color:#8a94a6;">🔋 电量</div>` +
        `<table style="border-collapse:collapse;margin-top:1px;"><tr>` +
        `<td style="padding:0;vertical-align:middle;font-size:21px;font-weight:700;line-height:1.25;white-space:nowrap;">${b0}% → ${b1}%</td>` +
        (badge ? `<td style="padding:0 0 0 8px;vertical-align:middle;">${badge}</td>` : '') +
        `</tr></table>` +
        rows +
        `</div>`,
    );
  }

  // 行驶信息：功率/动能回收、海拔爬升下降、车内外温度
  const infoRows: string[] = [];
  if (t.powerMax != null && t.powerMax > 0) {
    let row = `⚡ 峰值功率 <b>${f0(t.powerMax)} kW</b>`;
    if (t.powerMin != null && t.powerMin < 0) row += ` · 最大动能回收 <b>${f0(Math.abs(t.powerMin))} kW</b>`;
    infoRows.push(row);
  }
  if ((t.ascent != null && t.ascent > 0) || (t.descent != null && t.descent > 0)) {
    const bits: string[] = [];
    if (t.ascent != null) bits.push(`爬升 <b>${f0(t.ascent)} m</b>`);
    if (t.descent != null) bits.push(`下降 <b>${f0(t.descent)} m</b>`);
    infoRows.push(`⛰ 海拔 ${bits.join(' · ')}`);
  }
  if (t.outsideTemp != null || t.insideTemp != null) {
    const bits: string[] = [];
    if (t.outsideTemp != null) bits.push(`车外 <b>${f1(t.outsideTemp)}°C</b>`);
    if (t.insideTemp != null) bits.push(`车内 <b>${f1(t.insideTemp)}°C</b>`);
    infoRows.push(`🌡 温度 ${bits.join(' · ')}`);
  }
  if (infoRows.length) {
    parts.push(
      `<div style="background:rgba(148,163,184,0.16);border-radius:12px;padding:10px 14px;margin-top:10px;">` +
        `<div style="font-size:12px;color:#8a94a6;">🚘 行驶信息</div>` +
        `<div style="font-size:13px;line-height:1.95;margin-top:1px;">${infoRows.map((x) => `<div>${x}</div>`).join('')}</div>` +
        `</div>`,
    );
  }

  const start = t.startGeofence || (await zhPlace(t.startLat, t.startLon, t.startAddress));
  const end = t.endGeofence || (await zhPlace(t.endLat, t.endLon, t.endAddress));
  parts.push(infoLine(`📍 <b>${esc(start)}</b> → <b>${esc(end)}</b>`));

  const track = await fetchDriveTrack(t.id);
  const landmarks = await landmarksAlong(track, start, end);
  const head = (x: string) => x.split(' · ')[0].trim();
  const mapHtml = buildRouteMapHtml(track, {
    startLabel: head(start),
    endLabel: head(end),
    waypoints: landmarks.map((l) => ({ frac: l.frac, label: head(l.label) })),
  });
  if (mapHtml) parts.push('<!--route-->'+mapHtml+'<!--endroute-->');
  if (landmarks.length) {
    const chain = [head(start), ...landmarks.map((l) => head(l.label)), head(end)];
    parts.push(
      `<div style="font-size:13px;color:inherit;opacity:0.88;margin-top:8px;line-height:1.6;">🛤 途经：${chain.map((x, i) => (i === 0 || i === chain.length - 1 ? esc(x) : `<b>${esc(x)}</b>`)).join(' <span style="color:#8a94a6;">→</span> ')}</div>`,
    );
  }

  parts.push(buttons([btn(`${config.teslamateUrl}/drives/${t.id}`, '在 TeslaMate 查看本次行程')]));

  return {
    title: `🚗 行程结束 · ${f1(km)} km · ${fmtDur(mins)}`,
    content: wrap(parts.join('')),
    template: 'html',
  };
}

// ---------------- 充电 ----------------

async function chargePlace(r: ChargeRow): Promise<string> {
  return r.geofenceName || (await zhPlace(r.lat, r.lon, r.addressName, true));
}

/** 进度条（表格实现，微信兼容性最稳）：start% 蓝色 + 新增绿色 + 剩余灰色 */
function batteryBar(startPct: number, endPct: number, withStart = true): string {
  const b0 = Math.max(0, Math.min(100, startPct));
  const b1 = Math.max(b0, Math.min(100, endPct));
  const cells: string[] = [];
  if (withStart && b0 > 0) {
    cells.push(`<td style="width:${b0}%;height:10px;background:#93c5fd;border-radius:5px 0 0 5px;font-size:0;line-height:0;">&nbsp;</td>`);
  }
  if (b1 > b0) {
    const radius = withStart && b0 > 0 ? '0' : b1 >= 100 ? '5px' : '5px 0 0 5px';
    cells.push(`<td style="width:${b1 - b0}%;height:10px;background:#22c55e;border-radius:${radius};font-size:0;line-height:0;">&nbsp;</td>`);
  }
  if (b1 < 100) {
    const radius = b1 === 0 ? '5px' : '0 5px 5px 0';
    cells.push(`<td style="width:${100 - b1}%;height:10px;background:rgba(148,163,184,0.35);border-radius:${radius};font-size:0;line-height:0;">&nbsp;</td>`);
  }
  if (!cells.length) return '';
  return `<table style="width:100%;border-collapse:collapse;table-layout:fixed;margin-top:10px;"><tr>${cells.join('')}</tr></table>`;
}

/** 明细行：左标签右值 */
function detailTable(rows: string[]): string {
  if (!rows.length) return '';
  return (
    `<table style="width:100%;border-collapse:collapse;margin-top:10px;font-size:13px;line-height:1.5;">` +
    rows.map((r) => `<tr><td style="padding:6px 0;border-bottom:1px solid rgba(148,163,184,0.22);">${r}</td></tr>`).join('') +
    `</table>`
  );
}

function kv(label: string, value: string): string {
  return (
    `<table style="width:100%;border-collapse:collapse;"><tr>` +
    `<td style="color:#8a94a6;font-size:13px;">${label}</td>` +
    `<td style="text-align:right;color:inherit;font-weight:600;font-size:13px;">${value}</td>` +
    `</tr></table>`
  );
}

export async function buildChargeStartHtmlMessage(r: ChargeRow): Promise<OutgoingMessage> {
  const b0 = r.startBattery;
  const title = b0 >= 0 ? `🔌 开始充电 · 电量 ${b0}%` : '🔌 开始充电';
  const loc = await chargePlace(r);

  const parts: string[] = [];
  parts.push(headerBig(b0 >= 0 ? `🔌 电量 ${b0}%` : '🔌 开始充电'));
  parts.push(metaLine(`🕐 ${esc(r.startLocal)} 开始`));
  if (b0 >= 0) parts.push(batteryBar(0, b0, false));

  const cells: string[] = [];
  if (b0 >= 0) cells.push(metricCell('当前电量', `${b0}%`));
  if (r.startRange > 0) cells.push(metricCell('表显续航', f0(r.startRange), 'km'));
  if (cells.length) parts.push(metricsRow(cells));

  parts.push(
    `<div style="background:rgba(245,158,11,0.14);border-radius:12px;padding:10px 14px;margin-top:10px;font-size:14px;color:inherit;line-height:1.5;">` +
      `<div style="font-size:12px;color:#d97706;">📍 充电地点</div>` +
      `<div style="font-weight:700;color:inherit;margin-top:2px;">${esc(loc)}</div>` +
      `</div>`,
  );
  parts.push(buttons([btn(`${config.teslamateUrl}/charging-processes/${r.id}`, '在 TeslaMate 查看充电详情')]));

  return { title, content: wrap(parts.join('')), template: 'html' };
}

export async function buildChargeEndHtmlMessage(r: ChargeRow): Promise<OutgoingMessage> {
  const { energyAdded: added, durationMin: mins, peakPower: peak, startBattery: b0, endBattery: b1 } = r;
  const title = `⚡ 充电完成 · +${f1(added)} kWh · ${fmtDur(mins)}`;
  const loc = await chargePlace(r);

  const parts: string[] = [];
  if (b0 >= 0 && b1 >= 0) {
    parts.push(
      headerBig(`🔋 ${b0}% → ${b1}% <span style="font-size:16px;color:#16a34a;font-weight:700;">+${b1 - b0}%</span>`),
    );
    parts.push(batteryBar(b0, b1));
  } else {
    parts.push(headerBig('⚡ 充电完成'));
  }
  parts.push(metaLine(`🕐 ${esc(r.startLocal)} – ${esc(r.endLocal)}`));

  const avgPower = mins > 0 && added > 0 ? added / (mins / 60) : 0;
  const cells: string[] = [
    metricCell('充入', f2(added), 'kWh', avgPower > 0 ? `平均 ${f0(avgPower)} kW` : ''),
    metricCell('用时', fmtDur(mins)),
  ];
  if (peak > 0) cells.push(metricCell('峰值功率', f0(peak), 'kW'));
  parts.push(metricsRow(cells));

  const rows: string[] = [];
  rows.push(kv('📍 充电地点', `<span style="font-weight:600;">${esc(loc)}</span>`));
  if (r.startRange > 0 && r.endRange > 0) {
    rows.push(
      kv('🛣 表显续航', `${f0(r.startRange)} → ${f0(r.endRange)} km <span style="color:#16a34a;">+${f0(r.endRange - r.startRange)}</span>`),
    );
  }
  if (r.energyUsed > added && added > 0) {
    rows.push(kv('🔌 车端记录输入', `${f2(r.energyUsed)} kWh`));
  }
  if (r.cost) {
    const c = Number(r.cost);
    if (Number.isFinite(c) && c > 0) {
      const unit = added > 0 ? ` <span style="color:#8a94a6;font-weight:400;">约 ¥${f2(c / added)}/kWh</span>` : '';
      rows.push(kv('💰 费用', `¥${f2(c)}${unit}`));
    }
  }
  parts.push(
    `<div style="background:rgba(148,163,184,0.10);border-radius:12px;padding:4px 14px 6px;margin-top:12px;">${detailTable(rows)}</div>`,
  );
  parts.push(buttons([btn(`${config.teslamateUrl}/charging-processes/${r.id}`, '在 TeslaMate 查看充电详情')]));

  return { title, content: wrap(parts.join('')), template: 'html' };
}

// ---------------- 周报 ----------------

function signed(diff: number, digits: number): string {
  const sign = diff >= 0 ? '+' : '−';
  return `${sign}${digits === 0 ? f0(Math.abs(diff)) : f1(Math.abs(diff))}`;
}

/** 周报里的大数字卡（两列并排） */
function bigStatCard(label: string, value: string, unit: string, sub: string, tint: string): string {
  return (
    `<div style="background:${tint};border-radius:12px;padding:12px 12px 10px;box-sizing:border-box;">` +
    `<div style="font-size:12px;color:#8a94a6;">${label}</div>` +
    `<div style="font-size:24px;font-weight:800;color:inherit;line-height:1.25;margin-top:2px;white-space:nowrap;">${value}<span style="font-size:12px;font-weight:500;color:#8a94a6;"> ${unit}</span></div>` +
    `<div style="font-size:11px;color:#8a94a6;line-height:1.5;margin-top:3px;">${sub}</div>` +
    `</div>`
  );
}

/** 每日里程柱状图（纯 div，无 SVG） */
function dailyChart(daily: DailyKm[], nowWeekday: number): string {
  const labels = ['一', '二', '三', '四', '五', '六', '日'];
  const max = Math.max(1, ...daily.map((d) => d.km));
  const MAX_H = 54;
  const cols = daily
    .map((d) => {
      const h = d.km > 0 ? Math.max(4, Math.round((d.km / max) * MAX_H)) : 2;
      const isToday = d.weekday === nowWeekday;
      const bg = d.km <= 0 ? 'rgba(148,163,184,0.35)' : isToday ? '#1d4ed8' : '#60a5fa';
      const val = d.km > 0 ? f0(d.km) : '';
      return (
        `<td style="vertical-align:bottom;text-align:center;padding:0 3px;">` +
        `<div style="font-size:10px;color:#8a94a6;height:14px;line-height:14px;">${val}</div>` +
        `<div style="height:${h}px;background:${bg};border-radius:4px 4px 0 0;width:70%;max-width:22px;margin:0 auto;"></div>` +
        `<div style="font-size:11px;color:${isToday ? '#1d4ed8;font-weight:700' : '#8a94a6'};padding-top:4px;">${labels[d.weekday]}</div>` +
        `</td>`
      );
    })
    .join('');
  return (
    `<div style="background:rgba(148,163,184,0.10);border-radius:12px;padding:10px 10px 8px;margin-top:10px;">` +
    `<div style="font-size:12px;color:#8a94a6;padding-left:4px;">🚗 每日里程（km）</div>` +
    `<table style="width:100%;border-collapse:collapse;table-layout:fixed;margin-top:6px;"><tr>${cols}</tr></table>` +
    `</div>`
  );
}

function cmpLine(label: string, prev: number, cur: number, unit: string, digits: number): string {
  const diff = cur - prev;
  const color = diff > 0 ? '#16a34a' : diff < 0 ? '#dc2626' : '#8a94a6';
  const digitsUnit = digits === 0 ? f0 : f1;
  return (
    `<div style="margin-top:4px;">${label} ` +
    `<span style="color:#8a94a6;">${digitsUnit(prev)} → ${digitsUnit(cur)} ${unit}</span> ` +
    `<span style="color:${color};font-weight:600;">（${signed(diff, digits)} ${unit}）</span></div>`
  );
}

export function buildWeeklyHtmlMessage(d: WeeklyData): OutgoingMessage {
  const { cur, prev, ccur, cprev, longest, position } = d;
  const parts: string[] = [];

  parts.push(
    `<div style="font-size:13px;color:#8a94a6;font-weight:600;letter-spacing:0.5px;">📊 用车概览 · ${esc(d.dateRange)}</div>`,
  );

  // 里程 + 充电：两张并排大数字卡（合并展示）
  const driveSub = cur.n > 0 ? `${cur.n} 次行程 · ${fmtDur(cur.minutes)}` : '本期暂无行程';
  let chargeSub = '本期暂无充电';
  if (ccur.n > 0) {
    chargeSub = `${ccur.n} 次充电`;
    if (ccur.costed === ccur.n && ccur.cost > 0) {
      chargeSub += ` · ¥${f2(ccur.cost)}`;
    } else if (ccur.costed > 0) {
      chargeSub += ` · 已记 ¥${f2(ccur.cost)}`;
    }
    if(ccur.receipts) chargeSub+=` · 订单计费 ${ccur.billed.toFixed(3)} kWh（${ccur.receipts}次）`;
    if (ccur.estimates) chargeSub += ` · 暂估 ¥${f2(ccur.estimated)}`;
  }
  parts.push(
    `<table style="width:100%;border-collapse:collapse;margin:10px 0 0;table-layout:fixed;"><tr>` +
      `<td style="width:50%;padding:0 3px 0 0;vertical-align:top;">${bigStatCard('🚗 里程', f0(cur.km), 'km', driveSub, 'rgba(37,99,235,0.14)')}</td>` +
      `<td style="width:50%;padding:0 0 0 3px;vertical-align:top;">${bigStatCard('⚡ 充入', f2(ccur.kwh), 'kWh', chargeSub, 'rgba(34,197,94,0.14)')}</td>` +
      `</tr></table>`,
  );

  // 每日里程柱状图
  const daily = d.daily ?? [];
  if (daily.length === 7) {
    parts.push(dailyChart(daily, d.weekday));
  }

  // 亮点 + 对比前一周
  const rows: string[] = [];
  if (cur.n > 0) {
    if (longest) {
      const avg = (longest.distance / Math.max(longest.minutes, 1)) * 60;
      rows.push(
        `<div>📍 <b>最远一趟</b> ${f1(longest.distance)} km · ${esc(longest.startLocal)} · 均速 ${f0(avg)} km/h</div>`,
      );
    }
    rows.push(`<div>🚀 <b>最高时速</b> ${f0(cur.vmax)} km/h</div>`);
  }
  const cmpRows: string[] = [];
  cmpRows.push(prev.n > 0 ? cmpLine('里程', prev.km, cur.km, 'km', 0) : '<div style="margin-top:4px;">里程：前一周无行程记录</div>');
  cmpRows.push(cprev.n > 0 ? cmpLine('充电', cprev.kwh, ccur.kwh, 'kWh', 1) : '<div style="margin-top:4px;">充电：前一周无充电记录</div>');
  parts.push(
    `<div style="background:rgba(148,163,184,0.10);border-radius:12px;padding:10px 14px;margin-top:10px;font-size:13px;color:inherit;line-height:1.8;">` +
      rows.join('') +
      `<div style="margin-top:6px;padding-top:6px;border-top:1px solid rgba(148,163,184,0.22);color:inherit;"><b>📈 对比前一周</b>${cmpRows.join('')}</div>` +
      `</div>`,
  );

  // 车辆状态
  if (position) {
    parts.push(
      `<div style="background:rgba(148,163,184,0.10);border-radius:12px;padding:10px 14px;margin-top:10px;">` +
        `<div style="font-size:12px;color:#8a94a6;">🔋 车辆状态</div>` +
        `<div style="font-size:19px;font-weight:700;color:inherit;line-height:1.4;margin-top:1px;">电量 ${position.battery}% · 表显 ${f0(position.rangeKm)} km</div>` +
        batteryBar(0, position.battery, false) +
        `<div style="font-size:12px;color:#8a94a6;margin-top:6px;">总里程 ${f0(position.odometer)} km · 🕐 ${esc(position.updatedAt)} 更新</div>` +
        `</div>`,
    );
  } else {
    parts.push(blockCard('🔋 车辆状态', '暂无车辆数据（车辆可能长时间休眠）'));
  }

  parts.push(
    buttons([btn(config.teslamateUrl, '打开 TeslaMate'), btn(config.grafanaUrl, 'Grafana 控制台', 'ghost')]),
  );

  return {
    title: `📊 ${d.carName} 周报 · ${d.dateRange}`,
    content: wrap(parts.join('')),
    template: 'html',
  };
}
