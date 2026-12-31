import { config } from '../config.js';
import { logger } from '../logger.js';
import { buildChargeEndMessage, buildChargeStartMessage } from '../messages/charge.js';
import { buildChargeEndHtmlMessage, buildChargeStartHtmlMessage } from '../messages/html.js';
import type { OutgoingMessage } from '../messages/types.js';
import { deliver } from '../delivery.js';
import { append, chargeDetails } from '../metrics.js';
import { endedChargeIds, fetchCharge, maxEndedChargeId, openChargeIds } from '../repos/charges.js';
import type { ChargeRow } from '../repos/charges.js';
import type { StateStore } from '../state.js';
import type { MessageFormat } from './trip.js';
import { utcNaive } from '../time.js';

async function buildStart(r: ChargeRow, format?: MessageFormat): Promise<OutgoingMessage> {
  const msg = await ((format ?? config.messages.format) === 'html'
    ? buildChargeStartHtmlMessage(r)
    : buildChargeStartMessage(r));
  if (msg.template === 'html') msg.markdown = (await buildChargeStartMessage(r)).content;
  return append(msg, await chargeDetails(r));
}
async function buildEnd(r: ChargeRow, format?: MessageFormat): Promise<OutgoingMessage> {
  const msg = await ((format ?? config.messages.format) === 'html'
    ? buildChargeEndHtmlMessage(r)
    : buildChargeEndMessage(r));
  if (msg.template === 'html') msg.markdown = (await buildChargeEndMessage(r)).content;
  return append(msg, await chargeDetails(r));
}

/**
 * 每分钟检查充电状态并推送：
 * - 新出现的未结束充电 → 推「开始充电」
 * - 结束超过 settleSeconds 的充电 → 推「充电完成」（若之前没推过开始，直接只推完成）
 * - 推送失败不推进游标，下个周期重试
 */
export async function runChargeJob(store: StateStore): Promise<void> {
  const state = store.get();

  if (state.charge.lastChargeId === null || state.charge.startNotifiedId === null) {
    const max = await maxEndedChargeId(store.carId);
    state.charge.lastChargeId = max;
    state.charge.startNotifiedId = max;
    await store.save();
    logger.info(`充电：首次初始化 lastChargeId=${max}（不回补历史充电）`);
    return;
  }

  // 1) 开始充电
  for (const id of await openChargeIds(state.charge.startNotifiedId, store.carId)) {
    const row = await fetchCharge(id, store.carId);
    if (!row || row.ended) continue;
    const msg = await buildStart(row);
    await deliver(store.carId, 'start', msg, store, String(id));
    state.charge.startNotifiedId = id;
    await store.save();
    logger.info(`充电 ${id} 开始已推送：${msg.title}`);
  }

  // 2) 充电完成
  const cutoff = utcNaive(new Date(Date.now() - config.rules.settleSeconds * 1000));
  for (const id of await endedChargeIds(state.charge.lastChargeId, cutoff, store.carId)) {
    const row = await fetchCharge(id, store.carId);
    if (!row) continue;
    const msg = await buildEnd(row);
    await deliver(store.carId, 'charge', msg, store, String(id));
    if (state.pending?.start?.key === String(id)) delete state.pending.start;
    state.charge.lastChargeId = id;
    state.charge.startNotifiedId = Math.max(state.charge.startNotifiedId, id);
    await store.save();
    logger.info(`充电 ${id} 完成已推送：${msg.title}`);
  }
}

/** 手动预览：最新一条已结束充电 */
export async function previewLatestCharge(carId: number, format?: MessageFormat): Promise<OutgoingMessage | null> {
  const id = await maxEndedChargeId(carId);
  if (!id) return null;
  const row = await fetchCharge(id, carId);
  return row ? buildEnd(row, format) : null;
}

export async function previewStart(carId: number) {
  const id = (await openChargeIds(0, carId)).at(-1) ?? (await maxEndedChargeId(carId));
  const row = id ? await fetchCharge(id, carId) : null;
  if (!row) return null;
  if (row.ended) return buildChargeStartHtmlMessage(row);
  return buildStart(row);
}
