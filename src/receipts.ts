import { randomUUID } from 'node:crypto';
import { query } from './db.js';
import { mutateSettings, settings } from './delivery.js';
import { utcNaive } from './time.js';
import { stopLabels, type Receipt, type StopReason } from './charging.js';

export class InputError extends Error {}

export interface OrderInput {
  carId: number;
  /** 充电结束时间，必须带时区：2026-12-31T19:30:00+08:00 或 ...Z */
  endedAt: string;
  /** 订单实付（元） */
  paid: number;
  /** 订单计费电量（kWh） */
  kwh: number;
  station?: string;
  orderId?: string;
  reason?: StopReason;
  /** 确认入账时指定要匹配的 TeslaMate 充电 ID；预览时可不传 */
  confirmChargeId?: number;
}

export interface Candidate {
  chargeId: number;
  startLocal: string;
  endLocal: string;
  seconds: number;
  inputKwh: number;
  cost: number | null;
  station: string;
  current?: Receipt;
  /** 订单电量与车端输入电量之差（kWh） */
  energyDiff: number;
  energyOk: boolean;
  warnings: string[];
}

export type MatchStatus = 'matched' | 'ambiguous' | 'unmatched' | 'energy_mismatch' | 'conflict';

const TIME_TOLERANCE_MS = 5 * 60 * 1000;

function validate(data: OrderInput) {
  if (
    !data ||
    !Number.isSafeInteger(data.carId) ||
    data.carId < 1 ||
    typeof data.endedAt !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(data.endedAt) ||
    !Number.isFinite(Date.parse(data.endedAt)) ||
    typeof data.paid !== 'number' ||
    !Number.isFinite(data.paid) ||
    data.paid < 0 ||
    typeof data.kwh !== 'number' ||
    !Number.isFinite(data.kwh) ||
    data.kwh <= 0 ||
    [data.station, data.orderId].some(
      (x) => x !== undefined && (typeof x !== 'string' || !x.trim() || x.length > 100),
    ) ||
    (data.reason !== undefined &&
      (typeof data.reason !== 'string' || !Object.hasOwn(stopLabels, data.reason))) ||
    (data.confirmChargeId !== undefined &&
      (!Number.isSafeInteger(data.confirmChargeId) || data.confirmChargeId < 1))
  )
    throw new InputError('检查 carId、带时区的 endedAt、实付 paid、计费 kwh 和结束原因 reason');
}

export function energyMatches(inputKwh: number, billedKwh: number): boolean {
  return inputKwh > 0 && Math.abs(inputKwh - billedKwh) <= Math.max(0.3, inputKwh * 0.15) + 1e-9;
}

async function candidatesFor(data: OrderInput, ended: Date): Promise<Candidate[]> {
  const rows = await query<{
    id: number;
    startLocal: string;
    endLocal: string;
    used: number;
    cost: number | null;
    station: string;
    seconds: number;
  }>(
    `select cp.id,
       to_char(cp.start_date at time zone 'UTC' at time zone 'Asia/Shanghai','MM/DD HH24:MI') as "startLocal",
       to_char(cp.end_date at time zone 'UTC' at time zone 'Asia/Shanghai','MM/DD HH24:MI') as "endLocal",
       coalesce(cp.charge_energy_used, 0)::float8 as used,
       cp.cost::float8 as cost,
       coalesce(nullif(g.name, ''), a.display_name, '') as station,
       round(abs(extract(epoch from cp.end_date - $2::timestamp)))::int as seconds
     from charging_processes cp
     left join geofences g on g.id = cp.geofence_id
     left join addresses a on a.id = cp.address_id
     where cp.car_id = $1 and cp.end_date is not null
       and cp.end_date between $2::timestamp - interval '5 minutes' and $2::timestamp + interval '5 minutes'
     order by seconds, cp.id limit 5`,
    [data.carId, utcNaive(ended)],
  );
  const existing = settings.cars?.[data.carId]?.receipts ?? {};
  return rows.map((r) => {
    const energyDiff = data.kwh - r.used;
    const energyOk = energyMatches(r.used, data.kwh);
    const warnings: string[] = [];
    if (!energyOk) warnings.push(`订单计费 ${data.kwh} kWh 与车端输入 ${r.used.toFixed(2)} kWh 相差较多`);
    if (r.cost != null && Math.abs(r.cost - data.paid) > 0.005)
      warnings.push(`TeslaMate 已记费用 ¥${r.cost.toFixed(2)}，与订单实付 ¥${data.paid.toFixed(2)} 不一致`);
    const old = existing[r.id];
    if (old) warnings.push('该充电已录入订单，确认后将覆盖原记录');
    return {
      chargeId: r.id,
      startLocal: r.startLocal,
      endLocal: r.endLocal,
      seconds: r.seconds,
      inputKwh: r.used,
      cost: r.cost,
      station: r.station,
      current: old,
      energyDiff,
      energyOk,
      warnings,
    };
  });
}

