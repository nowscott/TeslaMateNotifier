import { render } from './channel.js';
import { history, quota } from './history.js';
import { existsSync, mkdirSync, writeFileSync, renameSync, readFileSync } from 'node:fs';
import { config } from './config.js';
import { getToken } from './pushplus.js';
import type { OutgoingMessage } from './messages/types.js';
import type { StateStore } from './state.js';
import { tariff, type Receipt } from './charging.js';

export const kinds = ['trip', 'start', 'charge', 'weekly', 'monthly', 'yearly', 'family', 'alert'] as const;
export type Kind = (typeof kinds)[number];
export const drivers = [
  'pushplus',
  'bark',
  'telegram',
  'wecom',
  'dingtalk',
  'feishu',
  'serverchan',
  'webhook',
] as const;
export type Target = {
  style?: 'auto' | 'compact' | 'text' | 'markdown';
  prefix?: string;
  footer?: string;
  hideMap?: boolean;
  accent?: string;
  sound?: string;
  type: (typeof drivers)[number];
  url?: string;
  token?: string;
  chatId?: string;
};
type Routes = Partial<Record<Kind | 'default', string[]>>;
export const alertNames = ['low', 'drain', 'interrupted', 'unlock', 'windows', 'home', 'tires', 'awake'] as const;
export type Rule = (typeof alertNames)[number];
export interface Profile {
  alerts?: Rule[];
  low?: number;
  drain?: number;
  delay?: number;
  awake?: number;
  tire?: number;
  routes?: Routes;
  prices?: number[];
  vehicle?: string;
  receipts?: Record<string, Receipt>;
  /** 按充电站名单独配置的电价：固定价 "0.65" 或分时价 "00:00=0.45, 08:00=1.1" */
  stationTariffs?: Record<string, string>;
  chargePrices?: Record<string, number>;
  target?: number;
  capacity?: number;
  fuelPer100?: number;
  fuelPrice?: number;
  home?: string;
  work?: string;
}
export interface Settings extends Profile {
  channels?: Record<string, Target>;
  cars?: Record<string, Profile>;
  reports?: ('monthly' | 'yearly' | 'family')[];
  /** 充电订单导入后自增的修订号（UUID），便于核对面板是否读到最新配置 */
  importRevision?: string;
}
const file = config.dataDir + '/panel.json';
function readSettings(): Settings {
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  if (!process.env.SETTINGS_FILE) return {};
  const raw = readFileSync(process.env.SETTINGS_FILE, 'utf8');
  try {
    return JSON.parse(raw);
  } catch {
    throw Error('SETTINGS_FILE 不是有效 JSON');
  }
}
export let settings = readSettings();
export let reports = settings.reports ?? [];
export let channels: Record<string, Target> = settings.channels ?? { pushplus: { type: 'pushplus' } };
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
function validate(settings: Settings) {
  const channels: Record<string, Target> = settings.channels ?? { pushplus: { type: 'pushplus' } };
  const reports = settings.reports ?? [];
  if (settings.channels && !settings.routes?.default)
    throw Error('自定义渠道必须显式配置 routes.default，可设为空数组');
  if (reports.includes('family') && !settings.routes?.family?.length) throw Error('需要指定 routes.family');
  for (const [name, c] of Object.entries(channels)) {
    if (c?.accent && !/^#[a-f0-9]{6}$/i.test(c.accent)) throw Error('主题色无效');
    if (
      !c ||
      ['__proto__', 'constructor', 'prototype'].includes(name) ||
      (c.style && !['auto', 'compact', 'text', 'markdown'].includes(c.style)) ||
      [c.prefix, c.footer, c.url, c.token, c.sound, c.chatId].some(
        (x) => x !== undefined && typeof x !== 'string',
      ) ||
      (c.prefix?.length ?? 0) > 35 ||
      (c.footer?.length ?? 0) > 500
    )
      throw Error('渠道字段无效');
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
    if (p.alerts && (!Array.isArray(p.alerts) || p.alerts.some((x) => !alertNames.includes(x))))
      throw Error('提醒类型无效');
    if (
      [p.drain, p.delay, p.tire, p.low, p.awake].some((x) => x !== undefined && (!Number.isFinite(x) || x <= 0)) ||
      (p.low ?? 0) > 100 ||
      (p.drain ?? 0) > 100
    )
      throw Error('提醒阈值无效');
    if (p.vehicle !== undefined && (typeof p.vehicle !== 'string' || p.vehicle.length > 100))
      throw Error('车型说明最多 100 字');
    if (
      p.chargePrices !== undefined &&
      (id === 'default' ||
        !p.chargePrices ||
        typeof p.chargePrices !== 'object' ||
        Array.isArray(p.chargePrices) ||
        Object.entries(p.chargePrices).some(
          ([key, price]) => !/^[1-9]\d*$/.test(key) || !Number.isFinite(price) || price < 0,
        ))
    )
      throw Error('单次电价需要有效的充电 ID 和非负价格');
    if (
      p.receipts !== undefined &&
      (id === 'default' ||
        !p.receipts ||
        typeof p.receipts !== 'object' ||
        Array.isArray(p.receipts) ||
        Object.entries(p.receipts).some(
          ([key, r]) =>
            !/^[1-9]\d*$/.test(key) ||
            !r ||
            !Number.isFinite(r.paid) ||
            r.paid < 0 ||
            !Number.isFinite(r.kwh) ||
            r.kwh <= 0 ||
            (r.station !== undefined && (typeof r.station !== 'string' || !r.station.trim() || r.station.length > 100)) ||
            (r.reason !== undefined && (typeof r.reason !== 'string' || !Object.hasOwn({ manual: 1, complete: 1, fault: 1, unknown: 1 }, r.reason))) ||
            (r.orderId !== undefined && (typeof r.orderId !== 'string' || !r.orderId.trim() || r.orderId.length > 100)) ||
            (r.endedAt !== undefined &&
              (typeof r.endedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(r.endedAt) || !Number.isFinite(Date.parse(r.endedAt)))),
        ))
    )
      throw Error('请同时填写实付金额和大于零的计费电量，或清空整条订单');
    if (
      p.stationTariffs !== undefined &&
      (id === 'default' ||
        !p.stationTariffs ||
        typeof p.stationTariffs !== 'object' ||
        Array.isArray(p.stationTariffs) ||
        Object.entries(p.stationTariffs).some(([name, plan]) => {
          if (!name.trim() || name.length > 100 || typeof plan !== 'string') return true;
          try {
            tariff(plan);
            return false;
          } catch {
            return true;
          }
        }))
    )
      throw Error('站点电价格式错误：按站名填写固定价（0.65）或分时价（00:00=0.45, 08:00=1.1）');
    if (p.prices !== undefined && !Array.isArray(p.prices)) throw Error('电价应为数组');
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
}
validate(settings);
export function publicSettings() {
  const safe = structuredClone({ ...settings, channels, routes: settings.routes ?? { default: ['pushplus'] } });
  for (const c of Object.values(safe.channels)) {
    if (c.token) c.token = '••••';
    if (c.url) c.url = '••••';
  }
  return safe;
}
/** 内部读改写：基于当前内存配置克隆后修改，校验并落盘 */
export function mutateSettings(mutate: (next: Settings) => void): Settings {
  const next = structuredClone(settings);
  mutate(next);
  saveSettings(next);
  return next;
}
export function saveSettings(next: Settings) {
  if (!next?.channels || typeof next.channels !== 'object' || Array.isArray(next.channels))
    throw Error('缺少渠道');
  for (const [name, c] of Object.entries(next.channels)) {
    const prev = channels[name];
    if (c.url === '••••') c.url = prev?.type === c.type ? prev.url : undefined;
    if (c.token === '••••') {
      if (!prev || prev.type !== c.type || prev.url !== c.url) throw Error('更改服务地址后需重新填写令牌');
      c.token = prev.token;
    }
    if (c.type === 'pushplus' && c.url && !c.token && c.url !== prev?.url)
      throw Error('自定义 PushPlus 接口需单独填写令牌');
  }
  validate(next);
  mkdirSync(config.dataDir, { recursive: true });
  writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
  renameSync(file + '.tmp', file);
  settings = next;
  channels = next.channels;
  reports = next.reports ?? [];
}
export async function checkTokens() {
  if (Object.values(channels).some((c) => c.type === 'pushplus' && !c.token)) await getToken();
}

export async function send(c: Target, msg: OutgoingMessage) {
  const rendered = render(c, msg);
  let body = rendered.body;
  let url = c.url;
  switch (c.type) {
    case 'pushplus': {
      url ??= config.pushplus.api;
      const token = c.token ?? (await getToken());
      quota(token, rendered.content);
      body = { ...body, token };
      break;
    }
    case 'bark':
      url ??= 'https://api.day.app/push';
      body = { ...body, device_key: c.token };
      break;
    case 'telegram':
      url ??= 'https://api.telegram.org/bot' + c.token + '/sendMessage';
      body = { ...body, chat_id: c.chatId };
      break;
    case 'serverchan':
      url ??= 'https://sctapi.ftqq.com/' + c.token + '.send';
      break;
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

const sending = new Set<string>();
export async function dispatch(
  car: number,
  kind: Kind | 'test',
  channel: string,
  msg: OutgoingMessage,
  event = '',
) {
  const db = history();
  const key = [car, kind, channel, event].join('/');
  if (sending.has(key)) throw Error('同一消息正在发送');
  if (
    event &&
    db
      .prepare("select 1 from events where car=? and kind=? and channel=? and event=? and status='accepted'")
      .get(car, kind, channel, event)
  )
    return;
  const target = channels[channel];
  if (!target) throw Error('渠道已删除');
  sending.add(key);
  let error = '';
  try {
    await send(target, msg);
  } catch (e) {
    error = (e as Error).message;
    throw e;
  } finally {
    sending.delete(key);
    db.prepare(
      'insert into events(ts,car,kind,channel,event,title,status,error,message) values(?,?,?,?,?,?,?,?,?)',
    ).run(
      Date.now(),
      car,
      kind,
      channel,
      event,
      msg.title,
      error ? 'failed' : 'accepted',
      error,
      error ? JSON.stringify(msg) : null,
    );
    db.exec('delete from events where id <= (select max(id)-300 from events);');
  }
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
      await dispatch(id, kind, name, msg, key);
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
