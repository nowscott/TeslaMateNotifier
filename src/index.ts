#!/usr/bin/env node
/**
 * TeslaMateNotifier 入口
 *
 * 用法：
 *   node dist/index.js                 常驻守护：每分钟一次 tick（行程 + 充电 + 周报到点检查）
 *   node dist/index.js once            只跑一次 tick
 *   node dist/index.js weekly [--dry] [--html]  立即生成周报，--dry 只打印不发送，--html 用 HTML 卡片模版
 *   node dist/index.js trip [--dry] [--html]    用最新一条行程发测试推送
 *   node dist/index.js charge [--dry] [--html]  用最新一条充电发测试推送
 */
import { startMQTT, runAlerts } from './alerts.js';
import { startAdmin } from './admin.js';
import { config } from './config.js';
import { pool } from './db.js';
import { runChargeJob, previewLatestCharge } from './jobs/charge.js';
import { runTripJob, previewLatestTrip } from './jobs/trip.js';
import { buildWeeklyReport, runWeeklyDue } from './jobs/weekly.js';
import { logger } from './logger.js';
import { StateStore } from './state.js';
import { checkTokens, deliver, reports, recipients, profile } from './delivery.js';
import { cars } from './repos/reports.js';
import { buildPeriod, runPeriod } from './jobs/periods.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { materializeRecurring } from './ledger.js';

async function tick(): Promise<boolean> {
  try {
    materializeRecurring();
  } catch (e) {
    logger.error('定期记账', (e as Error).message);
  }
  const list = await cars();
  let ok = true;
  for (const car of list) {
    const store = new StateStore(car.id, car.name, list.length > 1);
    try {
      await store.load();
    } catch (e) {
      logger.error('车辆 ' + car.id, (e as Error).message);
      ok = false;
      continue;
    }
    const jobs: [string, () => Promise<void>][] = [
      ['trip', () => runTripJob(store)],
      ['charge', () => runChargeJob(store)],
      ['alert', () => runAlerts(store)],
      ['weekly', () => runWeeklyDue(store)],
    ];
    for (const kind of reports) {
      if (kind !== 'family') jobs.push([kind, () => runPeriod(kind, [car], store)]);
    }
    for (const [kind, job] of jobs) {
      try {
        await job();
      } catch (e) {
        logger.error(car.id + ' ' + kind, (e as Error).message);
        ok = false;
      }
    }
  }
  if (list.length && reports.includes('family')) {
    const store = new StateStore(0);
    await store.load();
    await runPeriod('family', list, store);
  }
  return ok;
}

function usage(): void {
  console.error(
    [
      '用法: node dist/index.js <命令> [--dry]',
      '  daemon          常驻（默认），每分钟检查一次',
      '  check           只读检查数据库、状态和令牌文件',
      '  once            跑一次检查后退出',
      '  monthly | yearly | family [--dry]  上月、上年、家庭月报',
      '  单车预览加 --car=ID 指定车辆',
      '  weekly [--dry] [--html]  立即生成周报（--dry 只打印，--html 用 HTML 卡片）',
      '  trip [id] [--dry] [--html] 用最新（或指定 ID）行程发测试推送',
      '  charge [--dry] [--html]  用最新一条充电发测试推送',
    ].join('\n'),
  );
}

