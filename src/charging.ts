export const stopLabels = {
  manual: '用户主动结束',
  complete: '正常完成',
  fault: '设备或供电异常',
  unknown: '原因未确认',
} as const;
export type StopReason = keyof typeof stopLabels;

export interface Receipt {
  paid: number;
  kwh: number;
  station?: string;
  reason?: StopReason;
  orderId?: string;
  endedAt?: string;
}

export interface Sample {
  kw: number;
  level: number;
  hour: number;
  added: number;
  ts: number;
}

export interface Slot {
  start: number;
  price: number;
}

/**
 * 解析站点电价：固定价 "0.65"，或北京时间分时价 "00:00=0.45, 08:00=1.1, 22:00=0.45"。
 * 分时价必须从 00:00 开始、按时间升序且不重复，单位为元/kWh。
 */
export function tariff(text: string): Slot[] {
  if (typeof text !== 'string') throw Error('请填写站点电价');
  const parts = text
    .trim()
    .split(/[,，;；\n]/)
    .map((x) => x.trim())
    .filter(Boolean);
  if (!parts.length) throw Error('请填写站点电价');
  if (parts.length === 1 && /^\d+(?:\.\d{1,6})?$/.test(parts[0])) {
    const price = Number(parts[0]);
    if (!Number.isFinite(price) || price < 0) throw Error('站点电价应为非负数');
    return [{ start: 0, price }];
  }
  const slots: Slot[] = [];
  for (const part of parts) {
    const m = /^([01]\d|2[0-3]):([0-5]\d)\s*=\s*(\d+(?:\.\d{1,6})?)$/.exec(part);
    if (!m || !Number.isFinite(+m[3])) throw Error('站点电价格式示例 00:00=0.5, 08:00=1.2');
    const start = +m[1] * 60 + +m[2];
    if (slots.length ? start <= slots.at(-1)!.start : start !== 0)
      throw Error('从 00:00 开始，按时间升序填写且不能重复');
    slots.push({ start, price: +m[3] });
  }
  return slots;
}

function slotAtMinute(slots: Slot[], minute: number): Slot {
  return slots[Math.max(0, slots.findLastIndex((b) => b.start <= minute))];
}

/**
 * 按采样时间轴把充电增量分摊到分时电价上，返回本次充电的估算总费用。
 * 两次采样跨过价格边界时按时间比例拆分；只统计本次充电的增量。
 */
export function estimate(
  samples: Sample[],
  used: number,
  added: number,
  plan: string | Slot[] | number[],
): number | undefined {
  if (!samples.length || !(used > 0)) return;
  const slots: Slot[] =
    typeof plan === 'string'
      ? tariff(plan)
      : (plan as (Slot | number)[]).map((x, i) =>
          typeof x === 'number' ? { start: i * 60, price: x } : (x as Slot),
        );
  if (!slots.length) return;
  if (slots.length === 1 && typeof plan !== 'string') return used * slots[0].price;
  let sum = 0;
  let cost = 0;
  const baseline = Math.max(0, samples.at(-1)!.added - added);
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i];
    const prev = samples[i - 1];
    const delta = Math.max(0, x.added - (prev?.added ?? baseline));
    if (!delta) continue;
    const from = prev?.ts ?? x.ts;
    if (x.ts <= from) {
      cost += delta * slotAtMinute(slots, x.hour * 60).price;
      sum += delta;
      continue;
    }
    let t = from;
    let guard = 0;
    while (t < x.ts && guard++ < 500) {
      const slot = slotAtMinute(slots, Math.floor(((t + 28800000) % 86400000) / 60000));
      const next = slots.find((b) => b.start * 60000 > (t + 28800000) % 86400000);
      const edge = t + ((next?.start ?? 1440) * 60000 - ((t + 28800000) % 86400000));
      const until = Math.min(edge > t ? edge : x.ts, x.ts);
      cost += delta * ((until - t) / (x.ts - from)) * slot.price;
      if (until <= t) break;
      t = until;
    }
    sum += delta;
  }
  if (sum > 0) return (used * cost) / sum;
}

/** 分段电量对账：订单计费量 → 车端输入 → 实际充入电池 */
export function energyBreakdown(billed: number | undefined, used: number, added: number): string[] {
  const lines: string[] = [];
  if (billed && used > 0) lines.push(`计费量 − 车端输入 ${(billed - used).toFixed(3)} kWh（计量差）`);
  if (used > 0 && added > 0)
    lines.push(
      `车端输入 − 充入电池 ${(used - added).toFixed(3)} kWh · 效率 ${((added * 100) / used).toFixed(1)}%`,
    );
  if (billed && added > 0)
    lines.push(
      `计费量 − 充入电池 ${(billed - added).toFixed(3)} kWh · 到电池比例 ${((added * 100) / billed).toFixed(1)}%`,
    );
  return lines;
}

export interface ChargeSegment {
  start: number;
  end: number;
  added: number;
  minutes: number;
}

/** 按有效充电段切分：采样空洞 >10 分钟或连续 ≥2 个零功率采样视为中断 */
export function chargeSegments(samples: Sample[]): ChargeSegment[] {
  const segs: { start: number; end: number; first: number; last: number }[] = [];
  let cur: { start: number; end: number; first: number; last: number } | null = null;
  let zeroRun = 0;
  for (const s of samples) {
    if (s.kw <= 0) {
      zeroRun++;
      continue;
    }
    const gap = cur ? (s.ts - cur.end) / 60000 : Infinity;
    if (!cur || gap > 10 || zeroRun >= 2) {
      cur = { start: s.ts, end: s.ts, first: s.added, last: s.added };
      segs.push(cur);
    }
    cur.end = s.ts;
    cur.last = s.added;
    zeroRun = 0;
  }
  return segs.map((s) => ({
    start: s.start,
    end: s.end,
    added: Math.max(0, s.last - s.first),
    minutes: Math.max(1, Math.round((s.end - s.start) / 60000)),
  }));
}

export function summarizeSegments(samples: Sample[]): string[] {
  if (samples.length < 2) return [];
  const segs = chargeSegments(samples);
  if (segs.length <= 1) return [];
  const totalMinutes = (samples.at(-1)!.ts - samples[0]!.ts) / 60000;
  const active = segs.reduce((sum, s) => sum + (s.end - s.start) / 60000, 0);
  const idle = Math.max(0, totalMinutes - active);
  const parts = segs.map((s, i) => `第 ${i + 1} 段 ${s.minutes} 分钟 · ${s.added.toFixed(1)} kWh`);
  return [`充电分 ${segs.length} 段 · 中断约 ${Math.round(idle)} 分钟（${parts.join('；')}）`];
}
