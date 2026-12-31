import { config } from '../config.js';
import { logger } from '../logger.js';
import { buildWeeklyHtmlMessage } from '../messages/html.js';
import { buildWeeklyMessage, formatDateRange } from '../messages/weekly.js';
import type { OutgoingMessage } from '../messages/types.js';
import { deliver } from '../delivery.js';
import { append } from '../metrics.js';
import {
  chargeStats,
  dailyDriveKm,
  driveStats,
  type CarRow,
  latestPosition,
  longestDrive,
} from '../repos/reports.js';
import type { StateStore } from '../state.js';
import { cstDateKey, lastWeeklySlot, reportPeriod, utcNaive } from '../time.js';
import type { MessageFormat } from './trip.js';

import { costs } from './periods.js';

export async function buildWeeklyReport(
  car: CarRow,
  now: Date = new Date(),
  format?: MessageFormat,
): Promise<OutgoingMessage> {
  const { start: weekStart, end, lastDay, weekday, previous } = reportPeriod(now, config.weekly.full);
  const weekStartUtc = utcNaive(weekStart);
  const prevStartUtc = utcNaive(previous);
  const nowUtc = utcNaive(end);

  const [cur, prev, ccur, cprev, longest, position, daily] = await Promise.all([
    driveStats(car.id, weekStartUtc, nowUtc),
    driveStats(car.id, prevStartUtc, weekStartUtc),
    chargeStats(car.id, weekStartUtc, nowUtc),
    chargeStats(car.id, prevStartUtc, weekStartUtc),
    longestDrive(car.id, weekStartUtc, nowUtc),
    latestPosition(car.id, nowUtc),
    dailyDriveKm(car.id, weekStartUtc, nowUtc),
  ]);

  const data = {
    carName: car.name,
    weekday,
    dateRange: formatDateRange(weekStart, lastDay),
    cur,
    prev,
    ccur,
    cprev,
    longest,
    position,
    daily,
  };
  const msg =
    (format ?? config.messages.format) === 'html' ? buildWeeklyHtmlMessage(data) : buildWeeklyMessage(data);
  if (msg.template === 'html') msg.markdown = buildWeeklyMessage(data).content;
  return append(msg, await costs(car.id, weekStartUtc, nowUtc, cur.km, ccur.cost, ccur.n, ccur.costed));
}

/**
 * 到点检查周报：以报告所属周日去重，切换模式时避免重复发送。
 * - 用 lastSlotKey 去重，整周停机错过窗口（默认超过 24 小时）就跳过不发过期周报
 */
export async function runWeeklyDue(store: StateStore, now: Date = new Date()): Promise<void> {
  const slot = lastWeeklySlot(now, config.weekly.time, config.weekly.full);
  const key = cstDateKey(reportPeriod(slot, config.weekly.full).lastDay);
  const state = store.get();
  const last = state.weekly.lastSlotKey;

  if (last && last >= key) return;

  const lagHours = (now.getTime() - slot.getTime()) / 3_600_000;
  if (lagHours > config.weekly.catchUpHours) {
    state.weekly.lastSlotKey = key;
    await store.save();
    logger.info(`周报：已错过 ${key} 周报的窗口（晚了 ${lagHours.toFixed(1)} 小时），跳过本次`);
    return;
  }

  const msg = await buildWeeklyReport({ id: store.carId, name: store.carName }, slot);
  await deliver(store.carId, 'weekly', msg, store, key);
  state.weekly.lastSlotKey = key;
  await store.save();
  logger.info(`周报已推送：${msg.title}`);
}
