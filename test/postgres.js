// 仅在临时表中运行。连接固定在同一会话，断开即清除。
import assert from 'node:assert/strict';
import { pool } from '../dist/db.js';
import { settings } from '../dist/delivery.js';
import { cars, chargeStats } from '../dist/repos/reports.js';
import { previewLatestTrip } from '../dist/jobs/trip.js';
import { previewLatestCharge } from '../dist/jobs/charge.js';
import { buildPeriod } from '../dist/jobs/periods.js';
import { buildWeeklyReport } from '../dist/jobs/weekly.js';
import { pendingDriveIds } from '../dist/repos/drives.js';
import { openChargeIds, endedChargeIds } from '../dist/repos/charges.js';

pool.options.max = 1;
try {
  await pool.query(`
  set search_path=pg_temp;
  create temp table cars(id int,name text);
  create temp table geofences(id int,name text);
  create temp table addresses(id int,display_name text,name text,city text,road text,neighbourhood text);
  create temp table drives(id int,car_id int,start_date timestamp,end_date timestamp,distance float,duration_min int,speed_max int,
    start_position_id int,end_position_id int,start_address_id int,end_address_id int,start_geofence_id int,end_geofence_id int,
    power_max int,power_min int,ascent int,descent int,inside_temp_avg float,outside_temp_avg float);
  create temp table positions(id int,car_id int,drive_id int,date timestamp,power int,battery_level int,ideal_battery_range_km float,
    rated_battery_range_km float,speed int,latitude float,longitude float,odometer float);
  create temp table charging_processes(id int,car_id int,start_date timestamp,end_date timestamp,charge_energy_added float,charge_energy_used float,
    start_battery_level int,end_battery_level int,start_ideal_range_km float,end_ideal_range_km float,duration_min int,cost float,
    address_id int,geofence_id int,position_id int);
  create temp table charges(id int,charging_process_id int,date timestamp,battery_level int,charger_power float,charge_energy_added float);
  insert into cars values(1,'Alpha'),(2,'Beta');
  insert into geofences values(1,'家'),(2,'公司');
  insert into drives values(4,1,'2026-12-31 15:58','2026-12-31 15:59',1,1,60,1,2,null,null,1,2),
    (3,2,'2026-12-31 12:00','2026-12-31 12:30',15,30,60,null,null,null,null,null,null);
  insert into positions values(1,1,4,'2026-12-31 15:58',12,80,400,390,60,30,110,0),(2,1,4,'2026-12-31 15:59',12,79,399,389,60,30.1,110,1);
  insert into charging_processes values(1,1,'2026-12-20','2026-12-20 01:00',9,10,30,50,100,200,60,8),(2,2,'2026-12-20',null,null,null,null,null,null,null,null,null);
  insert into charges values(1,1,'2026-12-20 01:00',50,10,9);`);

  const list = await cars(),
    now = new Date('2027-01-01T00:00:00Z');
  assert.deepEqual(await pendingDriveIds(0, '2027-01-01', 2), [3]);
  assert.deepEqual(await openChargeIds(0, 2), [2]);
  assert.deepEqual(await endedChargeIds(0, '2027-01-01', 1), [1]);
  assert.equal(await previewLatestTrip(2, 'markdown', 4), null);
  assert.equal(await previewLatestCharge(2), null);
  const trip = await previewLatestTrip(1);
  assert.match(trip.content, /20.0 kWh\/100 km/);
  assert.match(trip.content, /通勤 · 上班/);
  assert.match((await previewLatestCharge(1)).content, /90.0%/);
  assert.match((await buildWeeklyReport(list[0], new Date('2026-12-31T15:59:59Z'))).content, /20.0 kWh/);
  assert.match((await buildPeriod('monthly', [list[0]], now)).content, /1.0 km/);
  assert.match((await buildPeriod('yearly', [list[0]], now)).content, /年度到访足迹/);
  assert.match((await buildPeriod('family', list, now)).content, /合计 16.0 km/);
  settings.cars = { 1: { chargePrices: { 1: 0.55 } } };
  const fees = () => chargeStats(1, '2026-12-01', '2027-01-01');
  assert.equal((await fees()).estimates, 0);
  await pool.query('update pg_temp.charging_processes set cost=null where id=1');
  const summary = await fees();
  assert.equal(summary.estimated, 5.5);
  assert.equal(summary.costed, 0);
  assert.equal((await chargeStats(2, '2026-12-01', '2027-01-01')).estimates, 0);
  assert.match((await buildPeriod('monthly', [list[0]], now)).content, /暂估 ¥5.50/);
  assert.match((await previewLatestCharge(1)).content, /暂估 ¥5.50/);
  settings.cars[1].receipts = { 1: { paid: 6.25, kwh: 10.5, station: 'Fixture' } };
  await pool.query('update pg_temp.charging_processes set cost=8 where id=1');
  const bill = await fees();
  assert.deepEqual([bill.cost, bill.billed, bill.estimates, bill.costed], [6.25, 10.5, 0, 1]);
  const details = (await previewLatestCharge(1)).content;
  assert.match(details, /订单实付 ¥6.25/);
  assert.doesNotMatch(details, /暂估|¥8.00/);
  assert.match((await buildPeriod('monthly', [list[0]], now)).content, /订单计费 10.500/);
  console.log('PostgreSQL integration passed');
} finally {
  await pool.end();
}
