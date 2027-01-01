import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';

const dir = await mkdtemp(join(tmpdir(), 'tmn-ui-'));
after(() => rm(dir, { recursive: true }));
process.env.DATA_DIR = dir;
delete process.env.SETTINGS_FILE;
process.env.ADMIN_TOKEN_FILE = join(dir, 'key');
process.env.ADMIN_PORT = '0';
process.env.ADMIN_HOST = '127.0.0.1';
const token = 'x'.repeat(48);
await writeFile(process.env.ADMIN_TOKEN_FILE, token);
const { render } = await import('../dist/channel.js');
const { quota, history } = await import('../dist/history.js');
const { startAdmin } = await import('../dist/admin.js');
const { evaluate } = await import('../dist/alerts.js');
const { dispatch } = await import('../dist/delivery.js');

test('PushPlus 先去掉地图，超长文本不截断标签且保留 Unicode', () => {
  const msg = {
    title: '标题'.repeat(100),
    content: '<b>概览</b><!--route-->' + '图'.repeat(22000) + '<!--endroute-->',
    template: 'html',
  };
  const a = render({ type: 'pushplus' }, msg);
  assert.equal(a.format, 'html');
  assert.equal(a.title.length, 100);
  assert.equal(a.content, '<b>概览</b>');
  const b = render({ type: 'pushplus' }, { ...msg, content: '<p>' + '🚗'.repeat(18000) + '</p>' });
  assert.equal(b.format, 'txt');
  assert.ok(b.size <= 20000);
  assert.ok(b.content.isWellFormed());
});
test('不同协议保留各自格式，字节预算按 UTF-8', () => {
  const m = { title: '<test>', content: '<b>车型</b>', markdown: '中文'.repeat(1800), template: 'html' };
  const w = render({ type: 'wecom' }, m);
  assert.ok(Buffer.byteLength(w.body.markdown.content) <= 4096);
  assert.equal(render({ type: 'feishu' }, m).body.msg_type, 'interactive');
  assert.equal(render({ type: 'dingtalk' }, m).body.msgtype, 'markdown');
  assert.match(render({ type: 'telegram' }, m).body.text, /&lt;test&gt;/);
  assert.equal(render({ type: 'bark' }, m).body.group, 'TeslaMate');
  assert.equal(render({ type: 'serverchan' }, m).body.desp, m.markdown);
  assert.equal(render({ type: 'webhook' }, m).body.content, m.content);
});
test('PushPlus 按令牌限频并隔离相同正文窗口', () => {
  const now = Date.now();
  for (let i = 0; i < 3; i++) quota('one', 'msg', now);
  assert.throws(() => quota('one', 'msg', now), /限流/);
  quota('two', 'msg', now);
  for (let i = 0; i < 2; i++) quota('one', 'other', now);
  assert.throws(() => quota('one', 'next', now), /限流/);
  quota('one', 'next', now + 61000);
});
test('八类提醒、延迟触发、离线与驾驶状态抑制以及恢复后再提醒', () => {
  const p = { alerts: ['low', 'drain', 'interrupted', 'unlock', 'windows', 'home', 'tires', 'awake'], delay: 10 };
  const s = {
    age: 2,
    pressure: 2.5,
    battery: 15,
    park: 140,
    baseline: 25,
    driving: false,
    charging: false,
    state: 'online',
    online: 135,
  };
  const f = {
    is_user_present: 'false',
    windows_open: 'true',
    locked: 'false',
    plugged_in: 'false',
    geofence: '家',
    tpms_soft_warning_fl: 'true',
  };
  const flags = {};
  assert.deepEqual(
    evaluate(p, s, f, flags, 0)
      .map((x) => x.rule)
      .sort(),
    ['awake', 'drain', 'low', 'tires'],
  );
  flags.low.sent = true;
  const due = evaluate(p, s, f, flags, 600000).map((x) => x.rule);
  assert.ok(['windows', 'unlock', 'home'].every((k) => due.includes(k)));
  assert.ok(!due.includes('low'));
  assert.equal(evaluate(p, s, { ...f, state: 'offline' }, flags, 600001).length, 0);
  assert.equal(evaluate(p, { ...s, age: 90 }, f, flags, 800000).length, 0);
  evaluate(p, { ...s, battery: 50, driving: true }, { charging_state: 'NoPower' }, flags, 900000);
  const later = evaluate(p, { ...s, driving: true }, { ...f, charging_state: 'NoPower' }, flags, 1020000).map(
    (x) => x.rule,
  );
  assert.ok(later.includes('low') && later.includes('interrupted') && !later.includes('unlock'));
});
test('哨兵模式开启时抑制停车持续在线提醒', () => {
  const p = { alerts: ['awake', 'low'], awake: 120 };
  const s = {
    age: 2,
    pressure: 2.5,
    battery: 15,
    park: 140,
    baseline: null,
    driving: false,
    charging: false,
    state: 'online',
    online: 135,
  };
  assert.equal(
    evaluate(p, s, { sentry_mode: 'true' }, {}, 0).some((x) => x.rule === 'awake'),
    false,
  );
  const rules = evaluate(p, s, { sentry_mode: 'false' }, {}, 0).map((x) => x.rule);
  assert.ok(rules.includes('awake') && rules.includes('low'));
});
test('面板认证、凭据脱敏、路由校验、模拟预览和重发去重', async (t) => {
  const server = startAdmin();
  await once(server, 'listening');
  t.after(() => server.close());
  const local = globalThis.fetch;
  const post = (path, data, auth = token) =>
    local('http://127.0.0.1:' + server.address().port + '/api/' + path, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + auth, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
  const settings = {
    channels: { test: { type: 'pushplus', token: 'private-value' } },
    routes: { default: ['test'] },
  };
  assert.equal((await post('save', { settings }, 'bad')).status, 401);
  assert.equal((await post('save', { settings, confirm: false })).status, 200);
  const safe = await (await post('save', { settings })).json();
  assert.equal(safe.channels.test.token, '••••');
  assert.equal((await post('save', { settings: safe })).status, 200);
  safe.channels.test.url = 'https://example.invalid';
  assert.equal((await post('save', { settings: safe })).status, 400);
  assert.equal((await post('test', { channel: 'test', kind: 'trip' })).status, 400);
  assert.equal(
    (await post('test', { demo: 'telegram', channel: 'demo:telegram', kind: 'trip', confirm: true })).status,
    400,
  );
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ code: ++calls === 1 ? 500 : 200 }));
  const msg = { title: 'T', content: 'test', template: 'markdown' };
  await assert.rejects(dispatch(1, 'trip', 'test', msg, '3'), /500/);
  const row = history().prepare('select * from events').get();
  assert.equal(row.status, 'failed');
  assert.ok(!JSON.stringify(row).includes('private-value'));
  assert.equal((await post('retry', { event: row.id, confirm: true })).status, 200);
  await dispatch(1, 'trip', 'test', msg, '3');
  assert.equal(calls, 2);
  assert.equal((await post('retry', { event: row.id, confirm: true })).status, 400);
});
