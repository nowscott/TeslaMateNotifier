import { config } from '../config.js';
import { f0, f1, f2, fmtDur } from '../format.js';
import { zhPlace } from '../geo.js';
import type { ChargeRow } from '../repos/charges.js';
import type { OutgoingMessage } from './types.js';

async function chargePlace(r: ChargeRow): Promise<string> {
  // 充电场景优先显示围栏名，其次 POI 名
  return r.geofenceName || (await zhPlace(r.lat, r.lon, r.addressName, true));
}

/** 开始充电 */
export async function buildChargeStartMessage(r: ChargeRow): Promise<OutgoingMessage> {
  const b0 = r.startBattery;
  const title = b0 >= 0 ? `🔌 开始充电 · 电量 ${b0}%` : '🔌 开始充电';
  const loc = await chargePlace(r);
  const lines: string[] = [b0 >= 0 ? `### 电量 ${b0}%` : '### 开始充电', `🕐 ${r.startLocal} · 📍 ${loc}`, '', '---', ''];
  if (r.startRange > 0) lines.push(`- 🔋 **当前表显续航** ${f0(r.startRange)} km`);
  lines.push('');
  lines.push(`[在 TeslaMate 查看充电详情 →](${config.teslamateUrl}/charging-processes/${r.id})`);
  return { title, content: lines.join('\n'), template: 'markdown' };
}

/** 充电完成 */
export async function buildChargeEndMessage(r: ChargeRow): Promise<OutgoingMessage> {
  const { energyAdded: added, durationMin: mins, peakPower: peak, startBattery: b0, endBattery: b1 } = r;
  const title = `⚡ 充电完成 · +${f1(added)} kWh · ${fmtDur(mins)}`;
  const loc = await chargePlace(r);
  const head = b0 >= 0 && b1 >= 0 ? `### 🔋 电量 ${b0}% → ${b1}%（+${b1 - b0}%）` : '### ⚡ 充电完成';
  const lines: string[] = [head, `🕐 ${r.startLocal} – ${r.endLocal} · 📍 ${loc}`, '', '---', ''];

  lines.push(`- ⚡ **充入** ${f1(added)} kWh · **用时** ${fmtDur(mins)}`);

  const power: string[] = [];
  if (peak > 0) power.push(`**峰值功率** ${f0(peak)} kW`);
  if (mins > 0 && added > 0) power.push(`平均 ${f0(added / (mins / 60))} kW`);
  if (power.length) lines.push(`- 🚀 ${power.join(' · ')}`);

  if (r.startRange > 0 && r.endRange > 0) {
    lines.push(`- 🛣 **表显续航** ${f0(r.startRange)} → ${f0(r.endRange)} km（+${f0(r.endRange - r.startRange)} km）`);
  }
  if (r.cost) {
    const c = Number(r.cost);
    if (Number.isFinite(c)) lines.push(`- 💰 **费用** ¥${f2(c)}`);
  }
  lines.push('');
  lines.push(`[在 TeslaMate 查看充电详情 →](${config.teslamateUrl}/charging-processes/${r.id})`);
  return { title, content: lines.join('\n'), template: 'markdown' };
}