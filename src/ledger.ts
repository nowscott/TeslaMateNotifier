import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { cstDateKey } from './time.js';

export interface Expense {
  id: string;
  date: string; // YYYY-MM-DD
  category: string;
  title: string;
  amount: number;
  note?: string;
  odometer?: number;
  createdAt: string;
}

export class LedgerError extends Error {}

const file = () => path.join(config.dataDir, 'ledger.json');

function readExpenses(): Expense[] {
  try {
    const rows = JSON.parse(fs.readFileSync(file(), 'utf8'));
    if (!Array.isArray(rows)) throw Error('记账文件格式错误');
    return rows as Expense[];
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
}

function write(rows: Expense[]) {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const tmp = file() + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(rows, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file());
}

function check(input: Partial<Expense>) {
  if (
    !input ||
    typeof input.date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(input.date) ||
    !Number.isFinite(Date.parse(input.date + 'T00:00:00Z')) ||
    typeof input.category !== 'string' ||
    !input.category.trim() ||
    input.category.length > 30 ||
    typeof input.title !== 'string' ||
    !input.title.trim() ||
    input.title.length > 100 ||
    typeof input.amount !== 'number' ||
    !Number.isFinite(input.amount) ||
    input.amount < 0 ||
    (input.note !== undefined && (typeof input.note !== 'string' || input.note.length > 500)) ||
    (input.odometer !== undefined && (typeof input.odometer !== 'number' || !Number.isFinite(input.odometer) || input.odometer < 0))
  )
    throw new LedgerError('请检查日期（YYYY-MM-DD）、分类、项目名称和金额');
}

export function listExpenses(): Expense[] {
  materializeRecurring();
  return readExpenses();
}

export function addExpense(input: Partial<Expense>): Expense {
  check(input);
  const rows = readExpenses();
  const row: Expense = {
    id: randomUUID(),
    date: input.date!,
    category: input.category!.trim(),
    title: input.title!.trim(),
    amount: Math.round(input.amount! * 100) / 100,
    createdAt: new Date().toISOString(),
  };
  if (input.note?.trim()) row.note = input.note.trim();
  if (input.odometer !== undefined) row.odometer = input.odometer;
  rows.push(row);
  write(rows);
  return row;
}

export function updateExpense(id: string, input: Partial<Expense>): Expense {
  if (typeof id !== 'string' || !id) throw new LedgerError('缺少记录 ID');
  materializeRecurring();
  const rows = readExpenses();
  const idx = rows.findIndex((x) => x.id === id);
  if (idx < 0) throw new LedgerError('记录不存在');
  const merged = { ...rows[idx], ...input, id: rows[idx].id, createdAt: rows[idx].createdAt };
  check(merged);
  const row: Expense = {
    id: merged.id,
    date: merged.date,
    category: merged.category.trim(),
    title: merged.title.trim(),
    amount: Math.round(merged.amount * 100) / 100,
    createdAt: merged.createdAt,
  };
  if (merged.note?.trim()) row.note = merged.note.trim();
  if (merged.odometer !== undefined) row.odometer = merged.odometer;
  rows[idx] = row;
  write(rows);
  return row;
}

export function deleteExpense(id: string) {
  materializeRecurring();
  const rows = readExpenses();
  const next = rows.filter((x) => x.id !== id);
  if (next.length === rows.length) throw new LedgerError('记录不存在');
  write(next);
  return { ok: true };
}

export interface RecurringRule {
  id: string;
  title: string;
  category: string;
  amount: number;
  startDate: string; // YYYY-MM-DD
  periods: number;
  finalAmount?: number;
  note?: string;
  createdAt: string;
  posted?: string[];
}

export interface RecurringInfo extends RecurringRule {
  paidPeriods: number;
  nextDate: string | null;
}

const recurringFile = () => path.join(config.dataDir, 'recurring.json');

function readRecurring(): RecurringRule[] {
  try {
    const rows = JSON.parse(fs.readFileSync(recurringFile(), 'utf8'));
    if (!Array.isArray(rows)) throw Error('定期账单文件格式错误');
    return rows as RecurringRule[];
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
}

function writeRecurring(rows: RecurringRule[]) {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const tmp = recurringFile() + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(rows, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, recurringFile());
}

function isDate(s: unknown): s is string {
  return (
    typeof s === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(s) &&
    !Number.isNaN(Date.parse(s + 'T00:00:00Z'))
  );
}

export function addMonthsClamped(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const day = Math.min(d, lastDay);
  return `${first.getUTCFullYear()}-${String(first.getUTCMonth() + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function checkRecurring(input: Partial<RecurringRule>) {
  if (
    !input ||
    !isDate(input.startDate) ||
    typeof input.category !== 'string' ||
    !input.category.trim() ||
    input.category.length > 30 ||
    typeof input.title !== 'string' ||
    !input.title.trim() ||
    input.title.length > 100 ||
    typeof input.amount !== 'number' ||
    !Number.isFinite(input.amount) ||
    input.amount <= 0 ||
    !Number.isInteger(input.periods) ||
    input.periods! < 1 ||
    input.periods! > 120 ||
    (input.finalAmount !== undefined &&
      (typeof input.finalAmount !== 'number' || !Number.isFinite(input.finalAmount) || input.finalAmount < 0)) ||
    (input.note !== undefined && (typeof input.note !== 'string' || input.note.length > 500))
  )
    throw new LedgerError('请检查定期账单的起始日期、分类、项目、金额和期数');
}

/** 把已到期的定期账单自动记入账本；同一期只会记一次 */
export function materializeRecurring(now = new Date()): number {
  const rules = readRecurring();
  if (!rules.length) return 0;
  const today = cstDateKey(now);
  const rows = readExpenses();
  const ids = new Set(rows.map((x) => x.id));
  let ruleChanged = false;
  let added = 0;
  for (const rule of rules) {
    const posted = new Set(rule.posted ?? []);
    let changed = false;
    for (let i = 0; i < rule.periods; i++) {
      const due = addMonthsClamped(rule.startDate, i);
      if (due > today) break;
      const key = 'm' + (i + 1);
      if (!posted.has(key)) {
        const id = `rc:${rule.id}:${key}`;
        if (!ids.has(id)) {
          rows.push({
            id,
            date: due,
            category: rule.category,
            title: `${rule.title}（第${i + 1}/${rule.periods}期）`,
            amount: Math.round(rule.amount * 100) / 100,
            ...(rule.note?.trim() ? { note: rule.note.trim() } : {}),
            createdAt: new Date().toISOString(),
          });
          ids.add(id);
          added++;
        }
        posted.add(key);
        changed = true;
      }
      if (i === rule.periods - 1 && rule.finalAmount && rule.finalAmount > 0 && !posted.has('final')) {
        const id = `rc:${rule.id}:final`;
        if (!ids.has(id)) {
          rows.push({
            id,
            date: due,
            category: rule.category,
            title: `${rule.title}尾款`,
            amount: Math.round(rule.finalAmount * 100) / 100,
            ...(rule.note?.trim() ? { note: rule.note.trim() } : {}),
            createdAt: new Date().toISOString(),
          });
          ids.add(id);
          added++;
        }
        posted.add('final');
        changed = true;
      }
    }
    if (changed) {
      rule.posted = [...posted];
      ruleChanged = true;
    }
  }
  if (added) write(rows);
  if (ruleChanged) writeRecurring(rules);
  return added;
}

export function listRecurringInfo(now = new Date()): RecurringInfo[] {
  const today = cstDateKey(now);
  return readRecurring().map((rule) => {
    const posted = new Set(rule.posted ?? []);
    const paidPeriods = Array.from({ length: rule.periods }, (_, i) => 'm' + (i + 1)).filter((k) =>
      posted.has(k),
    ).length;
    let nextDate: string | null = null;
    for (let i = 0; i < rule.periods; i++) {
      const due = addMonthsClamped(rule.startDate, i);
      if (!posted.has('m' + (i + 1)) || due > today) {
        nextDate = due;
        break;
      }
    }
    if (!nextDate && rule.finalAmount && rule.finalAmount > 0 && !posted.has('final'))
      nextDate = addMonthsClamped(rule.startDate, rule.periods - 1);
    return { ...rule, paidPeriods, nextDate };
  });
}

export function addRecurring(input: Partial<RecurringRule>): RecurringInfo[] {
  checkRecurring(input);
  const rules = readRecurring();
  rules.push({
    id: randomUUID(),
    title: input.title!.trim(),
    category: input.category!.trim(),
    amount: Math.round(input.amount! * 100) / 100,
    startDate: input.startDate!,
    periods: input.periods!,
    ...(input.finalAmount !== undefined ? { finalAmount: Math.round(input.finalAmount * 100) / 100 } : {}),
    ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    createdAt: new Date().toISOString(),
    posted: [],
  });
  writeRecurring(rules);
  materializeRecurring();
  return listRecurringInfo();
}

export function deleteRecurring(id: string) {
  if (typeof id !== 'string' || !id) throw new LedgerError('缺少定期账单 ID');
  const rules = readRecurring();
  const next = rules.filter((x) => x.id !== id);
  if (next.length === rules.length) throw new LedgerError('定期账单不存在');
  writeRecurring(next);
  return { ok: true };
}
