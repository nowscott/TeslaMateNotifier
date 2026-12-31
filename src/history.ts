import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { config } from './config.js';

let db: DatabaseSync;
export function history() {
  if (db) return db;
  mkdirSync(config.dataDir, { recursive: true });
  db = new DatabaseSync(config.dataDir + '/notifications.sqlite');
  db.exec(`create table if not exists events(
    id integer primary key, ts integer, car integer, kind text, channel text, event text,
    title text, status text, error text, message text);
    create table if not exists requests(ts integer, account text, fingerprint text);`);
  return db;
}
export function quota(token: string, content: string, now = Date.now()) {
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  const account = hash(token),
    fingerprint = hash(content);
  const day = Math.floor((now + 28800000) / 86400000) * 86400000 - 28800000;
  const conn = history();
  conn.prepare('delete from requests where ts<?').run(Math.min(day, now - 3600000));
  const counts = conn
    .prepare(
      `select count(*) filter(where ts>=?) daily,count(*) filter(where ts>?) minute,
    count(*) filter(where ts>? and fingerprint=?) repeated from requests where account=?`,
    )
    .get(day, now - 60000, now - 3600000, fingerprint, account)!;
  if (Number(counts.daily) >= 200 || Number(counts.minute) >= 5 || Number(counts.repeated) >= 3)
    throw Error('PushPlus 本地限流，暂缓发送');
  conn.prepare('insert into requests values(?,?,?)').run(now, account, fingerprint);
}
