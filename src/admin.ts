import { previewOnly } from './geo.js';
import { createServer, type IncomingMessage, type RequestListener } from 'node:http';
import { createServer as httpsServer } from 'node:https';
import { readFileSync, existsSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import {
  alertNames,
  channels,
  dispatch,
  drivers,
  kinds,
  profile,
  publicSettings,
  recipients,
  saveSettings,
  type Kind,
} from './delivery.js';
import { history } from './history.js';
import { config } from './config.js';
import { cars, chargeStats, driveStats, latestPosition } from './repos/reports.js';
import { query } from './db.js';
import { telemetry } from './alerts.js';
import { render } from './channel.js';
import { previewLatestTrip } from './jobs/trip.js';
import { previewLatestCharge, previewStart } from './jobs/charge.js';
import { buildWeeklyReport } from './jobs/weekly.js';
import { buildPeriod } from './jobs/periods.js';
import { cstDateKey, utcNaive } from './time.js';
import type { OutgoingMessage } from './messages/types.js';
import { importOrder, previewOrder, InputError as OrderInputError } from './receipts.js';
import {
  addExpense,
  addRecurring,
  deleteExpense,
  deleteRecurring,
  listExpenses,
  listRecurringInfo,
  updateExpense,
  LedgerError,
} from './ledger.js';

const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
class InputError extends Error {}
async function dashboard(id: number) {
  const list = await cars();
  const car = list.find((c) => c.id === id) ?? list[0];
  const heartbeat = config.dataDir + '/heartbeat';
  const base = {
    version,
    list,
    car,
    settings: publicSettings(),
    drivers,
    kinds,
    alertNames,
    weekly: config.weekly,
    minTrip: config.rules.minTripKm,
    external: config.externalGeocoding,
    heartbeat: existsSync(heartbeat) ? Number(readFileSync(heartbeat, 'utf8')) : null,
    events: history()
      .prepare(
        `select id,ts,car,channel,title,kind,status,error,
    status='failed' and not exists(select 1 from events b where b.id>a.id and b.car=a.car and b.kind=a.kind
     and b.channel=a.channel and b.event=a.event and a.event!='') retry from events a order by id desc limit 100`,
      )
      .all(),
  };
  if (!car) return base;
  const now = new Date(),
    to = utcNaive(now),
    month = utcNaive(new Date(cstDateKey(now).slice(0, 7) + '-01T00:00:00+08:00'));
  const days = Array.from({ length: 14 }, (_, i) => cstDateKey(new Date(+now - (13 - i) * 86400000)));
  const [trips, charging, pos, daily, recent, state, recentCharges] = await Promise.all([
    driveStats(car.id, month, to),
    chargeStats(car.id, month, to),
    latestPosition(car.id, to),
    query<{ d: string; km: number }>(
      `select to_char(start_date+interval '8 hours','YYYY-MM-DD') d,sum(distance)::float8 km
     from drives where car_id=$1 and start_date >= $2 group by 1`,
      [car.id, utcNaive(new Date(days[0] + 'T00:00:00+08:00'))],
    ),
    query(
      `select d.id, to_char(d.start_date+interval '8 hours','MM/DD HH24:MI') as stamp, d.distance::float8 km,d.duration_min as minutes,
      coalesce(nullif(gs.name,''), nullif(split_part(sa.display_name, ',', 1),''), '未知地点') as "from",
      coalesce(nullif(ge.name,''), nullif(split_part(ea.display_name, ',', 1),''), '未知地点') as "to"
    from drives d
    left join geofences gs on gs.id=d.start_geofence_id
    left join addresses sa on sa.id=d.start_address_id
    left join geofences ge on ge.id=d.end_geofence_id
    left join addresses ea on ea.id=d.end_address_id
    where d.car_id=$1 and d.end_date is not null order by d.id desc limit 20`,
      [car.id],
    ),
    query(`select state::text as status from states where car_id=$1 order by id desc limit 1`, [car.id]),
    query(
      `select id,to_char(start_date+interval '8 hours','YYYY-MM-DD HH24:MI') stamp,
     charge_energy_used::float8 as input,cost::float8 as cost from charging_processes
     where car_id=$1 and end_date is not null order by id desc limit 10`,
      [car.id],
    ),
  ]);
  return {
    ...base,
    trips,
    charging,
    pos,
    recent,
    recentCharges,
    state: state[0]?.status,
    mqtt: telemetry(car.id),
    daily: days.map((d) => ({ d, km: daily.find((x) => x.d === d)?.km ?? 0 })),
  };
}
async function tripsPage(carId: number) {
  const rows = await query<{
    id: number;
    stamp: string;
    endTime: string;
    km: number;
    minutes: number;
    from: string;
    to: string;
    fromRaw: string;
    toRaw: string;
  }>(
    `select d.id,
      to_char(d.start_date+interval '8 hours','YYYY-MM-DD HH24:MI') as stamp,
      to_char(d.end_date+interval '8 hours','HH24:MI') as "endTime",
      d.distance::float8 km, coalesce(d.duration_min,0)::float8 minutes,
      coalesce(nullif(gs.name,''), nullif(split_part(sa.display_name, ',', 1),''), '未知地点') as "from",
      coalesce(nullif(ge.name,''), nullif(split_part(ea.display_name, ',', 1),''), '未知地点') as "to",
      coalesce(nullif(gs.name,''), nullif(sa.display_name,''), '未知地点') as "fromRaw",
      coalesce(nullif(ge.name,''), nullif(ea.display_name,''), '未知地点') as "toRaw"
    from drives d
    left join geofences gs on gs.id=d.start_geofence_id
    left join addresses sa on sa.id=d.start_address_id
    left join geofences ge on ge.id=d.end_geofence_id
    left join addresses ea on ea.id=d.end_address_id
    where d.car_id=$1 and d.end_date is not null order by d.id desc limit 500`,
    [carId],
  );
  const places = await query<{ name: string; n: number; lat: number; lon: number }>(
    `select p.name, count(*)::int n, avg(p.lat)::float8 lat, avg(p.lon)::float8 lon from (
      select coalesce(nullif(gs.name,''), nullif(sa.display_name,''), '未知地点') name,
        coalesce(gs.latitude, sp.latitude) lat, coalesce(gs.longitude, sp.longitude) lon
      from drives d
      left join geofences gs on gs.id=d.start_geofence_id left join addresses sa on sa.id=d.start_address_id
      left join positions sp on sp.id=d.start_position_id
      where d.car_id=$1 and d.end_date is not null
      union all
      select coalesce(nullif(ge.name,''), nullif(ea.display_name,''), '未知地点'),
        coalesce(ge.latitude, ep.latitude), coalesce(ge.longitude, ep.longitude)
      from drives d
      left join geofences ge on ge.id=d.end_geofence_id left join addresses ea on ea.id=d.end_address_id
      left join positions ep on ep.id=d.end_position_id
      where d.car_id=$1 and d.end_date is not null
    ) p group by p.name order by n desc, p.name limit 40`,
    [carId],
  );
  return { rows, places };
}
async function chargesPage(carId: number) {
  const rows = await query<{
    id: number;
    stamp: string;
    endTime: string;
    station: string;
    input: number;
    added: number;
    cost: number | null;
    minutes: number;
  }>(
    `select cp.id,
      to_char(cp.start_date+interval '8 hours','YYYY-MM-DD HH24:MI') as stamp,
      coalesce(to_char(cp.end_date+interval '8 hours','HH24:MI'),'') as "endTime",
      coalesce(nullif(g.name,''), nullif(split_part(a.display_name, ',', 1),''), '未知地点') station,
      coalesce(cp.charge_energy_used,0)::float8 input,
      coalesce(cp.charge_energy_added,0)::float8 added,
      cp.cost::float8 cost, coalesce(cp.duration_min,0)::float8 minutes
    from charging_processes cp
    left join addresses a on a.id=cp.address_id
    left join geofences g on g.id=cp.geofence_id
    where cp.car_id=$1 and cp.end_date is not null order by cp.id desc limit 500`,
    [carId],
  );
  const receipts = profile(carId).receipts ?? {};
  return {
    rows: rows.map((r) => {
      const b = receipts[r.id];
      return b
        ? { ...r, paid: b.paid, billedKwh: b.kwh, station: b.station || r.station }
        : r;
    }),
  };
}
async function preview(id: number, kind: Kind, drive: number) {
  const list = await cars(),
    car = list.find((c) => c.id === id);
  if (!car) throw new InputError('请选择车辆');
  const now = new Date();
  switch (kind) {
    case 'trip':
      return previewLatestTrip(id, undefined, drive);
    case 'charge':
      return previewLatestCharge(id);
    case 'start':
      return previewStart(id);
    case 'weekly':
      return buildWeeklyReport(car, now);
    case 'alert':
      return {
        title: car.name + ' · 车辆提醒示例',
        content: '模拟数据 · 停车后仍有车窗打开',
        template: 'markdown',
      } as OutgoingMessage;
    default:
      return buildPeriod(kind, kind === 'family' ? list : [car], now);
  }
}
async function body(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let len = 0;
  for await (const buf of req) {
    len += buf.length;
    if (len > 131072) throw new InputError('配置超过 128 KiB');
    chunks.push(buf);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw new InputError('请求格式错误');
  }
}
function tokenFromFile(name: string): Buffer | null {
  const file = process.env[name];
  if (!file) return null;
  const key = readFileSync(file, 'utf8').trim();
  if (key.length < 32) throw Error(name + ' 对应令牌至少 32 位');
  return Buffer.from('Bearer ' + key);
}
export function startAdmin() {
  const expected = tokenFromFile('ADMIN_TOKEN_FILE');
  const importExpected = tokenFromFile('IMPORT_TOKEN_FILE');
  if (!expected && !importExpected) return;
  const matches = (token: Buffer, key: Buffer | null) =>
    key !== null && token.length === key.length && timingSafeEqual(token, key);
  const assets = new Map([
    ['/', 'index.html'],
    ['/app.js', 'app.js'],
    ['/style.css', 'style.css'],
  ]);
  const handler: RequestListener = async (req, res) => {
    const path = req.url ?? '';
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; frame-ancestors 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; frame-src 'self' about:; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'",
    );
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    try {
      const asset = assets.get(path);
      if (asset && req.method === 'GET') {
        res.setHeader(
          'Content-Type',
          (
            { 'index.html': 'text/html', 'app.js': 'text/javascript', 'style.css': 'text/css' } as Record<
              string,
              string
            >
          )[asset] + '; charset=utf-8',
        );
        res.end(readFileSync(new URL('../public/' + asset, import.meta.url)));
        return;
      }
      const token = Buffer.from(req.headers.authorization ?? '');
      const isImport = path === '/api/import/preview' || path === '/api/import/confirm';
      const allowed = isImport
        ? matches(token, importExpected) || matches(token, expected)
        : matches(token, expected);
      if (!allowed) {
        res.writeHead(401);
        res.end(isImport ? '{"error":"请输入有效的导入令牌"}' : '{"error":"请输入有效的管理令牌"}');
        return;
      }
      if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json')
        throw new InputError('无效请求');
      const data = await body(req);
      let result: unknown = { ok: true };
      if (isImport) {
        try {
          result =
            path === '/api/import/confirm'
              ? await importOrder({ ...data.order, confirmChargeId: data.confirmChargeId })
              : await previewOrder(data.order);
        } catch (e) {
          if (e instanceof OrderInputError) throw new InputError(e.message);
          throw e;
        }
        res.end(JSON.stringify(result));
        return;
      }
      if (!expected) throw new InputError('未配置管理令牌');
      const id = Number(data.id);
      if (path === '/api/status') result = await dashboard(id);
      else if (path === '/api/trips') {
        if (!Number.isSafeInteger(id) || id < 1) throw new InputError('请选择车辆');
        result = await tripsPage(id);
      } else if (path === '/api/charges') {
        if (!Number.isSafeInteger(id) || id < 1) throw new InputError('请选择车辆');
        result = await chargesPage(id);
      } else if (path === '/api/ledger') {
        result = { rows: listExpenses(), recurring: listRecurringInfo() };
      } else if (path === '/api/recurring/add') {
        try {
          result = addRecurring(data.rule);
        } catch (e) {
          if (e instanceof LedgerError) throw new InputError(e.message);
          throw e;
        }
      } else if (path === '/api/recurring/delete') {
        try {
          result = deleteRecurring(data.id);
        } catch (e) {
          if (e instanceof LedgerError) throw new InputError(e.message);
          throw e;
        }
      } else if (path === '/api/ledger/add') {
        try {
          result = await addExpense(data.record);
        } catch (e) {
          if (e instanceof LedgerError) throw new InputError(e.message);
          throw e;
        }
      } else if (path === '/api/ledger/update') {
        try {
          result = await updateExpense(data.id, data.record);
        } catch (e) {
          if (e instanceof LedgerError) throw new InputError(e.message);
          throw e;
        }
      } else if (path === '/api/ledger/delete') {
        try {
          result = deleteExpense(data.id);
        } catch (e) {
          if (e instanceof LedgerError) throw new InputError(e.message);
          throw e;
        }
      } else if (path === '/api/save') {
        try {
          saveSettings(data.settings);
        } catch (e) {
          throw new InputError((e as Error).message);
        }
        result = publicSettings();
      } else if (path === '/api/preview' || path === '/api/test') {
        const kind = data.kind as Kind;
        const demo = path === '/api/preview' && drivers.includes(data.demo);
        if (!kinds.includes(kind) || (!demo && !Object.hasOwn(channels, data.channel)))
          throw new InputError('请先保存渠道设置');
        const c = demo ? { type: data.demo, style: undefined } : channels[data.channel];
        if (path === '/api/preview') {
          const msg = await previewOnly.run(true, () => preview(id, kind, Number(data.drive)));
          if (!msg) throw new InputError('该车还没有相应记录');
          if (data.style && !['auto', 'compact', 'markdown', 'text'].includes(data.style))
            throw new InputError('样式无效');
          result = render({ ...c, style: data.style || c.style }, msg);
        } else {
          if (data.confirm !== true) throw new InputError('请确认测试');
          await dispatch(0, 'test', data.channel, {
            title: 'TeslaMateNotifier · 测试',
            template: 'html',
            content: '<b>渠道连通测试</b><br>这是一条测试消息，不含车辆数据。',
          });
        }
      } else if (path === '/api/retry') {
        const row = history().prepare("select * from events where id=? and status='failed'").get(data.event);
        if (!row || data.confirm !== true) throw new InputError('该消息无法重发');
        const kind = row.kind as Kind;
        if (
          !Object.hasOwn(channels, String(row.channel)) ||
          (String(kind) !== 'test' && !recipients(Number(row.car), kind).includes(String(row.channel)))
        )
          throw new InputError('原接收渠道已停用');
        if (
          row.event &&
          history()
            .prepare('select 1 from events where id>? and car=? and kind=? and channel=? and event=?')
            .get(row.id, row.car, row.kind, row.channel, row.event)
        )
          throw new InputError('已有更新的投递记录');
        await dispatch(
          Number(row.car),
          kind,
          String(row.channel),
          JSON.parse(String(row.message)),
          String(row.event),
        );
      } else throw new InputError('接口不存在');
      res.end(JSON.stringify(result));
    } catch (e) {
      const known = e instanceof InputError;
      res.writeHead(known ? 400 : 500);
      res.end(JSON.stringify({ error: known ? e.message : '操作失败，请检查推送记录与服务日志' }));
      if (!known) console.error('面板请求失败', path.split('?')[0], (e as Error).name);
    }
  };
  const tls = process.env.ADMIN_TLS_DIR;
  const server = tls
    ? httpsServer({ key: readFileSync(tls + '/key.pem'), cert: readFileSync(tls + '/cert.pem') }, handler)
    : createServer(handler);
  return server.listen(Number(process.env.ADMIN_PORT ?? 8787), process.env.ADMIN_HOST ?? '127.0.0.1');
}