function startDaemon(): void {
  const mqtt = startMQTT();
  const admin = startAdmin();
  let stopping = false;
  let running = false;
  let timer: NodeJS.Timeout | null = null;

  const runTick = async (): Promise<void> => {
    if (running || stopping) return;
    running = true;
    try {
      if (await tick()) {
        await mkdir(config.dataDir, { recursive: true });
        await writeFile(config.dataDir + '/heartbeat', String(Date.now()));
      }
    } catch (e) {
      logger.error('tick 失败:', (e as Error).message);
    } finally {
      running = false;
      if (stopping) await pool.end();
    }
  };

  // 对齐到每分钟的整点后 500ms 触发，避免时间漂移
  const scheduleNext = (): void => {
    const delay = 60_000 - (Date.now() % 60_000) + 500;
    timer = setTimeout(() => {
      void runTick().then(() => {
        if (!stopping) scheduleNext();
      });
    }, delay);
  };

  const stop = (sig: string): void => {
    if (stopping) return;
    stopping = true;
    mqtt?.end(true);
    admin?.close();
    if (timer) clearTimeout(timer);
    logger.info(`收到 ${sig}，正在退出`);
    if (!running) void pool.end();
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));

  logger.info(
    `TeslaMateNotifier 已启动：每分钟检查一次，周报窗口=${config.weekly.full ? '周一' : '周日'} ${config.weekly.time}（补发上限 ${config.weekly.catchUpHours}h），` +
      `行程最短 ${config.rules.minTripKm} km，电量/表显始终显示`,
  );
  void runTick().then(() => {
    if (!stopping) scheduleNext();
  });
}

async function main(): Promise<boolean> {
  const [cmd = 'daemon', ...flags] = process.argv.slice(2);
  const dry = flags.includes('--dry');
  const fmt = flags.includes('--html') ? 'html' : undefined;

  const commands = ['weekly', 'trip', 'charge', 'monthly', 'yearly', 'family'] as const;
  type Command = (typeof commands)[number];
  const kind = cmd as Command;
  const carFlags = flags.filter((f) => /^--car=[1-9]\d*$/.test(f));
  const rest = flags.filter((f) => !carFlags.includes(f) && !['--dry', '--html'].includes(f));
  const id = Number(rest[0]);
  if (
    (!commands.includes(kind) && (flags.length || !['daemon', 'once', 'check'].includes(cmd))) ||
    carFlags.length > 1 ||
    (kind === 'family' && carFlags.length) ||
    (rest.length &&
      !(kind === 'trip' && rest.length === 1 && /^[1-9]\d*$/.test(rest[0]) && Number.isSafeInteger(id)))
  ) {
    usage();
    process.exitCode = 2;
    return false;
  }
  if (cmd === 'daemon') {
    startDaemon();
    return true;
  }
  if (cmd === 'once') {
    if (!(await tick())) process.exitCode = 1;
    return false;
  }
  const list = await cars();
  if (cmd === 'check') {
    for (const car of list) await new StateStore(car.id).load();
    await checkTokens();
    if (process.env.ADMIN_TOKEN_FILE || list.some((c) => profile(c.id).alerts?.length))
      await pool.query('SELECT state FROM states LIMIT 0');
    await pool.query(
      'SELECT 1 FROM cars, drives, positions, charging_processes, charges, addresses, geofences LIMIT 0',
    );
    logger.info('自检通过，车辆数 ' + list.length + '，未发送消息。');
    return false;
  }
  const car = carFlags.length ? list.find((c) => c.id === Number(carFlags[0].slice(6))) : list[0];
  if (!car) throw Error('找不到车辆');
  if (list.length > 1 && !carFlags.length && kind !== 'family') throw Error('多车请指定 --car=ID');
  const msg =
    kind === 'weekly'
      ? await buildWeeklyReport(car, new Date(), fmt)
      : kind === 'trip'
        ? await previewLatestTrip(car.id, fmt, id)
        : kind === 'charge'
          ? await previewLatestCharge(car.id, fmt)
          : await buildPeriod(kind, kind === 'family' ? list : [car], new Date(), fmt);
  if (!msg) {
    logger.info('无可用记录');
    return false;
  }
  if (dry) console.log(msg.title + '\n' + msg.content);
  else {
    if (!recipients(car.id, kind).length) throw Error('请先指定接收渠道');
    await deliver(car.id, kind, msg);
    logger.info('发送完成');
  }
  return false;
}

main()
  .then(async (keepAlive) => {
    if (!keepAlive) await pool.end().catch(() => undefined);
  })
  .catch(async (e: unknown) => {
    logger.error('启动失败:', (e as Error).stack ?? e);
    await pool.end().catch(() => undefined);
    process.exit(1);
  });
