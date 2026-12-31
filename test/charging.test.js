import test from 'node:test';
import assert from 'node:assert/strict';
import { tariff, estimate, energyBreakdown, chargeSegments, summarizeSegments } from '../dist/charging.js';
import { energyMatches } from '../dist/receipts.js';

test('站点电价格式：固定价与跨时段分时价', () => {
  assert.deepEqual(tariff(' 0.65 '), [{ start: 0, price: 0.65 }]);
  const t = tariff('00:00=0.45, 08:00=1.1, 22:00=0.45');
  assert.equal(t.length, 3);
  assert.deepEqual(t.map((x) => x.start), [0, 480, 1320]);
  for (const bad of ['', '08:00=0.5', '00:00=0.5, 00:00=0.4', 'abc', '-1'])
    assert.throws(() => tariff(bad));
});

test('跨价格边界按时间比例分摊估算', () => {
  // 北京时间 07:00 → 09:00（时间戳按 UTC 表示），前 1 小时 0.5 元，后 1 小时 1 元
  const base = Date.parse('2026-12-31T23:00:00Z'); // 北京 07:00
  const samples = [
    { kw: 7, level: 20, hour: 7, added: 0, ts: base },
    { kw: 7, level: 30, hour: 8, added: 7, ts: base + 3600000 },
    { kw: 7, level: 40, hour: 9, added: 14, ts: base + 7200000 },
  ];
  // 车端输入 14 kWh，均价 0.75 元/kWh → 10.5 元
  assert.equal(estimate(samples, 14, 14, '00:00=0.5, 08:00=1.0'), 10.5);
  assert.equal(estimate(samples, 14, 14, '1.0'), 14);
  assert.equal(estimate([], 14, 14, '1.0'), undefined);
});

test('分段：采样空洞与连续零功率视为中断', () => {
  const t = Date.parse('2026-12-31T12:00:00Z');
  const s = [
    { kw: 0, level: 10, hour: 20, added: 0, ts: t },
    { kw: 6, level: 12, hour: 20, added: 2, ts: t + 60000 },
    { kw: 6, level: 20, hour: 20, added: 10, ts: t + 600000 },
    { kw: 0, level: 20, hour: 20, added: 10, ts: t + 660000 },
    { kw: 0, level: 20, hour: 20, added: 10, ts: t + 720000 },
    { kw: 6, level: 25, hour: 20, added: 15, ts: t + 900000 },
    { kw: 6, level: 30, hour: 20, added: 20, ts: t + 1500000 },
  ];
  const segs = chargeSegments(s);
  assert.equal(segs.length, 2);
  assert.equal(segs[0].added, 8);
  assert.equal(segs[1].added, 5);
  const lines = summarizeSegments(s);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /分 2 段/);
  assert.deepEqual(summarizeSegments(s.slice(0, 3)), []);
});

test('电量对账展示计费量、车端输入与充入电池的差值', () => {
  const lines = energyBreakdown(55, 52, 49);
  assert.match(lines[0], /计量差/);
  assert.match(lines[1], /效率 94\.2%/);
  assert.match(lines[2], /到电池比例 89\.1%/);
  assert.deepEqual(energyBreakdown(undefined, 0, 0), []);
});

test('订单电量匹配容差：max(0.3 kWh, 15%)', () => {
  assert.equal(energyMatches(1, 1.3), true);
  assert.equal(energyMatches(1, 1.31), false);
  assert.equal(energyMatches(40, 46), true);
  assert.equal(energyMatches(40, 46.1), false);
  assert.equal(energyMatches(0, 0), false);
});
