import pg from 'pg';
import { config } from './config.js';

/** 长连接池：常驻进程复用连接，不再每分钟 docker exec 起一次 psql */
export const pool = new pg.Pool({
  host: config.db.host,
  port: config.db.port,
  user: config.db.user,
  password: config.db.password,
  database: config.db.database,
  max: 3,
  idleTimeoutMillis: 60_000,
  connectionTimeoutMillis: 8_000,
  application_name: 'teslamate-notifier',
});

// 空闲连接被数据库断开时不要崩进程，池会在下次查询时自动重连
pool.on('error', (err) => {
  console.error('pg pool error:', err.message);
});

export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const res = await pool.query<T>(text, params);
  return res.rows;
}

export async function queryOne<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T | null> {
  const rows = await query<T>(text, params);
  return rows[0] ?? null;
}