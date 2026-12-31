import { profile } from '../delivery.js';
import { query, queryOne } from '../db.js';

export interface ChargeRow {
  id: number;
  carName: string;
  carId: number;
  startLocal: string; // MM/DD HH:mm
  endLocal: string; // HH:mm（未结束时为空串）
  energyAdded: number;
  startBattery: number;
  endBattery: number;
  startRange: number;
  endRange: number;
  durationMin: number;
  geofenceName: string;
  addressName: string;
  cost: string; // 可能为空串
  lat: number;
  lon: number;
  peakPower: number;
  energyUsed: number;
  ended: boolean;
}

const CHARGE_SQL = `
select cp.id as "id", cp.car_id as "carId",
  coalesce(c.name, '我的特斯拉') as "carName",
  to_char(cp.start_date at time zone 'UTC' at time zone 'Asia/Shanghai', 'MM/DD HH24:MI') as "startLocal",
  coalesce(to_char(cp.end_date at time zone 'UTC' at time zone 'Asia/Shanghai', 'HH24:MI'), '') as "endLocal",
  coalesce(cp.charge_energy_added, 0)::float8 as "energyAdded",
  coalesce(cp.start_battery_level, -1)::int as "startBattery",
  coalesce(cp.end_battery_level, -1)::int as "endBattery",
  coalesce(cp.start_ideal_range_km, 0)::float8 as "startRange",
  coalesce(cp.end_ideal_range_km, 0)::float8 as "endRange",
  coalesce(cp.duration_min, 0)::float8 as "durationMin",
  coalesce(g.name, '') as "geofenceName",
  coalesce(a.display_name, '') as "addressName",
  coalesce(cp.cost::text, '') as "cost",
  coalesce(p.latitude, 0)::float8 as "lat",
  coalesce(p.longitude, 0)::float8 as "lon",
  coalesce((select max(charger_power) from charges where charging_process_id = cp.id), 0)::float8 as "peakPower",
  coalesce(cp.charge_energy_used, 0)::float8 as "energyUsed",
  (cp.end_date is not null) as "ended"
from charging_processes cp
join cars c on c.id = cp.car_id
left join addresses a on a.id = cp.address_id
left join geofences g on g.id = cp.geofence_id
left join positions p on p.id = cp.position_id
where cp.id = $1 and cp.car_id = $2`;

export async function maxEndedChargeId(carId: number): Promise<number> {
  const row = await queryOne<{ id: number }>(
    'select coalesce(max(id), 0)::int as id from charging_processes where end_date is not null and car_id = $1',
    [carId],
  );
  return row?.id ?? 0;
}

export async function fetchCharge(chargeId: number, carId: number): Promise<ChargeRow | null> {
  const row = await queryOne<ChargeRow>(CHARGE_SQL, [chargeId, carId]);
  const receipt = profile(carId).receipts?.[chargeId];
  if (row?.ended && receipt) {
    row.cost = ''; // 订单实付在充电详情中展示，避免同时显示两笔费用
    if (receipt.station) row.geofenceName = receipt.station;
  }
  return row;
}

/** 还在充电中（未结束）、ID > afterId 的记录 */
export async function openChargeIds(afterId: number, carId: number): Promise<number[]> {
  const rows = await query<{ id: number }>(
    'select id from charging_processes where end_date is null and id > $1 and car_id = $2 order by id',
    [afterId, carId],
  );
  return rows.map((r) => r.id);
}

/** 已结束、ID > afterId、结束时间早于 cutoff 的记录 */
export async function endedChargeIds(afterId: number, cutoffUtcNaive: string, carId: number): Promise<number[]> {
  const rows = await query<{ id: number }>(
    `select id from charging_processes
     where end_date is not null and id > $1 and end_date <= $2 and car_id = $3
     order by id`,
    [afterId, cutoffUtcNaive, carId],
  );
  return rows.map((r) => r.id);
}
