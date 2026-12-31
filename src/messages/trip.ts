import { config } from '../config.js';
import { f0, f1, fmtDur } from '../format.js';
import { zhPlace } from '../geo.js';
import type { TripRow } from '../repos/drives.js';
import type { OutgoingMessage } from './types.js';


/** 单次行程推送文案（与前版推送排版一致） */
export async function buildTripMessage(t: TripRow): Promise<OutgoingMessage> {
  const km = t.distance;
  const mins = t.durationMin;
  const avg = mins > 0 ? km / (mins / 60) : 0;

  const lines: string[] = [`### ${f1(km)} km · ${fmtDur(mins)}`, `🕐 ${t.startLocal} – ${t.endLocal}`, '', '---', ''];

  let speed = `**均速** ${f0(avg)} km/h`;
  if (t.movingAvgSpeed > 0) speed += `（行驶 ${f0(t.movingAvgSpeed)}）`;
  speed += ` · **最高** ${f0(t.speedMax)} km/h`;
  lines.push(`- 🚀 ${speed}`);

  // 电量 / 表显续航：只要起终点有数据就显示
  if (t.startBattery >= 0 && t.endBattery >= 0) {
    const drop = t.startBattery - t.endBattery;
    const sign = drop > 0 ? '−' : drop < 0 ? '+' : '';
    let bat = `**电量** ${t.startBattery}% → ${t.endBattery}%（${sign}${Math.abs(drop)}%）`;
    if (t.startRange > 0 && t.endRange > 0) {
      bat += ` · **表显** ${f0(t.startRange)} → ${f0(t.endRange)} km`;
    }
    lines.push(`- 🔋 ${bat}`);
  }

  const start = t.startGeofence || (await zhPlace(t.startLat, t.startLon, t.startAddress));
  const end = t.endGeofence || (await zhPlace(t.endLat, t.endLon, t.endAddress));
  lines.push(`- 📍 **${start}** → **${end}**`);
  lines.push('');
  lines.push(`[在 TeslaMate 查看本次行程 →](${config.teslamateUrl}/drives/${t.id})`);

  return {
    title: `🚗 行程结束 · ${f1(km)} km · ${fmtDur(mins)}`,
    content: lines.join('\n'),
    template: 'markdown',
  };
}