function findConflict(candidates: Candidate[], data: OrderInput, targetId: number, endedIso: string): string | null {
  const bills = settings.cars?.[data.carId]?.receipts ?? {};
  const old = bills[targetId];
  for (const [key, b] of Object.entries(bills)) {
    if (+key === targetId) continue;
    if (data.orderId && b.orderId === data.orderId) return `订单号 ${data.orderId} 已录入充电 #${key}`;
    if (b.endedAt && b.endedAt === endedIso) return `同一结束时间已录入充电 #${key}`;
  }
  const target = candidates.find((c) => c.chargeId === targetId);
  if (target?.cost != null && Math.abs(target.cost - data.paid) > 0.005)
    return `TeslaMate 已记费用 ¥${target.cost.toFixed(2)}，与订单实付 ¥${data.paid.toFixed(2)} 不一致`;
  if (old) {
    if (
      old.paid !== data.paid ||
      old.kwh !== data.kwh ||
      (old.endedAt && old.endedAt !== endedIso) ||
      (['station', 'reason', 'orderId'] as const).some((k) => old[k] && data[k] && old[k] !== data[k])
    )
      return `充电 #${targetId} 已存在不同的订单记录，请先核对`;
  }
  return null;
}

export interface PreviewResult {
  status: MatchStatus;
  endedAtUtc: string;
  candidates: Candidate[];
  message?: string;
}

/** 只预览匹配结果，不写入任何配置 */
export async function previewOrder(data: OrderInput): Promise<PreviewResult> {
  validate(data);
  const ended = new Date(data.endedAt);
  const endedIso = ended.toISOString();
  const candidates = await candidatesFor(data, ended);
  if (!candidates.length)
    return { status: 'unmatched', endedAtUtc: endedIso, candidates, message: '结束时间 ±5 分钟内没有匹配到 TeslaMate 充电记录' };
  if (data.confirmChargeId !== undefined) {
    const target = candidates.find((c) => c.chargeId === data.confirmChargeId);
    if (!target)
      return {
        status: 'unmatched',
        endedAtUtc: endedIso,
        candidates,
        message: `指定的充电 #${data.confirmChargeId} 不在匹配范围内`,
      };
    const conflict = findConflict(candidates, data, target.chargeId, endedIso);
    if (conflict) return { status: 'conflict', endedAtUtc: endedIso, candidates, message: conflict };
    if (!target.energyOk)
      return { status: 'energy_mismatch', endedAtUtc: endedIso, candidates, message: target.warnings[0] };
    return { status: 'matched', endedAtUtc: endedIso, candidates };
  }
  const ok = candidates.filter((c) => c.energyOk);
  if (ok.length === 1) {
    const conflict = findConflict(candidates, data, ok[0].chargeId, endedIso);
    if (conflict) return { status: 'conflict', endedAtUtc: endedIso, candidates, message: conflict };
    return { status: 'matched', endedAtUtc: endedIso, candidates };
  }
  if (ok.length > 1)
    return {
      status: 'ambiguous',
      endedAtUtc: endedIso,
      candidates,
      message: '有多条电量相符的充电记录，请用 confirmChargeId 指定',
    };
  return { status: 'energy_mismatch', endedAtUtc: endedIso, candidates, message: candidates[0].warnings[0] };
}

/** 确认入账：必须给出 confirmChargeId，校验通过后写入 settings.cars[carId].receipts */
export async function importOrder(data: OrderInput) {
  validate(data);
  if (!data.confirmChargeId) throw new InputError('确认入账需要 confirmChargeId（先用预览获得匹配结果）');
  const preview = await previewOrder(data);
  if (preview.status !== 'matched')
    return { ...preview, saved: false };
  const charge = preview.candidates.find((c) => c.chargeId === data.confirmChargeId)!;
  const ended = new Date(data.endedAt);
  const endedIso = ended.toISOString();
  const station = data.station?.trim() || charge.station || undefined;
  const id = data.confirmChargeId;
  const old = settings.cars?.[data.carId]?.receipts?.[id] ?? {};
  const bill: Receipt = { ...old, paid: data.paid, kwh: data.kwh, endedAt: endedIso };
  if (station) bill.station = station;
  else delete bill.station;
  if (data.orderId) bill.orderId = data.orderId.trim();
  else delete bill.orderId;
  if (data.reason) bill.reason = data.reason;
  else delete bill.reason;
  const changed = JSON.stringify(old) !== JSON.stringify(bill);
  if (!changed)
    return {
      ...preview,
      saved: false,
      unchanged: true,
      importRevision: settings.importRevision,
      receipt: old,
    };
  let revision = '';
  mutateSettings((next) => {
    const car = ((next.cars ??= {})[data.carId] ??= {});
    ((car.receipts ??= {})[id] = bill);
    revision = randomUUID();
    next.importRevision = revision;
  });
  return {
    ...preview,
    saved: true,
    unchanged: false,
    importRevision: revision,
    receipt: settings.cars?.[data.carId]?.receipts?.[data.confirmChargeId],
  };
}
