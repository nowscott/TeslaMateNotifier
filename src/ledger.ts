import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';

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

export function listExpenses(): Expense[] {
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

export function addExpense(input: Partial<Expense>): Expense {
  check(input);
  const rows = listExpenses();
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
  const rows = listExpenses();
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
  const rows = listExpenses();
  const next = rows.filter((x) => x.id !== id);
  if (next.length === rows.length) throw new LedgerError('记录不存在');
  write(next);
  return { ok: true };
}
