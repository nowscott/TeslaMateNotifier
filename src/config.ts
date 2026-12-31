import os from 'node:os';
import path from 'node:path';

function env(name: string, def: string): string {
  const v = process.env[name];
  return v === undefined || v === '' ? def : v;
}

const time = env('WEEKLY_TIME', '20:00');
if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('WEEKLY_TIME 应为 HH:mm');
const mode = env('WEEKLY_MODE', 'current');
if (mode !== 'current' && mode !== 'full') throw new Error('WEEKLY_MODE 应为 current 或 full');

function nonNegative(name: string, fallback: string): number {
  const value = Number(env(name, fallback));
  if (!Number.isFinite(value) || value < 0) throw new Error(name + ' 应为非负数');
  return value;
}

export const config = {
  db: {
    host: env('DATABASE_HOST', 'database'),
    port: Number(env('DATABASE_PORT', '5432')),
    user: env('DATABASE_USER', 'teslamate'),
    password: env('DATABASE_PASS', ''),
    database: env('DATABASE_NAME', 'teslamate'),
  },
  dataDir: env('DATA_DIR', path.join(os.homedir(), '.teslamate-notifier')),
  teslamateUrl: env('TESLAMATE_URL', 'http://localhost:4000').replace(/\/+$/, ''),
  grafanaUrl: env('GRAFANA_URL', 'http://localhost:3000').replace(/\/+$/, ''),
  pushplus: {
    api: env('PUSHPLUS_API', 'https://www.pushplus.plus/send'),
    tokenFile: env('PUSHPLUS_TOKEN_FILE', ''),
    timeoutMs: Number(env('PUSHPLUS_TIMEOUT_MS', '20000')),
  },
  externalGeocoding: process.env.EXTERNAL_GEOCODING === 'true',
  nominatim: {
    url: env('NOMINATIM_URL', 'https://nominatim.openstreetmap.org/reverse'),
    userAgent: env('NOMINATIM_USER_AGENT', 'TeslaMateNotifier/1.5'),
    timeoutMs: Number(env('NOMINATIM_TIMEOUT_MS', '8000')),
  },
  overpass: {
    /** 多个镜像用逗号分隔，按顺序重试 */
    urls: env(
      'OVERPASS_URL',
      'https://overpass.kumi.systems/api/interpreter,https://overpass.private.coffee/api/interpreter',
    )
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean),
    timeoutMs: Number(env('OVERPASS_TIMEOUT_MS', '8000')),
    radiusM: Number(env('OVERPASS_RADIUS_M', '1200')),
  },
  rules: {
    /** 行程结束后等多少秒再推（等 TeslaMate 反解地址、轨迹收尾） */
    settleSeconds: nonNegative('SETTLE_SECONDS', '45'),
    /** 短于这个里程的挪车不推 */
    minTripKm: nonNegative('MIN_TRIP_KM', '1'),
  },
  messages: {
    /** 通知格式：默认 html（卡片 + 路线图）；可用 MESSAGE_FORMAT=markdown 回退 */
    format: (env('MESSAGE_FORMAT', 'html') === 'markdown' ? 'markdown' : 'html') as 'markdown' | 'html',
  },
  weekly: {
    time,
    full: mode === 'full',
    catchUpHours: nonNegative('WEEKLY_CATCHUP_HOURS', '24'),
  },
} as const;
