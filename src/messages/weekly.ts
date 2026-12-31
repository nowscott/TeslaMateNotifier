import { config } from '../config.js';
import { f0, f1, f2, fmtDur } from '../format.js';
import type { ChargeStats, DailyKm, DriveStats, LatestPosition, LongestDrive } from '../repos/reports.js';
import { fmtLocalDate } from '../time.js';
import type { OutgoingMessage } from './types.js';

export interface WeeklyData {
  carName: string;
  weekday: number;
  dateRange: string; // MM/DD–MM/DD
  cur: DriveStats;
  prev: DriveStats;
  ccur: ChargeStats;
  cprev: ChargeStats;
  longest: LongestDrive | null;
  position: LatestPosition | null;
  /** 本周每日里程（周一为 0），可缺省 */
  daily?: DailyKm[];
}

function signed(diff: number, digits: number): string {
  const sign = diff >= 0 ? '+' : '−';
  const abs = digits === 0 ? f0(Math.abs(diff)) : f1(Math.abs(diff));
  return `${sign}${abs}`;
}

/** 周报：里程和充电合并到「用车概览」+ 同一行对比前一周 */
export function buildWeeklyMessage(d: WeeklyData): OutgoingMessage {
  const { cur, prev, ccur, cprev, longest, position } = d;
  const lines: string[] = ['### 📊 用车概览', ''];

  lines.push(cur.n > 0 ? `**🚗 ${cur.n} 次行程 · ${f0(cur.km)} km · ${fmtDur(cur.minutes)}**` : '**🚗 本期无行程记录**');
  lines.push('');

  if (ccur.n > 0) {
    let ch = `**⚡ ${ccur.n} 次充电 · 充入 ${f2(ccur.kwh)} kWh**`;
    if (ccur.costed === ccur.n && ccur.cost > 0) {
      ch += ` · ¥${f2(ccur.cost)}`;
    } else if (ccur.costed > 0) {
      ch += ` · 已记费用 ¥${f2(ccur.cost)}（部分未记）`;
    }
    if(ccur.receipts) ch+=` · 订单计费 ${ccur.billed.toFixed(3)} kWh（${ccur.receipts}次）`;
    if (ccur.estimates) ch += ` · 另有 ${ccur.estimates} 次暂估 ¥${f2(ccur.estimated)}`;
    lines.push(ch);
  } else {
    lines.push('**⚡ 本期无充电记录**');
  }
  lines.push('', '---', '');

  if (cur.n > 0) {
    if (longest) {
      const avg = (longest.distance / Math.max(longest.minutes, 1)) * 60;
      lines.push(`- 📍 **最远一趟** ${f1(longest.distance)} km · ${longest.startLocal} · 均速 ${f0(avg)} km/h`);
    }
    lines.push(`- 🚀 **最高时速** ${f0(cur.vmax)} km/h`);
  }

  const cmp: string[] = [];
  if (prev.n > 0) {
    cmp.push(`里程 ${f0(prev.km)} → ${f0(cur.km)} km（${signed(cur.km - prev.km, 0)} km）`);
  } else {
    cmp.push('前一周无行程记录');
  }
  if (cprev.n > 0) {
    cmp.push(`充电 ${f1(cprev.kwh)} → ${f1(ccur.kwh)} kWh（${signed(ccur.kwh - cprev.kwh, 1)} kWh）`);
  } else {
    cmp.push('前一周无充电记录');
  }
  lines.push(`- 📈 **对比前一周** ${cmp.join(' · ')}`);

  lines.push('', '### 🔋 车辆状态', '');
  if (position) {
    lines.push(`电量 **${position.battery}%** · 表显续航 ${f0(position.rangeKm)} km · 总里程 ${f0(position.odometer)} km`);
    lines.push('');
    lines.push(`🕐 ${position.updatedAt} 更新`);
  } else {
    lines.push('暂无车辆数据（车辆可能长时间休眠）');
  }
  lines.push('', '---');
  lines.push(`[打开 TeslaMate](${config.teslamateUrl}) · [Grafana 控制台](${config.grafanaUrl})`);

  return {
    title: `📊 ${d.carName} 周报 · ${d.dateRange}`,
    content: lines.join('\n'),
    template: 'markdown',
  };
}

export function formatDateRange(start: Date, end: Date): string {
  return `${fmtLocalDate(start)}–${fmtLocalDate(end)}`;
}
