import { connect, type MqttClient } from 'mqtt';
import { queryOne } from './db.js';
import { deliver, profile, type Profile, type Rule } from './delivery.js';
import type { StateStore } from './state.js';

type Fields = Record<string, string>;
const live = new Map<number, Fields>();
let client: MqttClient | undefined;
export function telemetry(id: number) {
  const f = live.get(id) ?? {};
  return { connected: !!client?.connected, configured: !!process.env.MQTT_HOST, fields: f };
}
export function startMQTT() {
  if (!process.env.MQTT_HOST) return;
  const root = 'teslamate/' + (process.env.MQTT_NAMESPACE ? process.env.MQTT_NAMESPACE + '/' : '') + 'cars/';
  const c = (client = connect({
    host: process.env.MQTT_HOST,
    port: Number(process.env.MQTT_PORT ?? 1883),
    protocol: process.env.MQTT_TLS === 'true' ? 'mqtts' : 'mqtt',
    username: process.env.MQTT_USERNAME,
    password: process.env.MQTT_PASSWORD,
    reconnectPeriod: 10000,
    connectTimeout: 8000,
  }));
  c.on('connect', () =>
    c.subscribe(root + '+/+', (err) => {
      if (err) console.error('MQTT 订阅失败');
    }),
  );
  c.on('error', () => console.error('MQTT 连接异常，请检查配置'));
  c.on('close', () => live.clear());
  c.on('message', (topic, buf) => {
    const [id, k] = topic.slice(root.length).split('/');
    if (
      !/^(state|healthy|battery_level|since|charging_state|plugged_in|charge_limit_soc|time_to_full_charge|locked|windows_open|shift_state|is_user_present|geofence|sentry_mode|tpms_soft_warning_(fl|fr|rl|rr))$/.test(
        k,
      )
    )
      return;
    const fields = live.get(+id) ?? {};
    if (buf.length) fields[k] = buf.toString();
    else delete fields[k];
    live.set(+id, fields);
  });
  return c;
}
interface Snapshot {
  age: number;
  battery: number | null;
  pressure: number | null;
  park: number;
  baseline: number | null;
  charging: boolean;
  driving: boolean;
  home: string | null;
  state: string;
  online: number;
}
interface Flag {
  since: number;
  sent?: boolean;
}
export type Flags = Partial<Record<Rule, Flag>>;
export function evaluate(p: Profile, s: Snapshot, f: Fields, flags: Flags, now: number) {
  const due: { rule: Rule; reason: string; key: string }[] = [];
  if (s.age > 15 || f.healthy === 'false' || ['offline', 'asleep'].includes(f.state ?? s.state)) {
    for (const rule of Object.keys(flags) as Rule[]) if (!flags[rule]?.sent) delete flags[rule];
    return due;
  }
  const battery = f.battery_level ? Number(f.battery_level) : s.battery;
  const low = battery !== null && battery <= (p.low ?? 20);
  const charging = s.charging || f.charging_state === 'Charging' || f.state === 'charging';
  const parked = !s.driving && !['D', 'N', 'R'].includes(f.shift_state) && f.state !== 'driving';
  const unattended = parked && f.is_user_present === 'false';
  const wait = p.delay ?? 10;
  function check(rule: Rule, active: boolean, minutes: number, reason: string) {
    if (!active || !p.alerts?.includes(rule)) {
      delete flags[rule];
      return;
    }
    const flag = (flags[rule] ??= { since: now });
    if (!flag.sent && now - flag.since >= minutes * 60000)
      due.push({ rule, reason, key: rule + '-' + flag.since });
  }
  check('low', low && !charging, 0, '剩余电量 ' + battery + '%');
  check('unlock', unattended && f.locked === 'false', wait, '车辆停放后仍未上锁');
  check('windows', unattended && f.windows_open === 'true', wait, '停车后仍有车窗打开');
  check(
    'interrupted',
    f.charging_state === 'NoPower' ||
      (f.charging_state === 'Stopped' &&
        f.plugged_in === 'true' &&
        battery !== null &&
        battery < Number(f.charge_limit_soc ?? p.target)),
    2,
    '充电已停止，请核对供电、充电计划与目标',
  );
  check(
    'home',
    parked && low && !charging && f.plugged_in === 'false' && (f.geofence ?? s.home) === (p.home ?? '家'),
    wait,
    '已到家，电量 ' + battery + '%，尚未插枪',
  );
  check(
    'tires',
    Object.entries(f).some(([key, v]) => key.startsWith('tpms_soft_warning_') && v === 'true') ||
      (p.tire !== undefined && s.pressure !== null && s.pressure > 0 && s.pressure < p.tire),
    0,
    '车辆报告胎压异常或低于设定值，请查看车机',
  );
  check(
    'awake',
    parked &&
      !charging &&
      f.sentry_mode !== 'true' &&
      s.state === 'online' &&
      Math.min(s.park, s.online) >= (p.awake ?? 120),
    0,
    '车辆停车后持续在线超过 ' + (p.awake ?? 120) + ' 分钟',
  );
  const drop = s.baseline !== null && battery !== null ? s.baseline - battery : 0;
  check(
    'drain',
    parked && !charging && s.park >= 30 && drop >= (p.drain ?? 5),
    0,
    '本次停车已掉电 ' + drop + ' 个百分点',
  );
  return due;
}
export async function runAlerts(store: StateStore) {
  const p = profile(store.carId);
  const state = store.get();
  if (!p.alerts?.length) {
    if (state.flags) {
      delete state.flags;
      await store.save();
    }
    return;
  }
  const s = await queryOne<Snapshot>(
    `with last_stop as (
   select end_date,end_position_id,end_geofence_id from drives where car_id=$1 and end_date is not null order by id desc limit 1
 ) select extract(epoch from (now() at time zone 'UTC'-p.date))/60::float8 age,p.battery_level battery,
 least(p.tpms_pressure_fl,p.tpms_pressure_fr,p.tpms_pressure_rl,p.tpms_pressure_rr)::float8 pressure,
 extract(epoch from (p.date-d.end_date))::float8/60 park,
 case when not exists(select 1 from charging_processes where car_id=$1 and start_date>=d.end_date) then b.battery_level end baseline,
 exists(select 1 from charging_processes where car_id=$1 and end_date is null) charging,
 exists(select 1 from drives where car_id=$1 and end_date is null) driving,g.name home,st.state::text as state,
 extract(epoch from (p.date-st.start_date))::float8/60 online
 from positions p left join last_stop d on true left join positions b on b.id=d.end_position_id
 left join geofences g on g.id=d.end_geofence_id left join states st on st.car_id=p.car_id and st.end_date is null
 where p.car_id=$1 order by p.date desc limit 1`,
    [store.carId],
  );
  if (!s) return;
  const before = JSON.stringify(state.flags);
  const flags = (state.flags ??= {});
  const due = evaluate(p, s, telemetry(store.carId).fields, flags, Date.now());
  if (before !== JSON.stringify(flags)) await store.save();
  for (const { rule, reason, key } of due) {
    await deliver(
      store.carId,
      'alert',
      { title: store.carName + ' · 车辆提醒', content: reason, template: 'markdown' },
      store,
      key,
    );
    flags[rule]!.sent = true;
    await store.save();
  }
}
