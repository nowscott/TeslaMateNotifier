/** 数字 / 时长格式化工具，与 Python 版输出保持一致 */

export function fmtDur(minutes: number): string {
  const m = Math.round(minutes);
  return m >= 60 ? `${Math.floor(m / 60)} 小时 ${m % 60} 分` : `${m} 分钟`;
}

export function f0(n: number): string {
  return Math.round(n).toString();
}

export function f1(n: number): string {
  return n.toFixed(1);
}

export function f2(n: number): string {
  return n.toFixed(2);
}