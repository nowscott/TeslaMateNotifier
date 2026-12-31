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
import { config } from './config.js';
import { pool } from './db.js';
import { runChargeJob, previewLatestCharge } from './jobs/charge.js';
import { runTripJob, previewLatestTrip } from './jobs/trip.js';
import { buildWeeklyReport, runWeeklyDue } from './jobs/weekly.js';
import { logger } from './logger.js';
import { getToken, push } from './pushplus.js';
import { StateStore } from './state.js';

const store = new StateStore();

async function tick(): Promise<boolean> {
  let success = true;
  await store.load();
  // 三个任务互不阻塞：单个失败只记日志，不影响其他任务
  for (const [name, fn] of [
    ['行程', () => runTripJob(store)],
    ['充电', () => runChargeJob(store)],
    ['周报', () => runWeeklyDue(store)],
  ] as const) {
    try {
      await fn();
    } catch (e) {
      success = false;
      logger.error(`${name}任务执行出错:`, (e as Error).message);
    }
  }
  return success;
}

function usage(): void {
  console.error(
    [
      '用法: node dist/index.js <命令> [--dry]',
      '  daemon          常驻（默认），每分钟检查一次',
      '  check           只读检查数据库、状态和令牌文件',
      '  once            跑一次检查后退出',
      '  weekly [--dry] [--html]  立即生成周报（--dry 只打印，--html 用 HTML 卡片）',
      '  trip [id] [--dry] [--html] 用最新（或指定 ID）行程发测试推送',
      '  charge [--dry] [--html]  用最新一条充电发测试推送',
    ].join('\n'),
  );
}

function startDaemon(): void {
  let stopping = false;
  let running = false;
  let timer: NodeJS.Timeout | null = null;

  const runTick = async (): Promise<void> => {
    if (running || stopping) return;
    running = true;
    try {
      await tick();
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

  const preview = ['trip', 'charge', 'weekly'].includes(cmd);
  const args = flags.filter((flag) => flag !== '--dry' && flag !== '--html');
  const validId = cmd === 'trip' && args.length === 1 && /^[1-9]\d*$/.test(args[0]) && Number.isSafeInteger(Number(args[0]));
  if ((!preview && flags.length) || (args.length && !validId)) {
    usage();
    process.exitCode = 2;
    return false;
  }

  switch (cmd) {
    case 'daemon':
      startDaemon();
      return true; // 保持进程存活，不关闭连接池
    case 'check':
      await store.load();
      await getToken();
      await pool.query('SELECT 1 FROM cars, drives, positions, charging_processes, charges, addresses, geofences LIMIT 0');
      logger.info('自检通过：数据库表可读，状态可加载，令牌文件非空。未发送消息。');
      return false;
    case 'once':
      if (!(await tick())) process.exitCode = 1;
      return false;
    case 'weekly': {
      const msg = await buildWeeklyReport(new Date(), fmt);
      console.log(msg.title);
      console.log(msg.content);
      if (!dry) {
        const res = await push(msg.title, msg.content, msg.template);
        logger.info(`周报已手动推送 => ${res.msg}`);
      }
      return false;
    }
    case 'trip': {
      const msg = await previewLatestTrip(fmt, validId ? Number(args[0]) : undefined);
      if (!msg) {
        logger.info('还没有行程可测试');
        return false;
      }
      console.log(msg.title);
      console.log(msg.content);
      if (!dry) {
        const res = await push(msg.title, msg.content, msg.template);
        logger.info(`行程测试推送 => ${res.msg}`);
      }
      return false;
    }
    case 'charge': {
      const msg = await previewLatestCharge(fmt);
      if (!msg) {
        logger.info('还没有充电记录可测试');
        return false;
      }
      console.log(msg.title);
      console.log(msg.content);
      if (!dry) {
        const res = await push(msg.title, msg.content, msg.template);
        logger.info(`充电测试推送 => ${res.msg}`);
      }
      return false;
    }
    default:
      usage();
      process.exitCode = 2;
      return false;
  }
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
