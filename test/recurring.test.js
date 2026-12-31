import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = await mkdtemp(join(tmpdir(), 'tmn-recurring-'));
after(() => rm(dir, { recursive: true, force: true }));
process.env.DATA_DIR = dir;
const { addRecurring, deleteRecurring, listExpenses, listRecurringInfo, materializeRecurring } = await import(
  '../dist/ledger.js'
);

test('定期账单到期自动入账，末期另记尾款且不重复', () => {
  const rules = addRecurring({
    title: '特斯拉车贷',
    category: '购车',
    amount: 2428.33,
    startDate: '2027-01-02',
    periods: 60,
    finalAmount: 39900,
    note: '5年0息 · 60期 · 尾款¥39,900',
  });
  assert.equal(rules.length, 1);
  assert.equal(rules[0].nextDate, '2027-01-02');
  assert.equal(rules[0].paidPeriods, 0);
  assert.equal(materializeRecurring(new Date('2027-01-01T12:00:00+08:00')), 0);
  assert.equal(materializeRecurring(new Date('2027-01-02T00:05:00+08:00')), 1);
  assert.equal(materializeRecurring(new Date('2027-02-02T12:00:00+08:00')), 1);
  assert.equal(materializeRecurring(new Date('2031-12-02T12:00:00+08:00')), 59);
  assert.equal(materializeRecurring(new Date('2032-01-02T12:00:00+08:00')), 0);
  const rows = listExpenses();
  assert.equal(rows.length, 61);
  assert.equal(rows.filter((x) => x.title.includes('尾款')).length, 1);
  assert.equal(rows.find((x) => x.title.includes('尾款')).amount, 39900);
  assert.equal(rows.find((x) => x.title.includes('第60/60期')).amount, 2428.33);
  assert.equal(rows.find((x) => x.title.includes('第60/60期')).date, '2031-12-02');
  assert.equal(Math.round(rows.reduce((n, x) => n + x.amount, 0) * 100) / 100, 185599.8);
  const info = listRecurringInfo(new Date('2032-01-02T12:00:00+08:00'));
  assert.equal(info[0].paidPeriods, 60);
  assert.equal(info[0].nextDate, null);
  deleteRecurring(info[0].id);
  assert.equal(listRecurringInfo().length, 0);
});
