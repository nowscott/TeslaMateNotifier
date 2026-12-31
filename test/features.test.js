import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dir = await mkdtemp(join(tmpdir(), 'tm-tests-'));
after(() => rm(dir, { recursive: true }));
process.env.DATA_DIR = dir;
process.env.SETTINGS_FILE = join(dir, 'settings.json');
await writeFile(
  process.env.SETTINGS_FILE,
  JSON.stringify({
    channels: {
      a: { type: 'webhook', url: 'https://a.invalid' },
      b: { type: 'webhook', url: 'https://b.invalid' },
    },
    routes: { default: ['a'], weekly: ['b'], family: ['b'] },
    cars: { 2: { routes: { default: ['b'], trip: ['a', 'b'] } } },
  }),
);
const { send, deliver, recipients } = await import('../dist/delivery.js');
const { chargeMetrics } = await import('../dist/metrics.js');
const { period } = await import('../dist/jobs/periods.js');
const { StateStore } = await import('../dist/state.js');
const msg = { title: 'Example', content: '<div>sample</div>', template: 'html' };

test('8 个推送协议与业务失败响应', async (t) => {
  let body, reply;
  t.mock.method(globalThis, 'fetch', async (_, o) => {
    body = JSON.parse(o.body);
    return Response.json(reply);
  });
  for (const type of ['pushplus', 'telegram', 'bark', 'wecom', 'dingtalk', 'feishu', 'serverchan', 'webhook']) {
    const channel = { type, token: 'test', chatId: '1', url: 'https://test.invalid' };
    reply =
      type === 'telegram'
        ? { ok: true }
        : ['pushplus', 'bark'].includes(type)
          ? { code: 200 }
          : ['wecom', 'dingtalk'].includes(type)
            ? { errcode: 0 }
            : { code: 0 };
    await send(channel, msg);
    assert.match(JSON.stringify(body), /sample/);
    if (type === 'webhook') continue;
    reply = { ok: false, code: 500 };
    await assert.rejects(send(channel, msg), /500/);
  }
});
test('分车路由与部分失败重启续发', async (t) => {
  assert.deepEqual(recipients(1, 'weekly'), ['b']);
  assert.deepEqual(recipients(1, 'trip'), ['a']);
  assert.deepEqual(recipients(2, 'charge'), ['b']);
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    urls.push(url);
    return new Response('', { status: urls.length === 2 ? 503 : 200 });
  });
  await assert.rejects(deliver(2, 'trip', msg, new StateStore(2), '8'), /503/);
  const s = new StateStore(2);
  await s.load();
  assert.equal((await new StateStore(1).load()).pending, undefined);
  s.get().pending.trip.next = 0;
  await deliver(2, 'trip', msg, s, '8');
  assert.deepEqual(urls, ['https://a.invalid', 'https://b.invalid', 'https://b.invalid']);
});
test('跨年与闰月按北京时间切分', () => {
  const d = new Date('2026-12-31T16:00:00Z');
  assert.equal(period(d, 'yearly').key, '2026');
  assert.equal(period(d, 'monthly').key, '2026-12');
  const { start, end } = period(new Date('2024-03-01T02:00Z'), 'monthly');
  assert.equal((end - start) / 86400000, 29);
});
test('分时计费按充入增量加权，缺少目标时不编造到达时间', () => {
  const samples = [
    { kw: 10, hour: 1, added: 3, level: 30, ts: 0 },
    { kw: 10, hour: 2, added: 9, level: 40, ts: 0 },
  ];
  const prices = Array(24).fill(1);
  prices[2] = 2;
  const result = chargeMetrics(
    { ended: true, durationMin: 60, energyAdded: 9, energyUsed: 10, peakPower: 10 },
    samples,
    { prices },
  );
  assert.match(result.join(' '), /16.67/);
  const offset = samples.map((x) => ({ ...x, added: x.added + 1 }));
  assert.deepEqual(
    chargeMetrics({ ended: true, durationMin: 60, energyAdded: 9, energyUsed: 10, peakPower: 10 }, offset, {
      prices,
    }),
    result,
  );
  assert.deepEqual(chargeMetrics({ ended: false }, samples, {}), []);
  assert.match(chargeMetrics({ ended: false }, samples, { target: 80, capacity: 50 }).join(' '), /10:00/);
});

test('月报在北京时间 08:00 触发，重启不重复，过期跳过', async (t) => {
  const { runPeriod } = await import('../dist/jobs/periods.js');
  const { pool } = await import('../dist/db.js');
  t.mock.method(pool, 'query', async () => ({ rows: [] }));
  const req = t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 200 }));
  const list = [{ id: 3, name: 'Test' }];
  const s = new StateStore(3);
  const due = new Date('2027-01-01T00:00:00Z');
  await runPeriod('monthly', list, s, new Date(+due - 1));
  assert.equal(req.mock.callCount(), 0);
  await runPeriod('monthly', list, s, due);
  await s.load();
  await runPeriod('monthly', list, s, due);
  await runPeriod('yearly', list, s, new Date(+due + 25 * 3600000));
  assert.equal(req.mock.callCount(), 1);
  assert.equal(s.get().periods.monthly, '2026-12');
});
