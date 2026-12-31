/** 北京时间固定 UTC+8（无夏令时），不依赖系统 TZ 或 ICU */
export const CST_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 把真实时刻平移成“北京时间字段”，之后只能用 getUTC* 读取 */
function localParts(d: Date) {
  const l = new Date(d.getTime() + CST_OFFSET_MS);
  return {
    y: l.getUTCFullYear(),
    mo: l.getUTCMonth() + 1,
    dd: l.getUTCDate(),
    hh: l.getUTCHours(),
    mi: l.getUTCMinutes(),
    ss: l.getUTCSeconds(),
    dow: l.getUTCDay(), // 0=周日
  };
}

/** 北京时间 "MM/DD HH:mm" */
export function fmtLocalDateTime(d: Date): string {
  const p = localParts(d);
  return `${pad2(p.mo)}/${pad2(p.dd)} ${pad2(p.hh)}:${pad2(p.mi)}`;
}

/** 北京时间 "MM/DD" */
export function fmtLocalDate(d: Date): string {
  const p = localParts(d);
  return `${pad2(p.mo)}/${pad2(p.dd)}`;
}

/** 北京时间 "YYYY-MM-DD HH:mm:ss"（用于日志和状态键） */
export function fmtCstFull(d: Date): string {
  const p = localParts(d);
  return `${p.y}-${pad2(p.mo)}-${pad2(p.dd)} ${pad2(p.hh)}:${pad2(p.mi)}:${pad2(p.ss)}`;
}

/** 北京时间日期键 "YYYY-MM-DD" */
export function cstDateKey(d: Date): string {
  const p = localParts(d);
  return `${p.y}-${pad2(p.mo)}-${pad2(p.dd)}`;
}

/** 与 TeslaMate 数据库 timestamp without time zone 对齐的 UTC 朴素时间字符串 */
export function utcNaive(d: Date): string {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ` +
    `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}

/** 本周一 00:00（北京时间）对应的真实时刻 */
export function startOfWeekCst(now: Date): Date {
  const p = localParts(now);
  const daysSinceMonday = (p.dow + 6) % 7;
  // 把“北京时间日历”当作 UTC 数值来算，再减回 8 小时得到真实时刻
  const localMondayMidnight = Date.UTC(p.y, p.mo - 1, p.dd) - daysSinceMonday * DAY_MS;
  return new Date(localMondayMidnight - CST_OFFSET_MS);
}

/** 默认周日发送当周报告，完整周模式在周一发送刚结束的一周。 */
export function lastWeeklySlot(now: Date, time: string, full: boolean): Date {
  const [hour, minute] = time.split(':').map(Number);
  const slot = startOfWeekCst(now).getTime() + (full ? 0 : 6 * DAY_MS) + (hour * 60 + minute) * 60_000;
  return new Date(slot > now.getTime() ? slot - WEEK_MS : slot);
}

export function reportPeriod(now: Date, full: boolean) {
  const monday = startOfWeekCst(now).getTime();
  const start = new Date(full ? monday - WEEK_MS : monday);
  const end = full ? new Date(monday) : now;
  const lastDay = full ? new Date(monday - 1) : now;
  const weekday = Math.floor((lastDay.getTime() - start.getTime()) / DAY_MS);
  return { start, end, lastDay, weekday, previous: new Date(start.getTime() - WEEK_MS) };
}
