import { query, queryOne } from '../db.js';

export interface TripRow {
  id: number;
  carName: string;
  carId: number;
  startLocal: string; // MM/DD HH:mm（北京时间）
  endLocal: string; // HH:mm（北京时间）
  distance: number;
  durationMin: number;
  speedMax: number;
  startGeofence: string;
  endGeofence: string;
  startAddress: string;
  endAddress: string;
  startBattery: number;
  endBattery: number;
  startRange: number;
  endRange: number;
  movingAvgSpeed: number;
  startLat: number;
  startLon: number;
  endLat: number;
  endLon: number;
  outsideTemp: number | null;
  insideTemp: number | null;
  powerMax: number | null;
  powerMin: number | null;
  ascent: number | null;
  descent: number | null;
}

export async function maxDriveId(carId: number): Promise<number> {
  const row = await queryOne<{ id: number }>(
    'select coalesce(max(id), 0)::int as id from drives where end_date is not null and car_id = $1',
    [carId],
  );
  return row?.id ?? 0;
}

/** 已结束、ID > afterId、结束时间早于 cutoff 的行程（cutoff 为 UTC 朴素时间字符串） */
export async function pendingDriveIds(afterId: number, cutoffUtcNaive: string, carId: number): Promise<number[]> {
  const rows = await query<{ id: number }>(
    `select id from drives
     where end_date is not null and id > $1 and end_date <= $2 and car_id = $3
     order by id`,
    [afterId, cutoffUtcNaive, carId],
  );
  return rows.map((r) => r.id);
}

const TRIP_SQL = `
select d.id as "id", d.car_id as "carId",
  coalesce(c.name, '我的特斯拉') as "carName",
  to_char(d.start_date at time zone 'UTC' at time zone 'Asia/Shanghai', 'MM/DD HH24:MI') as "startLocal",
  to_char(d.end_date at time zone 'UTC' at time zone 'Asia/Shanghai', 'HH24:MI') as "endLocal",
  coalesce(d.distance, 0)::float8 as "distance",
  coalesce(d.duration_min, 0)::float8 as "durationMin",
  coalesce(d.speed_max, 0)::float8 as "speedMax",
  coalesce(gs.name, '') as "startGeofence",
  coalesce(ge.name, '') as "endGeofence",
  coalesce(sa.display_name, '') as "startAddress",
  coalesce(ea.display_name, '') as "endAddress",
  coalesce((select battery_level from positions where drive_id = d.id order by date limit 1), -1)::int as "startBattery",
  coalesce((select battery_level from positions where drive_id = d.id order by date desc limit 1), -1)::int as "endBattery",
  coalesce((select ideal_battery_range_km from positions where drive_id = d.id and ideal_battery_range_km is not null order by date limit 1), 0)::float8 as "startRange",
  coalesce((select ideal_battery_range_km from positions where drive_id = d.id and ideal_battery_range_km is not null order by date desc limit 1), 0)::float8 as "endRange",
  coalesce((select round(avg(speed)) from positions where drive_id = d.id and speed > 0), 0)::float8 as "movingAvgSpeed",
  coalesce(sp.latitude, 0)::float8 as "startLat",
  coalesce(sp.longitude, 0)::float8 as "startLon",
  coalesce(ep.latitude, 0)::float8 as "endLat",
  coalesce(ep.longitude, 0)::float8 as "endLon",
  d.outside_temp_avg::float8 as "outsideTemp",
  d.inside_temp_avg::float8 as "insideTemp",
  d.power_max::int as "powerMax",
  d.power_min::int as "powerMin",
  d.ascent::int as "ascent",
  d.descent::int as "descent"
from drives d
join cars c on c.id = d.car_id
left join addresses sa on sa.id = d.start_address_id
left join addresses ea on ea.id = d.end_address_id
left join geofences gs on gs.id = d.start_geofence_id
left join geofences ge on ge.id = d.end_geofence_id
left join positions sp on sp.id = d.start_position_id
left join positions ep on ep.id = d.end_position_id
where d.id = $1 and d.car_id = $2 and d.end_date is not null`;

export interface TrackPoint {
  lat: number;
  lon: number;
}

export async function fetchTrip(driveId: number, carId: number): Promise<TripRow | null> {
  return queryOne<TripRow>(TRIP_SQL, [driveId, carId]);
}

/** 行程轨迹（用于在 HTML 通知里画路线图） */
export async function fetchDriveTrack(driveId: number): Promise<TrackPoint[]> {
  return query<TrackPoint>(
    `select latitude::float8 as lat, longitude::float8 as lon
     from positions
     where drive_id = $1 and latitude is not null and longitude is not null
     order by date`,
    [driveId],
  );
}
