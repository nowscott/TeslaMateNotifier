import { readFileSync } from 'node:fs';
import { config } from './config.js';
import { getToken } from './pushplus.js';
import type { OutgoingMessage } from './messages/types.js';
import type { StateStore } from './state.js';

export const kinds = ['trip', 'start', 'charge', 'weekly', 'monthly', 'yearly', 'family'] as const;
export type Kind = (typeof kinds)[number];
const drivers = ['pushplus', 'bark', 'telegram', 'wecom', 'dingtalk', 'feishu', 'serverchan', 'webhook'] as const;
type Target = { type: (typeof drivers)[number]; url?: string; token?: string; chatId?: string };
type Routes = Partial<Record<Kind | 'default', string[]>>;
export interface Profile {
  routes?: Routes;
  prices?: number[];
  target?: number;
  capacity?: number;
  fuelPer100?: number;
  fuelPrice?: number;
  home?: string;
  work?: string;
}
interface Settings extends Profile {
  channels?: Record<string, Target>;
  cars?: Record<string, Profile>;
  reports?: ('monthly' | 'yearly' | 'family')[];
}
function readSettings(): Settings {
  if (!process.env.SETTINGS_FILE) return {};
  const raw = readFileSync(process.env.SETTINGS_FILE, 'utf8');
  try {
    return JSON.parse(raw);
  } catch {
    throw Error('SETTINGS_FILE 不是有效 JSON');
  }
}
const settings = readSettings();
export const reports = settings.reports ?? [];
const channels: Record<string, Target> = settings.channels ?? { pushplus: { type: 'pushplus' } };
export function profile(id: number): Profile {
  return { ...settings, ...settings.cars?.[id] };
}
export function recipients(id: number, kind: Kind): string[] {
  if (kind === 'family') return settings.routes?.family ?? [];
  const local = settings.cars?.[id]?.routes;
  return (
    local?.[kind] ??
    local?.default ??
    settings.routes?.[kind] ??
    settings.routes?.default ??
    (settings.channels ? [] : ['pushplus'])
  );
}
if (settings.channels && !settings.routes?.default)
  throw Error('自定义渠道必须显式配置 routes.default，可设为空数组');
if (reports.includes('family') && !settings.routes?.family?.length) throw Error('需要指定 routes.family');
for (const [name, c] of Object.entries(channels)) {
  if (!drivers.includes(c.type) || !/^[\w-]+$/.test(name)) throw Error('无效渠道名称或类型');
  if (['telegram', 'serverchan', 'bark'].includes(c.type) && !c.token) throw Error(name + ' 缺少 token');
  if (c.type === 'telegram' && !c.chatId) throw Error(name + ' 缺少 chatId');
  if (c.url || ['wecom', 'dingtalk', 'feishu', 'webhook'].includes(c.type)) {
    if (!c.url || !URL.canParse(c.url) || !/^https?:\/\//.test(c.url)) throw Error(name + ' 缺少 HTTP URL');
  }
}
if (
  !Object.keys(channels).length ||
  !Array.isArray(reports) ||
  reports.some((x) => !['monthly', 'yearly', 'family'].includes(x))
)
  throw Error('检查 channels 和 reports');
for (const [id, p] of Object.entries({ ...settings.cars, default: settings })) {
  if (id !== 'default' && !/^[1-9]\d*$/.test(id)) throw Error('车辆 ID 必须为正整数');
  if (p.prices && (![1, 24].includes(p.prices.length) || !p.prices.every((v) => Number.isFinite(v) && v >= 0)))
    throw Error('prices 需要 1 或 24 个非负电价');
  if (
    [p.capacity, p.fuelPrice, p.fuelPer100, p.target].some(
      (x) => x !== undefined && (!Number.isFinite(x) || x <= 0),
    ) ||
    (p.target ?? 0) > 100
  )
    throw Error('车辆参数无效');
  for (const [k, names] of Object.entries(p.routes ?? {})) {
    if (
      !['default', ...kinds].includes(k) ||
      !Array.isArray(names) ||
      new Set(names).size !== names.length ||
      names.some((n) => !Object.hasOwn(channels, n))
    )
      throw Error('路由无效 ' + k);
  }
}

export async function checkTokens() {
  if (Object.values(channels).some((c) => c.type === 'pushplus' && !c.token)) await getToken();
}

export async function send(c: Target, msg: OutgoingMessage) {
  const { title, content, template } = msg;
  const plain =
    template === 'html'
      ? content
          .replace(/<\/(div|tr|p)>/gi, '\n')
          .replace(/<[^>]+>/g, ' ')
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/[ \t]+/g, ' ')
          .replace(/\s*\n\s*/g, '\n')
      : content;
  const text = title + '\n' + plain;
  let url = c.url;
  let body: object;
  switch (c.type) {
    case 'pushplus':
      url ??= config.pushplus.api;
      body = { token: c.token ?? (await getToken()), title, content, template };
      break;
    case 'bark':
      url ??= 'https://api.day.app/push';
      body = { device_key: c.token, title, body: plain };
      break;
    case 'telegram':
      url ??= 'https://api.telegram.org/bot' + c.token + '/sendMessage';
      body = { chat_id: c.chatId, text };
      break;
    case 'feishu':
      body = { msg_type: 'text', content: { text } };
      break;
    case 'wecom':
      body = { msgtype: 'text', text: { content: text } };
      break;
    case 'dingtalk':
      body = { msgtype: 'text', text: { content: text } };
      break;
    case 'serverchan':
      url ??= 'https://sctapi.ftqq.com/' + c.token + '.send';
      body = { title, desp: plain };
      break;
    case 'webhook':
      body = msg;
  }
  const res = await fetch(url!, {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(config.pushplus.timeoutMs),
  });
  if (!res.ok) throw Error(c.type + ' HTTP ' + res.status);
  if (c.type === 'webhook') return;
  const data = (await res.json().catch(() => {
    throw Error(c.type + ' 响应格式错误');
  })) as { code?: number; errcode?: number; ok?: boolean; StatusCode?: number };
  const code = data.code ?? data.errcode ?? data.StatusCode;
  if (!(c.type === 'telegram' ? data.ok === true : code === (['pushplus', 'bark'].includes(c.type) ? 200 : 0)))
    throw Error(c.type + ' 拒绝消息 ' + code);
}

export async function deliver(id: number, kind: Kind, msg: OutgoingMessage, store?: StateStore, key = '') {
  if (store?.multiple && ['start', 'trip', 'charge'].includes(kind))
    msg = { ...msg, title: store.carName + ' · ' + msg.title };
  const state = store?.get();
  const pending = state?.pending?.[kind];
  const progress = pending?.key === key ? pending : { key, done: [] as string[], failures: 0, next: 0 };
  if (progress.next > Date.now()) throw Error(kind + ' 等待重试');
  const errors: string[] = [];
  const names = recipients(id, kind);
  for (const name of names) {
    if (progress.done.includes(name)) continue;
    try {
      await send(channels[name], msg);
    } catch (e) {
      errors.push(name + ': ' + (e as Error).message);
      continue;
    }
    progress.done.push(name);
    if (state && store) {
      (state.pending ??= {})[kind] = progress;
      await store.save();
    }
  }
  if (errors.length) {
    if (state && store) {
      progress.next = Date.now() + Math.min(15, 2 ** progress.failures++) * 60000;
      (state.pending ??= {})[kind] = progress;
      await store.save();
    }
    throw Error(errors.join(', '));
  }
  if (state?.pending) delete state.pending[kind];
}
