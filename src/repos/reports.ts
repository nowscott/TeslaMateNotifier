import { profile } from '../delivery.js';
import { query, queryOne } from '../db.js';

export interface CarRow {
  id: number;
  name: string;
}

export interface DriveStats {
  n: number;
  km: number;
  minutes: number;
  vmax: number;
}

export interface ChargeStats {
  n: number;
  kwh: number;
  cost: number;
  costed: number;
  billed: number;
  receipts: number;
  estimated: number;
  estimates: number;
}

export interface LongestDrive {
  distance: number;
  minutes: number;
  startLocal: string;
}

export interface LatestPosition {
  battery: number;
  rangeKm: number;
  odometer: number;
  updatedAt: string;
}

export async function cars(): Promise<CarRow[]> {
  return query<CarRow>("select id::int as id, coalesce(name, '我的特斯拉') as name from cars order by id");
}

export async function driveStats(carId: number, startUtc: string, endUtc: string): Promise<DriveStats> {
  const row = await queryOne<DriveStats>(
    `select count(*)::int as n,
            coalesce(sum(distance), 0)::float8 as km,
            coalesce(sum(duration_min), 0)::float8 as minutes,
            coalesce(max(speed_max), 0)::float8 as vmax
     from drives
     where car_id = $1 and start_date >= $2 and start_date < $3`,
    [carId, startUtc, endUtc],
  );
  return row ?? { n: 0, km: 0, minutes: 0, vmax: 0 };
}

export async function chargeStats(carId: number, startUtc: string, endUtc: string): Promise<ChargeStats> {
  const p = profile(carId);
  const row = await queryOne<ChargeStats>(
    `with sessions as (
       select id,charge_energy_used,charge_energy_added,
       coalesce(($5::jsonb -> id::text ->> 'paid')::numeric,cost) as cost,
       ($5::jsonb -> id::text ->> 'kwh')::numeric as billed
       from charging_processes where car_id=$1 and start_date >= $2 and start_date < $3
     ) select count(*)::int as n,coalesce(sum(billed),0)::float8 as billed,count(billed)::int as receipts,
            coalesce(sum(round((charge_energy_used * ($4::jsonb ->> id::text)::numeric)::numeric,2)) filter(where cost is null and charge_energy_used>0),0)::float8 as estimated,
            (count(*) filter(where cost is null and charge_energy_used>0 and ($4::jsonb ->> id::text) is not null))::int as estimates,
            coalesce(sum(charge_energy_added), 0)::float8 as kwh,
            coalesce(sum(coalesce(cost, 0)), 0)::float8 as cost,
            (count(*) filter (where cost is not null))::int as costed
     from sessions`,
    [carId, startUtc, endUtc, JSON.stringify(p.chargePrices ?? {}), JSON.stringify(p.receipts ?? {})],
  );
  return row ?? { n: 0, kwh: 0, cost: 0, costed: 0, billed: 0, receipts: 0, estimated: 0, estimates: 0 };
}

export async function longestDrive(carId: number, startUtc: string, endUtc: string): Promise<LongestDrive | null> {
  const rows = await query<LongestDrive>(
    `select distance::float8 as distance,
            coalesce(duration_min, 0)::float8 as minutes,
            to_char(start_date at time zone 'UTC' at time zone 'Asia/Shanghai', 'MM/DD HH24:MI') as "startLocal"
     from drives
     where car_id = $1 and start_date >= $2 and start_date < $3 and distance is not null
     order by distance desc nulls last
     limit 1`,
    [carId, startUtc, endUtc],
  );
  return rows[0] ?? null;
}

export async function latestPosition(carId: number, endUtc: string): Promise<LatestPosition | null> {
  return queryOne<LatestPosition>(
    `select battery_level::int as battery,
            coalesce(ideal_battery_range_km, 0)::float8 as "rangeKm",
            coalesce(odometer, 0)::float8 as odometer,
            to_char(date at time zone 'UTC' at time zone 'Asia/Shanghai', 'MM/DD HH24:MI') as "updatedAt"
     from positions
     where car_id = $1 and date < $2
     order by date desc
     limit 1`,
    [carId, endUtc],
  );
}
export interface DailyKm {
  /** 0=周一 … 6=周日 */
  weekday: number;
  km: number;
}

/** 本周每天的里程（按北京时间切日，周一为 0），用于周报柱状图 */
export async function dailyDriveKm(carId: number, startUtc: string, endUtc: string): Promise<DailyKm[]> {
  const rows = await query<{ d: string; km: number }>(
    `select to_char((start_date at time zone 'UTC' at time zone 'Asia/Shanghai')::date, 'ID') as d,
            coalesce(sum(distance), 0)::float8 as km
     from drives
     where car_id = $1 and start_date >= $2 and start_date < $3
     group by 1`,
    [carId, startUtc, endUtc],
  );
  const out: DailyKm[] = Array.from({ length: 7 }, (_, i) => ({ weekday: i, km: 0 }));
  for (const r of rows) {
    const idx = Number(r.d) - 1; // ISO day 1..7 → 0..6
    if (idx >= 0 && idx < 7) out[idx].km = r.km;
  }
  return out;
}
