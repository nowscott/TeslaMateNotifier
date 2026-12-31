import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const dir = await mkdtemp(join(tmpdir(), 'notifier-'));
after(() => rm(dir, { recursive: true }));
process.env.DATA_DIR = dir;
process.env.PUSHPLUS_TOKEN_FILE = join(dir, 'token');
delete process.env.EXTERNAL_GEOCODING;
delete process.env.SETTINGS_FILE;
const { StateStore } = await import('../dist/state.js');
const { pool } = await import('../dist/db.js');
const { runWeeklyDue } = await import('../dist/jobs/weekly.js');
const { runTripJob } = await import('../dist/jobs/trip.js');
const { runChargeJob } = await import('../dist/jobs/charge.js');
const { zhPlace, landmarksAlong } = await import('../dist/geo.js');

test('拒绝可能误发的参数', () => {
  for (const args of [['once', '--dry'], ['--dry'], ['trip', '--dyr'], ['trip', '0'], ['charge', '3']]) {
    assert.equal(spawnSync(process.execPath, ['dist/index.js', ...args]).status, 2);
  }
});

test('默认只使用本地地址', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => Response.error());
  assert.equal(await zhPlace(1, 2, '公园, 城区'), '公园 · 城区');
  assert.deepEqual(
    await landmarksAlong(
      [
        { lat: 1, lon: 2 },
        { lat: 2, lon: 3 },
      ],
      '',
      '',
    ),
    [],
  );
  assert.equal(request.mock.callCount(), 0);
});

test('首次启动跳过已完成记录，重启保留进度', async (t) => {
  t.mock.method(pool, 'query', async (sql) => {
    assert.match(sql, /max\(id\).*where end_date is not null/);
    return { rows: [{ id: 5 }] };
  });
  const store = new StateStore();
  await runTripJob(store);
  await runChargeJob(store);
  const state = await new StateStore().load();
  assert.equal(state.trip.lastDriveId, 5);
  assert.equal(state.charge.lastChargeId, 5);
});

test('跨年周一补发按周日截止，发送失败可重试，成功后去重', async (t) => {
  await writeFile(process.env.PUSHPLUS_TOKEN_FILE, 'test');
  t.mock.method(pool, 'query', async (sql, args) => {
    if (sql.includes('from cars')) return { rows: [{ id: 7, name: 'Test' }] };
    if (sql.includes('from positions') && !sql.includes('selected')) {
      assert.match(sql, /car_id = \$1 and date < \$2/);
      assert.deepEqual(args, [7, '2027-01-03 12:00:00']);
    }
    return { rows: [] };
  });
  const request = t.mock.method(globalThis, 'fetch', async (_, opts) => {
    assert.match(JSON.parse(opts.body).title, /12\/28–01\/03/);
    return Response.json({ code: 200, msg: 'ok' });
  });
  request.mock.mockImplementationOnce(async () => Response.json({ code: 403, msg: 'error' }));
  const store = new StateStore(7, 'Test');
  const now = new Date('2027-01-04T08:00:00+08:00');
  await assert.rejects(runWeeklyDue(store, now), /403/);
  assert.equal(store.get().weekly.lastSlotKey, null);
  await assert.rejects(runWeeklyDue(store, now), /等待重试/);
  store.get().pending.weekly.next = 0;
  await runWeeklyDue(store, now);
  await store.load();
  await runWeeklyDue(store, now);
  assert.equal(request.mock.callCount(), 2);
  assert.equal(store.get().weekly.lastSlotKey, '2027-01-03');
});

test('损坏的状态文件不能被当成首次启动', async () => {
  await writeFile(join(dir, 'state.json'), '{');
  await assert.rejects(new StateStore().load(), SyntaxError);
  await writeFile(join(dir, 'state.json'), '{}');
  await assert.rejects(new StateStore().load(), /格式错误/);
});

test('完整周模式跨年统计至周一零点，切换前后使用同一个周日去重', async () => {
  const { lastWeeklySlot, reportPeriod, cstDateKey } = await import('../dist/time.js');
  const now = new Date('2027-01-04T08:15:00+08:00');
  const slot = lastWeeklySlot(now, '08:15', true);
  assert.deepEqual(slot, now);
  assert.equal(cstDateKey(lastWeeklySlot(new Date(+now - 1), '08:15', true)), '2026-12-28');
  const period = reportPeriod(slot, true);
  assert.equal(period.start.toISOString(), '2026-12-27T16:00:00.000Z');
  assert.equal(period.end.toISOString(), '2027-01-03T16:00:00.000Z');
  assert.equal(period.weekday, 6);
  assert.equal(cstDateKey(period.lastDay), cstDateKey(lastWeeklySlot(now, '20:00', false)));
});

test('无效配置在连接数据库前报错', () => {
  for (const [name, value] of Object.entries({
    WEEKLY_TIME: '24:01',
    WEEKLY_MODE: 'other',
    MIN_TRIP_KM: '-1',
    SETTLE_SECONDS: 'bad',
  })) {
    const result = spawnSync(process.execPath, ['dist/index.js', 'check'], {
      env: { ...process.env, [name]: value },
    });
    assert.equal(result.status, 1);
    assert.match(String(result.stderr), new RegExp(name));
  }
});

test('短途只推进进度，充电开始和完成各推送一次', async (t) => {
  await writeFile(process.env.PUSHPLUS_TOKEN_FILE, 'test');
  const store = new StateStore();
  store.get().trip.lastDriveId = 0;
  store.get().charge = { lastChargeId: 0, startNotifiedId: 0 };
  let ended = false;
  t.mock.method(pool, 'query', async (sql, [after]) => {
    if (sql.includes('from drives d')) return { rows: [{ id: 1, distance: 0.3 }] };
    if (sql.includes('from drives')) return { rows: after ? [] : [{ id: 1 }] };
    if (sql.includes('from charging_processes cp')) {
      return {
        rows: [
          {
            id: 1,
            ended,
            startBattery: 20,
            endBattery: 80,
            startRange: 100,
            endRange: 400,
            startLocal: '01/01 08:00',
            endLocal: '09:00',
            durationMin: 60,
            energyAdded: 30,
            energyUsed: 32,
            peakPower: 50,
            geofenceName: '测试',
            cost: '',
            carName: 'Test',
          },
        ],
      };
    }
    const match = sql.includes('end_date is not null') === ended;
    return { rows: match && after === 0 ? [{ id: 1 }] : [] };
  });
  const titles = [];
  t.mock.method(globalThis, 'fetch', async (_, opts) => {
    titles.push(JSON.parse(opts.body).title);
    return Response.json({ code: 200, msg: 'ok' });
  });
  await runTripJob(store);
  assert.equal(store.get().trip.lastDriveId, 1);
  assert.equal(titles.length, 0);
  for (ended of [false, false, true, true]) {
    await runChargeJob(store);
    await store.load();
  }
  assert.equal(titles.length, 2);
  assert.match(titles[0], /开始充电/);
  assert.match(titles[1], /充电完成/);
});
