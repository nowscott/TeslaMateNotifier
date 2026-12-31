import { config } from '../config.js';
import { logger } from '../logger.js';
import { buildTripHtmlMessage } from '../messages/html.js';
import { buildTripMessage } from '../messages/trip.js';
import type { OutgoingMessage } from '../messages/types.js';
import { deliver } from '../delivery.js';
import { append, tripDetails } from '../metrics.js';
import { fetchTrip, maxDriveId, pendingDriveIds } from '../repos/drives.js';
import type { TripRow } from '../repos/drives.js';
import type { StateStore } from '../state.js';
import { utcNaive } from '../time.js';

export type MessageFormat = 'markdown' | 'html';

async function buildTrip(trip: TripRow, format?: MessageFormat): Promise<OutgoingMessage> {
  const msg = await ((format ?? config.messages.format) === 'html'
    ? buildTripHtmlMessage(trip)
    : buildTripMessage(trip));
  if (msg.template === 'html') msg.markdown = (await buildTripMessage(trip)).content;
  return append(msg, await tripDetails(trip));
}

/**
 * 每分钟检查新结束的行程并推送。
 * - 首次运行只记录已结束记录的最大 ID，不回补历史
 * - 里程 < minTripKm 的挪车不推但推进游标
 * - 推送失败不推进游标，下个周期重试
 */
export async function runTripJob(store: StateStore): Promise<void> {
  const state = store.get();

  if (state.trip.lastDriveId === null) {
    const max = await maxDriveId(store.carId);
    state.trip.lastDriveId = max;
    await store.save();
    logger.info(`行程：首次初始化 lastDriveId=${max}（不回补历史行程）`);
    return;
  }

  const cutoff = utcNaive(new Date(Date.now() - config.rules.settleSeconds * 1000));
  const ids = await pendingDriveIds(state.trip.lastDriveId, cutoff, store.carId);

  for (const id of ids) {
    const trip = await fetchTrip(id, store.carId);
    if (!trip) continue;

    if (trip.distance < config.rules.minTripKm) {
      state.trip.lastDriveId = id;
      await store.save();
      logger.info(`行程 ${id} 仅 ${trip.distance.toFixed(2)} km，挪车不推送`);
      continue;
    }

    const msg = await buildTrip(trip);
    await deliver(store.carId, 'trip', msg, store, String(id));
    state.trip.lastDriveId = id;
    await store.save();
    logger.info(`行程 ${id} 已推送：${msg.title}`);
  }
}

/** 手动预览：指定 ID，或最新一条已结束行程 */
export async function previewLatestTrip(
  carId: number,
  format?: MessageFormat,
  idArg?: number,
): Promise<OutgoingMessage | null> {
  const id = idArg && idArg > 0 ? idArg : await maxDriveId(carId);
  if (!id) return null;
  const trip = await fetchTrip(id, carId);
  return trip ? buildTrip(trip, format) : null;
}
