'use strict';
const $ = (id) => document.getElementById(id);
const esc = (v) =>
  String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
const pages = ['用车概览', '消息预览', '推送记录', '推送渠道', '消息分配', '车辆提醒', '费用与报表', '系统状态', '全部里程', '全部充电', '汽车记账'];
const paths = [
  'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  'M2 12Q12 -2 22 12Q12 26 2 12 M15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0',
  'M3 4v6h6 M4 9a9 9 0 1 1 0 7 M12 7v5l4 2',
  'M3 10L21 3L14 21L11 13Z M11 13L21 3',
  'M5 4v12a4 4 0 0 0 4 4h11 M5 8h15 M17 5l3 3-3 3 M17 17l3 3-3 3',
  'M4 17h16l-2-4V9a6 6 0 0 0-12 0v4z M10 21h4',
  'M4 3h16v18H4z M8 8h8 M8 12h8 M8 16h4',
  'M2 12h5l3-8 4 16 3-8h5',
  'M4 19V5h16v14 M8 9h8 M8 13h8 M8 17h5',
  'M13 2L4 14h7l-1 8 9-12h-7z',
  'M4 4h16v16H4z M8 9h8 M8 13h8 M8 17h4',
];
const icon = (i) =>
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="' +
  paths[i] +
  '"/></svg>';
const drivers = {
  pushplus: 'PushPlus',
  bark: 'Bark',
  telegram: 'Telegram',
  wecom: '企业微信',
  dingtalk: '钉钉',
  feishu: '飞书',
  serverchan: 'Server 酱',
  webhook: 'Webhook',
};
const kinds = {
  default: '默认',
  trip: '行程结束',
  start: '充电开始',
  charge: '充电完成',
  weekly: '周报',
  monthly: '月报',
  yearly: '年报',
  family: '家庭月报',
  alert: '车辆提醒',
  test: '连通测试',
};
const ruleNames = {
  low: '低电量',
  drain: '停车掉电',
  interrupted: '充电中断',
  unlock: '长时间未锁车',
  windows: '车窗未关',
  home: '到家低电量未插枪',
  tires: '胎压异常',
  awake: '停车持续在线',
};
const $c = $('content');
let token = sessionStorage.getItem('session') || '',
  page = 0,
  d,
  s,
  id = 0,
  dirty = false,
  toastTimer,
  kind = 'trip',
  drive = 0,
  detailTrips = null,
  detailCharges = null,
  ledger = null,
  ledgerFilter = '全部',
  channel = '',
  style = '',
  scope = 'global',
  seq = 0;
if (location.hash.startsWith('#access=')) {
  token = location.hash.slice(8);
  history.replaceState(null, '', location.pathname);
}
function toast(str) {
  clearTimeout(toastTimer);
  $('toast').textContent = str;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => ($('toast').hidden = true), 3800);
}
async function api(path, data = {}) {
  const response = await fetch('/api/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (response.status === 401) {
    $('shell').hidden = true;
    $('login').hidden = false;
    sessionStorage.removeItem('session');
    $('error').textContent = result.error;
  }
  if (!response.ok) throw Error(result.error);
  return result;
}
function ask(q, detail) {
  $('question').textContent = q;
  $('detail').textContent = detail;
  const dlg = $('confirm');
  dlg.returnValue = '';
  dlg.showModal();
  $('yes').onclick = () => dlg.close('yes');
  $('cancel').onclick = () => dlg.close('');
  return new Promise((resolve) => (dlg.onclose = () => resolve(dlg.returnValue === 'yes')));
}
const badge = (label, cls = '') => '<span class="badge ' + cls + '">' + esc(label) + '</span>';
const num = (n, dec = 1) => (n == null ? '—' : Number(n).toFixed(dec));
const stamp = (ts) =>
  ts ? new Date(ts).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '暂无记录';
const kv = (k, v) => '<div class="kv"><span>' + esc(k) + '</span><strong>' + esc(v) + '</strong></div>';
const box = (title, body, cls = '') =>
  '<section class="box ' + cls + '"><h2>' + esc(title) + '</h2>' + body + '</section>';
const opts = (obj, selected) =>
  Object.entries(obj)
    .map(
      ([k, v]) =>
        '<option value="' +
        esc(k) +
        '" ' +
        (String(selected) === k ? 'selected' : '') +
        '>' +
        esc(v) +
        '</option>',
    )
    .join('');
const select = (label, name, obj, sel) =>
  '<label class="field"><span>' +
  esc(label) +
  '</span><select id="' +
  esc(name) +
  '">' +
  opts(obj, sel) +
  '</select></label>';
const field = (label, name, value, placeholder = '', type = 'text', wide = false) =>
  '<label class="field ' +
  (wide ? 'wide' : '') +
  '"><span>' +
  esc(label) +
  '</span><input autocomplete="off" data-field="' +
  esc(name) +
  '" type="' +
  type +
  '" ' +
  (type === 'number' ? 'step="any" min="0"' : '') +
  ' value="' +
  esc(value) +
  '" placeholder="' +
  esc(placeholder) +
  '"></label>';
const check = (label, name, yes) =>
  '<label class="check"><input type="checkbox" data-field="' +
  esc(name) +
  '" ' +
  (yes ? 'checked' : '') +
  '>' +
  esc(label) +
  '</label>';
const link = (label, cmd, val = '') =>
  '<button class="link" data-cmd="' + cmd + '" data-val="' + esc(val) + '">' + esc(label) + '</button>';
const empty = (t) => '<div class="empty">' + esc(t) + '</div>';
const online = () => Date.now() - d.heartbeat < 240000;
function mark(flag = true) {
  dirty = flag;
  $('dirty').textContent = flag ? '有未保存的修改' : '';
  if ($('save')) $('save').hidden = !flag;
}
function events(items) {
  const ok = items.filter((e) => e.status === 'accepted').length;
  const fail = items.length - ok;
  const summary =
    '<div class="ev-stats">' +
    '<div class="ev-stat"><span>推送记录</span><b>' + items.length + '</b><small>最近 100 条</small></div>' +
    '<div class="ev-stat good"><span>接口已接收</span><b>' + ok + '</b><small>发送成功</small></div>' +
    '<div class="ev-stat' + (fail ? ' bad' : '') + '"><span>发送失败</span><b>' + fail + '</b><small>' + (fail ? '请检查渠道配置或网络' : '暂无失败记录') + '</small></div>' +
    '</div>';
  const list = items.length
    ? '<section class="box ev-box"><div class="lg-box-head"><h2>最近推送记录</h2><span>按时间倒序</span></div><div class="ev-list">' +
      items
        .map(
          (e) =>
            '<div class="ev-row"><span class="ev-dot ' + (e.status === 'accepted' ? 'ok' : 'fail') + '">' + icon(3) + '</span><div class="ev-main"><div class="ev-title">' +
            esc(e.title) + '<span class="badge ' + (e.status === 'accepted' ? 'good' : 'failed') + '">' + (e.status === 'accepted' ? '已接收' : '失败') + '</span></div><small>' +
            esc(stamp(e.ts)) + ' · ' + esc(e.channel) + ' · ' + esc(kinds[e.kind] || e.kind) + '</small>' +
            (e.error ? '<small class="bad">' + esc(e.error) + '</small>' : '') +
            '</div></div>',
        )
        .join('') +
      '</div></section>'
    : '<section class="box"><div class="ev-empty"><div class="ev-empty-icon">' + icon(2) + '</div><h2>还没有推送记录</h2><p>车辆行程、充电完成或报表触发推送后，会在这里按时间倒序展示发送结果。</p></div></section>';
  return '<div class="ev-page">' + summary + list + '</div>';
}
function dashboard() {
  const m = d.trips,
    c = d.charging,
    p = d.pos,
    peak = Math.max(1, ...d.daily.map((x) => x.km));
  const dailyTotal = d.daily.reduce((n, v) => n + v.km, 0);
  const activeDays = d.daily.filter((x) => x.km >= 1).length;
  const peakDay = d.daily.reduce((a, b) => (b.km > a.km ? b : a), d.daily[0]);
  const state =
    { offline: '离线', online: '在线', asleep: '休眠', charging: '充电中', driving: '行驶中' }[
      d.mqtt.fields.state || d.state
    ] || '暂无数据';
  const stateCls = ['online', 'charging', 'driving'].includes(d.mqtt.fields.state || d.state) ? 'good' : '';
  const cards = [
    ['本月行驶', num(m.km), 'km', m.n + ' 次行程 · 平均 ' + num(m.n ? m.km / m.n : 0) + ' km'],
    ['本月驾驶', num(m.minutes / 60), '小时', m.minutes + ' 分钟 · 最高 ' + num(m.vmax || 0, 0) + ' km/h'],
    [
      '本月充入电池',
      num(c.kwh, 2),
      'kWh',
      c.receipts ? c.receipts + ' 笔订单计费 ' + num(c.billed, 3) + ' kWh' : c.n + ' 次充电',
    ],
    [
      c.estimates ? '充电费用（含暂估）' : '已记充电费用',
      c.costed || c.estimates ? num(c.cost + c.estimated, 2) : '—',
      '元',
      c.costed + ' 次已记 · ' + c.estimates + ' 次暂估 · ' + Math.max(0, c.n - c.costed - c.estimates) + ' 次未记',
    ],
  ];
  const chart = d.daily
    .map(
      ({ d: day, km }) =>
        '<div class="col" title="' + day + ' · ' + num(km) + ' km">' +
        (km ? '<b>' + num(km, 0) + '</b>' : '') +
        '<i style="height:' + (km / peak) * 100 + '%"></i><small>' + day.slice(-2) + '</small></div>',
    )
    .join('');
  return (
    '<div class="ov-page">' +
    '<div class="ov-top">' +
    '<section class="ov-car"><div class="ov-car-head"><div><span class="lg-eyebrow">当前车辆</span><h2>' + esc(d.car.name) + '</h2></div>' + badge(state, stateCls) + '</div>' +
    '<div class="ov-battery"><div class="ov-battery-num">' + num(p?.battery, 0) + '<small>% 电量</small></div><span>最近采样 · ' + esc(p?.updatedAt || '暂无记录') + '</span></div>' +
    '<div class="battery"><div style="width:' + Math.min(100, Math.max(0, p?.battery || 0)) + '%"></div></div>' +
    '<div class="ov-car-foot"><div><span>表显续航</span><b>' + num(p?.rangeKm, 0) + ' km</b></div><div><span>总里程</span><b>' + num(p?.odometer, 0) + ' km</b></div><div><span>消息通道</span><b>' + (d.mqtt.connected ? 'MQTT 已连接' : 'MQTT 未连接') + '</b></div></div>' +
    '</section>' +
    '<div class="ov-metrics">' +
    cards
      .map(
        ([title, v, u, sub]) =>
          '<div class="ov-metric"><span>' + title + '</span><div class="ov-metric-num">' + v + '<small>' + u + '</small></div><small>' + esc(sub) + '</small></div>',
      )
      .join('') +
    '</div></div>' +
    '<div class="ov-mid">' +
    '<section class="box chartbox ov-chartbox"><div class="between"><div><h2>近 14 天里程</h2><p>' + d.daily[0].d.slice(5) + ' 至 ' + d.daily.at(-1).d.slice(5) + '</p></div><div class="ov-chart-sum"><b>' + num(dailyTotal) + ' km</b><small>' + activeDays + ' 天有出行 · 单日最高 ' + num(peakDay?.km || 0) + ' km</small></div></div><div class="chart">' + chart + '</div></section>' +
    '<section class="box ov-service"><div class="lg-box-head"><h2>通知服务</h2>' + badge(online() ? '运行正常' : '轮询异常', online() ? 'good' : 'warn') + '</div>' +
    '<div class="ov-service-grid">' +
    kv('MQTT 连接', d.mqtt.connected ? '已连接' : '未连接') +
    kv('已配置渠道', Object.keys(s.channels).length + ' 个') +
    kv('最近轮询', stamp(d.heartbeat).split(' ').at(-1)) +
    kv('车型', (s.cars?.[id]?.vehicle || '未填写').split('·')[0].trim()) +
    '</div><div class="ov-links">' + link('查看推送记录', 'page', 2) + link('查看推送渠道', 'page', 3) + '</div></section>' +
    '</div>' +
    box(
      '最近行程',
      '<div class="ov-trips">' +
        (d.recent
          .slice(0, 5)
          .map(
            (x) =>
              '<div class="ov-trip"><span class="circle">' + icon(3) + '</span><div class="grow"><strong>' + esc(x.from || '未知地点') + ' → ' + esc(x.to || '未知地点') + '</strong><small>' + esc(x.stamp) + ' · ' + x.minutes + ' 分钟</small></div><b>' + num(x.km) + ' km</b>' + link('预览', 'drive', x.id) + '</div>',
          )
          .join('') || empty('暂无行程')) +
      '</div>',
    ) +
    '</div>'
  );
}
function detailTripsView() {
  if (!detailTrips) return box('全部里程', empty('正在加载…'));
  const rows = detailTrips.rows || [];
  if (!rows.length) return box('全部里程', empty('暂无行程记录'));
  const totalKm = rows.reduce((n, x) => n + x.km, 0);
  const totalMin = rows.reduce((n, x) => n + x.minutes, 0);
  const byDay = {};
  for (const x of rows) (byDay[x.stamp.slice(0, 10)] ||= []).push(x);
  const places = detailTrips.places || [];
  const maxPlace = places[0]?.n || 1;
  return (
    '<div class="tr-page">' +
    '<div class="tr-stats">' +
    '<div class="kd-stat"><span>全部行程</span><b>' + rows.length + '<small> 次</small></b><small>最近 ' + esc(rows[0].stamp.slice(0, 10)) + '</small></div>' +
    '<div class="kd-stat"><span>累计里程</span><b>' + num(totalKm) + '<small> km</small></b><small>平均单次 ' + num(rows.length ? totalKm / rows.length : 0) + ' km</small></div>' +
    '<div class="kd-stat"><span>累计驾驶</span><b>' + num(totalMin / 60) + '<small> 小时</small></b><small>' + totalMin + ' 分钟</small></div>' +
    '<div class="kd-stat"><span>常用地点</span><b>' + places.length + '<small> 个</small></b><small>按起终点出现次数统计</small></div>' +
    '</div>' +
    (places.length
      ? '<section class="box"><div class="lg-box-head"><h2>常用地点</h2><span>历史行程起点与终点出现次数</span></div><div class="tr-places">' +
        places
          .slice(0, 8)
          .map(
            (p, i) =>
              '<div class="tr-place"><span class="lg-rank' + (i === 0 ? ' first' : '') + '">' + (i + 1) + '</span><div class="tr-place-main"><strong>' + esc(p.name) + '</strong><div class="tr-place-bar"><i style="width:' + ((p.n / maxPlace) * 100).toFixed(1) + '%"></i></div></div><b>' + p.n + ' 次</b></div>',
          )
          .join('') +
        '</div></section>'
      : '') +
    '<section class="box"><div class="lg-box-head"><h2>行程明细</h2><span>' + rows.length + ' 条 · 按日期分组</span></div>' +
    Object.entries(byDay)
      .map(([day, list]) => {
        const dSum = list.reduce((n, x) => n + x.km, 0);
        return (
          '<div class="tr-day"><div class="lg-month-head"><h3>' + esc(day) + '</h3><span>' + list.length + ' 次 · ' + num(dSum) + ' km</span></div>' +
          list
            .map(
              (x) =>
                '<div class="tr-row"><div class="tr-time"><b>' + esc(x.stamp.slice(11, 16)) + '</b><span>' + esc(x.endTime || '') + '</span></div><div class="tr-route"><strong>' + esc(x.from) + ' → ' + esc(x.to) + '</strong><small>驾驶 ' + x.minutes + ' 分钟</small></div><div class="tr-km"><b>' + num(x.km) + ' km</b></div>' + link('预览', 'drive', x.id) + '</div>',
            )
            .join('') +
          '</div>'
        );
      })
      .join('') +
    '</section></div>'
  );
}
function detailChargesView() {
  if (!detailCharges) return box('全部充电', empty('正在加载…'));
  const rows = detailCharges.rows || [];
  if (!rows.length) return box('全部充电', empty('暂无充电记录'));
  const paidSum = rows.reduce((n, x) => n + (x.paid !== undefined ? x.paid : x.cost || 0), 0);
  const addedSum = rows.reduce((n, x) => n + (x.added || 0), 0);
  const billedSum = rows.reduce((n, x) => n + (x.billedKwh !== undefined ? x.billedKwh : 0), 0);
  const minutesSum = rows.reduce((n, x) => n + (x.minutes || 0), 0);
  const unit = billedSum ? paidSum / billedSum : 0;
  const reasonNames = { manual: '用户主动结束', complete: '正常完成', fault: '设备或供电异常', unknown: '原因未确认' };
  return (
    '<div class="cg-page">' +
    '<div class="tr-stats">' +
    '<div class="kd-stat"><span>充电次数</span><b>' + rows.length + '<small> 次</small></b><small>累计 ' + minutesSum + ' 分钟</small></div>' +
    '<div class="kd-stat"><span>充入电池</span><b>' + num(addedSum, 2) + '<small> kWh</small></b><small>车端输入合计 ' + num(rows.reduce((n, x) => n + (x.input || 0), 0), 2) + ' kWh</small></div>' +
    '<div class="kd-stat"><span>充电费用</span><b>¥' + num(paidSum, 2) + '</b><small>已记 ' + rows.filter((x) => x.paid !== undefined || x.cost != null).length + ' 次</small></div>' +
    '<div class="kd-stat"><span>平均电价</span><b>' + (unit ? '¥' + num(unit, 2) + '<small>/kWh</small>' : '—') + '</b><small>按订单计费电量折算</small></div>' +
    '</div>' +
    '<section class="box"><div class="lg-box-head"><h2>充电记录</h2><span>' + rows.length + ' 条 · 按时间倒序</span></div>' +
    rows
      .map((x) => {
        const money = x.paid !== undefined ? x.paid : x.cost;
        const unitPrice = x.paid !== undefined && x.billedKwh ? x.paid / x.billedKwh : null;
        return (
          '<div class="cg-card"><div class="cg-head"><div><strong>' + esc(x.station) + '</strong><small>' + esc(x.stamp) + (x.endTime ? ' – ' + esc(x.endTime) : '') + ' · ' + x.minutes + ' 分钟</small></div><div class="cg-price">' + (money != null ? '<b>¥' + num(money, 2) + '</b>' + (unitPrice ? '<small>¥' + num(unitPrice, 3) + '/kWh</small>' : '') : '<small>未记费用</small>') + '</div></div>' +
          '<div class="cg-grid">' +
          '<div><span>车端输入</span><b>' + num(x.input, 2) + ' kWh</b></div>' +
          '<div><span>电池增加</span><b>' + num(x.added, 2) + ' kWh</b></div>' +
          '<div><span>订单计费电量</span><b>' + (x.billedKwh !== undefined ? num(x.billedKwh, 3) + ' kWh' : '未录入') + '</b></div>' +
          '</div></div>'
        );
      })
      .join('') +
    '</section></div>'
  );
}
function ledgerView() {
  if (!ledger) return box('汽车记账', empty('正在加载…'));
  const rows = ledger.rows || [];
  if (!rows.length) return box('汽车记账', empty('还没有记账记录'));
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
  const month = today.slice(0, 7);
  const year = today.slice(0, 4);
  const sum = (list) => list.reduce((n, x) => n + x.amount, 0);
  const money = (v, dec = 2) =>
    '¥' + Number(v).toLocaleString('zh-CN', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  const plain = (v, dec = 2) =>
    Number(v).toLocaleString('zh-CN', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  const total = sum(rows);
  const monthRows = rows.filter((x) => x.date.startsWith(month));
  const monthTotal = sum(monthRows);
  const yearTotal = sum(rows.filter((x) => x.date.startsWith(year)));
  const dates = rows.map((x) => x.date).sort();
  const range = dates[0] === dates[dates.length - 1] ? dates[0] : dates[0] + ' 至 ' + dates[dates.length - 1];
  const cats = {};
  for (const x of rows) cats[x.category] = (cats[x.category] || 0) + x.amount;
  const catList = Object.entries(cats).sort((a, b) => b[1] - a[1]);
  const catMax = catList[0]?.[1] || 1;
  const catColors = {
    购车: '#0f766e',
    税费: '#0e7490',
    保险: '#2563eb',
    延保: '#7c3aed',
    充电: '#16a34a',
    保养: '#0891b2',
    维修: '#dc2626',
    停车: '#d97706',
    过路费: '#64748b',
    配件: '#db2777',
    洗车美容: '#06b6d4',
    上牌年检: '#8b5cf6',
    其他: '#94a3b8',
  };
  const colorOf = (c) => catColors[c] || '#64748b';
  const upfrontCats = ['购车', '税费', '保险', '延保'];
  const upfront = sum(rows.filter((x) => upfrontCats.includes(x.category)));
  const daily = total - upfront;
  const upfrontPct = total ? (upfront / total) * 100 : 0;
  const dailyPct = total ? (daily / total) * 100 : 0;
  const topRows = rows
    .slice()
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 5);
  const maxTop = topRows[0]?.amount || 1;
  const filters = ['全部', ...catList.map(([k]) => k)];
  if (!filters.includes(ledgerFilter)) ledgerFilter = '全部';
  const filtered = ledgerFilter === '全部' ? rows : rows.filter((x) => x.category === ledgerFilter);
  const byMonth = {};
  for (const x of filtered.slice().sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))) {
    const ym = x.date.slice(0, 7);
    (byMonth[ym] ||= []).push(x);
  }
  const monthLabel = (ym) => ym.slice(0, 4) + '年' + Number(ym.slice(5, 7)) + '月';
  const loanCards = (ledger.recurring || [])
    .map((r) => {
      const paid = Math.min(r.paidPeriods || 0, r.periods);
      const done = !r.nextDate;
      const remaining =
        (r.periods - paid) * r.amount + (!done && r.finalAmount ? r.finalAmount : 0);
      const pct = Math.round((paid / r.periods) * 100);
      const day = Number(r.startDate.slice(8));
      return (
        '<section class="box lg-loan">' +
        '<div class="lg-loan-head"><div><span class="lg-label">定期还款</span><h2>' +
        esc(r.title) +
        ' · ' +
        r.periods +
        '期</h2><p>每月 ' +
        day +
        ' 日还款 · ' +
        r.startDate +
        ' 起' +
        (r.note ? ' · ' + esc(r.note) : '') +
        '</p></div><div class="lg-next"><span>' +
        (done ? '还款状态' : '下次还款') +
        '</span><b>' +
        (done ? '已全部结清' : esc(r.nextDate)) +
        '</b></div></div>' +
        '<div class="lg-loan-grid">' +
        '<div><span>每期还款</span><b>' +
        money(r.amount) +
        '</b></div>' +
        '<div><span>尾款（第' +
        r.periods +
        '期）</span><b>' +
        (r.finalAmount ? money(r.finalAmount) : '—') +
        '</b></div>' +
        '<div><span>待还合计</span><b class="accent">' +
        money(remaining) +
        '</b></div></div>' +
        '<div class="lg-progress"><div class="lg-progress-top"><span>还款进度</span><b>' +
        paid +
        ' / ' +
        r.periods +
        ' 期</b></div><div class="lg-progress-track"><i style="width:' +
        pct +
        '%"></i></div></div></section>'
      );
    })
    .join('');
  return (
    '<div class="ledger">' +
    '<section class="lg-hero">' +
    '<div class="lg-hero-main"><span class="lg-eyebrow">累计总支出</span><div class="lg-total"><small>¥</small>' +
    plain(total) +
    '</div><div class="lg-hero-meta">' +
    rows.length +
    ' 笔账单 · ' +
    esc(range) +
    '</div></div>' +
    '<div class="lg-hero-side">' +
    '<div class="lg-hero-stat"><span>本月支出</span><b>' +
    money(monthTotal) +
    '</b><small>' +
    month +
    ' · ' +
    monthRows.length +
    ' 笔</small></div>' +
    '<div class="lg-hero-stat"><span>今年支出</span><b>' +
    money(yearTotal) +
    '</b><small>' +
    year +
    ' 年</small></div>' +
    '</div>' +
    '<div class="lg-structure">' +
    '<div class="lg-structure-head"><span>购车落地 <b>' +
    money(upfront) +
    '</b> · ' +
    upfrontPct.toFixed(1) +
    '%</span><span>日常用车 <b>' +
    money(daily) +
    '</b> · ' +
    dailyPct.toFixed(1) +
    '%</span></div>' +
    '<div class="lg-structure-bar"><i style="width:' +
    upfrontPct +
    '%"></i></div></div>' +
    '</section>' +
    loanCards +
    '<div class="lg-analysis">' +
    '<section class="box"><div class="lg-box-head"><h2>支出分类</h2><span>共 ' +
    catList.length +
    ' 类</span></div><div class="lg-cats">' +
    catList
      .map(([k, v]) => {
        const pct = total ? (v / total) * 100 : 0;
        return (
          '<div class="lg-cat"><div class="lg-cat-top"><span><i style="background:' +
          colorOf(k) +
          '"></i>' +
          esc(k) +
          '</span><b>' +
          money(v) +
          '<small>' +
          pct.toFixed(1) +
          '%</small></b></div><div class="lg-cat-track"><i style="width:' +
          ((v / catMax) * 100).toFixed(1) +
          '%;background:' +
          colorOf(k) +
          '"></i></div></div>'
        );
      })
      .join('') +
    '</div></section>' +
    '<section class="box"><div class="lg-box-head"><h2>大额支出 TOP 5</h2><span>单笔金额</span></div><div class="lg-top">' +
    topRows
      .map(
        (x, i) =>
          '<div class="lg-top-row"><span class="lg-rank' +
          (i === 0 ? ' first' : '') +
          '">' +
          (i + 1) +
          '</span><div class="lg-top-main"><strong>' +
          esc(x.title) +
          '</strong><small>' +
          esc(x.date) +
          ' · ' +
          esc(x.category) +
          '</small></div><div class="lg-top-amount"><b>' +
          money(x.amount) +
          '</b><i style="width:' +
          ((x.amount / maxTop) * 100).toFixed(1) +
          '%"></i></div></div>',
      )
      .join('') +
    '</div></section>' +
    '</div>' +
    '<section class="box lg-bills">' +
    '<div class="lg-box-head"><h2>全部账单</h2><span>' +
    filtered.length +
    ' 笔 · 合计 ' +
    money(sum(filtered)) +
    '</span></div>' +
    '<div class="lg-filters">' +
    filters
      .map(
        (f) =>
          '<button class="lg-filter' +
          (ledgerFilter === f ? ' active' : '') +
          '" data-cmd="ledgerFilter" data-val="' +
          esc(f) +
          '">' +
          esc(f) +
          '<small>' +
          (f === '全部' ? rows.length : rows.filter((x) => x.category === f).length) +
          '</small></button>',
      )
      .join('') +
    '</div>' +
    (Object.entries(byMonth)
      .map(([ym, list]) => {
        const mSum = sum(list);
        return (
          '<div class="lg-month"><div class="lg-month-head"><h3>' +
          monthLabel(ym) +
          '</h3><span>' +
          list.length +
          ' 笔 · ' +
          money(mSum) +
          '</span></div>' +
          list
            .map(
              (x) =>
                '<div class="lg-bill"><div class="lg-date"><b>' +
                esc(x.date.slice(5)) +
                '</b><span>' +
                esc(x.date.slice(0, 4)) +
                '</span></div><div class="lg-bill-main"><div class="lg-bill-title">' +
                esc(x.title) +
                '<span class="lg-tag" style="--tag-color:' +
                colorOf(x.category) +
                '">' +
                esc(x.category) +
                '</span></div>' +
                (x.note
                  ? '<div class="lg-bill-note" title="' + esc(x.note) + '">' + esc(x.note) + '</div>'
                  : '') +
                (x.odometer != null
                  ? '<div class="lg-bill-note">里程 ' + num(x.odometer, 0) + ' km</div>'
                  : '') +
                '</div><b class="lg-bill-amount">' +
                money(x.amount) +
                '</b></div>',
            )
            .join('') +
          '</div>'
        );
      })
      .join('') || empty('该分类下暂无账单')) +
    '</section></div>'
  );
}
function preview() {
  const list = Object.fromEntries(Object.entries(s.channels).map(([k, c]) => [k, k + ' · ' + drivers[c.type]]));
  for (const key of d.drivers) list['demo:' + key] = '模拟 · ' + drivers[key];
  if (!list[channel]) channel = Object.keys(list)[0];
  return (
    '<div class="pv-page">' +
    '<section class="box pv-settings"><span class="lg-eyebrow pv-eyebrow">预览设置</span><h2>选择要查看的通知</h2><p class="pv-hint">挑选消息类型、接收渠道和样式，右侧会按该渠道的真实渲染规则生成效果。</p>' +
    '<div class="pv-fields">' +
    select('消息类型', 'kind', Object.fromEntries(d.kinds.map((k) => [k, kinds[k]])), kind) +
    select('接收渠道', 'channel', list, channel) +
    select('消息样式', 'style', {
      '': '渠道默认设置',
      compact: '精简摘要',
      text: '纯文本',
      ...(channel === 'demo:pushplus' || s.channels[channel]?.type === 'pushplus' ? { markdown: 'Markdown' } : {}),
    }, style) +
    (kind === 'trip'
      ? select('选择行程', 'drive', Object.fromEntries(d.recent.map((r) => [r.id, r.stamp + ' · ' + num(r.km) + ' km']).reverse()), drive || d.recent[0]?.id)
      : '') +
    '</div><button class="primary pv-btn" data-cmd="preview">生成预览</button>' +
    '<div class="tip pv-tip">预览不会发送通知。图文为浏览器模拟，微信等客户端可能过滤部分样式。' +
    (d.external ? '面板只读取已有地名缓存，实际推送可能补充地标。' : '') +
    '</div></section>' +
    '<div class="pv-stage"><div class="pv-stage-head"><span>客户端呈现效果</span><small>实时模拟</small></div><div class="screen"><div class="phone" id="phone">' +
    empty('正在生成…') +
    '</div></div><div id="budget"></div></div></div>'
  );
}
async function showPreview() {
  const current = ++seq;
  const phone = $('phone');
  if (!phone) return;
  phone.innerHTML = empty('正在生成…');
  $('budget').innerHTML = '';
  try {
    const r = await api('preview', {
      id,
      kind,
      channel,
      drive,
      style,
      demo: channel.startsWith('demo:') ? channel.slice(5) : null,
    });
    if (current !== seq || !phone.isConnected) return;
    $('budget').innerHTML = box(
      '渠道适配',
      kv('格式', r.format) +
        kv('正文用量', r.size + (r.limit ? ' / ' + r.limit : '') + ' ' + r.unit) +
        (r.notes.length ? '<div class="tip alert">' + esc(r.notes.join(' · ')) + '</div>' : '') +
        '<details><summary>查看请求正文（不含凭据）</summary><pre>' +
        esc(JSON.stringify(r.body, null, 2)) +
        '</pre></details>',
    );
    phone.innerHTML =
      '<div class="between"><small>' +
      esc(drivers[s.channels[channel]?.type || channel.slice(5)]) +
      '</small>' +
      badge(r.format, 'good') +
      '</div><h3>' +
      esc(r.title) +
      '</h3>';
    if (r.format === 'html') {
      const iframe = document.createElement('iframe');
      iframe.setAttribute('sandbox', '');
      iframe.title = 'HTML 消息预览';
      iframe.srcdoc =
        '<meta charset="utf-8"><style>body{margin:0;font:14px -apple-system,sans-serif;color:#172b36;overflow-wrap:anywhere}a{pointer-events:none}</style>' +
        r.content;
      phone.append(iframe);
    } else phone.innerHTML += '<pre>' + esc(r.content) + '</pre>';
  } catch (e) {
    phone.innerHTML = empty(e.message);
  }
}
function channels() {
  const styleNames = { auto: '渠道默认', compact: '简洁', markdown: 'Markdown', text: '纯文本' };
  const names = Object.keys(s.channels);
  const defaultName = (s.routes.default || []).map((n) => n).join('、') || '未设置';
  const cards = Object.entries(s.channels)
    .map(([name, c]) => {
      const rows = [
        ['消息样式', styleNames[c.style || 'auto'] || c.style || '渠道默认'],
        ...(c.prefix ? [['标题前缀', c.prefix]] : []),
        ...(c.footer ? [['附加文字', c.footer]] : []),
        ...(c.type === 'pushplus'
          ? [['隐藏路线图', c.hideMap ? '是' : '否'], ['卡片强调色', c.accent || '#2563eb']]
          : []),
        ...(c.type === 'bark' && c.sound ? [['提示音', c.sound]] : []),
        [c.type === 'pushplus' ? '访问令牌' : '接口地址', c.token || c.url ? '已配置（已脱敏）' : '使用默认配置'],
      ];
      return (
        '<section class="box ch-card"><div class="ch-head"><div class="ch-icon">' + icon(3) + '</div><div class="grow"><h2>' + esc(drivers[c.type] || c.type) + ' · ' + esc(name) + '</h2><small>接收渠道</small></div>' + badge('已配置', 'good') + '</div>' +
        '<div class="ch-rows">' + rows.map(([k, v]) => kv(k, v)).join('') + '</div></section>'
      );
    })
    .join('');
  return (
    '<div class="ch-page"><div class="ch-summary">' +
    '<div class="kd-stat"><span>已配置渠道</span><b>' + names.length + '<small> 个</small></b><small>' + esc(names.join('、')) + '</small></div>' +
    '<div class="kd-stat"><span>默认接收渠道</span><b class="kd-text">' + esc(defaultName) + '</b><small>未单独分配的消息走默认渠道</small></div>' +
    '<div class="kd-stat"><span>消息类别</span><b>' + d.kinds.length + '<small> 类</small></b><small>行程、充电、报表、提醒与测试</small></div>' +
    '</div><div class="ch-grid">' + (cards || empty('尚未配置推送渠道')) + '</div>' +
    '<div class="tip">本页只展示当前推送渠道配置和脱敏状态，新增或修改渠道由维护者在配置文件中完成。</div></div>'
  );
}
function routes() {
  const global = scope === 'global';
  const local = s.cars?.[id]?.routes ?? {};
  const map = global ? s.routes : local;
  const names = Object.keys(s.channels);
  const label = (n) => (n === s.channels[n]?.type ? drivers[n] : n);
  const list = ['default', ...d.kinds]
    .filter((k) => global || k !== 'family')
    .map((k) => {
      const family = k === 'family';
      const fixed = global && (k === 'default' || family);
      const active = fixed || map[k] !== undefined;
      const selected = family
        ? (s.routes.family ?? [])
        : (map[k] ?? map.default ?? s.routes[k] ?? s.routes.default);
      const vehicleOverride = !global || family ? undefined : (local[k] ?? local.default);
      const effective = vehicleOverride ?? selected;
      const via = effective.map(label).join('、');
      const source = family
        ? '只在全局选择，不沿用默认渠道'
        : global && k === 'default'
          ? '未单独设置的类型沿用此行'
          : active
            ? '只使用本行选中的渠道'
            : global
              ? '沿用全局默认'
              : local.default
                ? '沿用本车默认'
                : k !== 'default' && s.routes[k]
                  ? '沿用全局的' + kinds[k] + '设置'
                  : '沿用全局默认';
      let result = via ? badge(via, 'good') : badge('不发送', 'warn');
      if (k === 'default') result = badge(via || '无默认渠道');
      if (['monthly', 'yearly', 'family'].includes(k) && !s.reports?.includes(k))
        result = badge('未开启') + link('费用与报表', 'page', 6);
      if (k === 'alert' && !(s.cars?.[id]?.alerts ?? s.alerts)?.length)
        result = badge('未开启') + link('车辆提醒', 'page', 5);
      const choices = names.map((n) => badge(label(n), selected.includes(n) ? 'good' : 'off')).join(' ');
      const reportsOff = ['monthly', 'yearly', 'family'].includes(k) && !s.reports?.includes(k);
      const alertsOff = k === 'alert' && !(s.cars?.[id]?.alerts ?? s.alerts)?.length;
      return {
        k,
        title: k === 'default' ? (global ? '全局默认' : '本车默认') : kinds[k],
        source,
        choices,
        result,
        off: !selected.length || reportsOff || alertsOff,
        override: vehicleOverride ? '本车设置优先' : '',
      };
    });
  const defaultChannels = (s.routes.default ?? []).map(label).join('、') || '未设置';
  const rows = list
    .map(
      (x) =>
        '<div class="rt-row' + (x.off ? ' off' : '') + '"><div class="rt-type"><strong>' + x.title + '</strong><small>' + x.source + '</small></div><div class="rt-choices"><div class="chips">' + x.choices + '</div></div><div class="rt-result">' + x.result + (x.override ? '<small>' + x.override + '</small>' : '') + '</div></div>',
    )
    .join('');
  return '<div class="rt-page"><section class="box routing"><div class="between"><div><span class="lg-eyebrow pv-eyebrow">路由配置</span><h2>哪些消息发到哪里？</h2></div><select id="scope" aria-label="接收范围">' + opts({ global: '全局配置', car: '仅 ' + d.car.name }, scope) + '</select></div>' +
    '<div class="rt-sum"><span>共 <b>' + list.length + '</b> 类消息</span><span>默认渠道 <b>' + esc(defaultChannels) + '</b></span><span>亮起标签为实际使用渠道</span></div>' +
    '<div class="rt-row rt-head"><span>消息类型</span><span>接收渠道</span><span>' + esc(d.car.name) + ' · 发送结果</span></div>' + rows +
    '<details><summary>全局配置和本车设置同时存在时，按哪个发送？</summary><p>按“本车该类型 → 本车默认 → 全局该类型 → 全局默认”的顺序，使用第一项已设置的规则。明确留空也算已设置。家庭月报汇总所有车辆，只使用全局的家庭月报渠道。</p></details>' +
    '<div class="tip">本页只展示当前路由结果，修改分配由维护者在配置文件中完成。</div></section></div>';
}
function rules() {
  const p = { ...s, ...s.cars?.[id] },
    live = d.mqtt;
  const enabledCount = Object.entries(ruleNames).filter(([k]) => p.alerts?.includes(k)).length;
  const alertCards = Object.entries(ruleNames)
    .map(([k, n]) => {
      const on = p.alerts?.includes(k);
      return '<div class="al-card' + (on ? ' on' : ' off') + '"><div><strong>' + esc(n) + '</strong><small>' + (on ? '开启' : '关闭') + '</small></div>' + badge(on ? '已开启' : '未开启', on ? 'good' : '') + '</div>';
    })
    .join('');
  const thresholds = [
    ['低电量阈值', p.low != null ? p.low + '%' : '20%'],
    ['停车掉电阈值', (p.drain != null ? p.drain : 5) + ' 个百分点'],
    ['停车后等待', (p.delay != null ? p.delay : 10) + ' 分钟'],
    ['持续在线判定', (p.awake != null ? p.awake : 120) + ' 分钟'],
    ['自定义胎压下限', p.tire != null ? p.tire + ' bar' : '使用车辆自带警告'],
    ['家庭电子围栏', p.home || '家'],
  ];
  return '<div class="al-page"><div class="tip ' + (live.connected ? '' : 'alert') + '"><b>' + (live.connected ? 'MQTT 已连接' : 'MQTT 未连接') + '</b> · ' + (live.connected ? '实时车窗、车锁和充电中断判断可用。' : '实时车窗、车锁和充电中断判断暂不可用。') + ' 数据超过 15 分钟或车辆离线时暂停判断，每种异常持续期间仅提醒一次。</div>' +
    '<div class="al-summary"><div class="kd-stat"><span>已开启提醒</span><b>' + enabledCount + '<small> / ' + Object.keys(ruleNames).length + '</small></b><small>每种异常持续期间提醒一次</small></div><div class="kd-stat"><span>提醒渠道</span><b class="kd-text">' + esc((s.routes.alert ?? s.routes.default ?? []).join('、') || '未单独设置') + '</b><small>使用消息分配中的“车辆提醒”渠道</small></div></div>' +
    '<section class="box"><div class="lg-box-head"><h2>提醒项 · ' + esc(d.car.name) + '</h2><span>' + enabledCount + ' 项开启</span></div><div class="al-grid">' + alertCards + '</div><p class="al-note">车窗与车锁提醒需要确认车内无人；胎压默认只采用车辆发出的警告；哨兵模式开启时不会触发“停车持续在线”。</p></section>' +
    '<section class="box"><div class="lg-box-head"><h2>触发阈值</h2><span>只读配置</span></div><div class="al-th-grid">' + thresholds.map(([k, v]) => '<div class="al-th"><span>' + esc(k) + '</span><b>' + esc(v) + '</b></div>').join('') + '</div></section></div>';
}
function costs() {
  const p = { ...s, ...s.cars?.[id] };
  const reportDefs = [
    ['monthly', '月报', '每月 1 日 08:00 汇总上月用车与充电'],
    ['yearly', '年报', '每年 1 月 1 日 08:00 汇总全年数据'],
    ['family', '家庭月报', '汇总所有车辆，仅使用全局渠道'],
  ];
  const reportCards = reportDefs
    .map(([k, title, desc]) => {
      const on = s.reports?.includes(k);
      return '<div class="rp-plan' + (on ? ' on' : ' off') + '"><div class="between"><strong>' + title + '</strong>' + badge(on ? '已开启' : '未开启', on ? 'good' : '') + '</div><small>' + desc + '</small></div>';
    })
    .join('');
  const params = [
    ['车型说明', p.vehicle || '未设置'],
    ['电价（元/kWh）', p.prices?.length ? p.prices.join(', ') : '未设置'],
    ['对比油耗（L/100 km）', p.fuelPer100 != null ? String(p.fuelPer100) : '未设置'],
    ['油价（元/L）', p.fuelPrice != null ? '¥' + num(p.fuelPrice, 2) : '未设置'],
    ['可用容量（kWh）', p.capacity != null ? String(p.capacity) : '未设置'],
    ['充电目标（%）', p.target != null ? p.target + '%' : '未设置'],
    ['家 · 电子围栏', p.home || '未设置'],
    ['工作地点 · 电子围栏', p.work || '未设置'],
  ];
  const tariffs = Object.entries(p.stationTariffs || {});
  const reasonNames = { manual: '用户主动结束', complete: '正常完成', fault: '设备或供电异常', unknown: '原因未确认' };
  const enabledPlans = reportDefs.filter(([k]) => s.reports?.includes(k)).length + 1;
  return '<div class="rp-page"><section class="box"><div class="lg-box-head"><h2>自动报告计划</h2><span>当前已开启 ' + enabledPlans + ' 项</span></div><div class="rp-plans">' + reportCards +
    '<div class="rp-plan on"><div class="between"><strong>周报</strong>' + badge('已开启', 'good') + '</div><small>每' + (d.weekly.full ? '周一' : '周日') + ' ' + esc(d.weekly.time) + ' 发送 · 补发窗口 ' + d.weekly.catchUpHours + ' 小时</small></div></div></section>' +
    '<div class="rp-two"><section class="box"><div class="lg-box-head"><h2>车辆与费用参数</h2><span>用于能耗和费用估算</span></div><div class="rp-params">' + params.map(([k, v]) => '<div class="rp-param"><span>' + esc(k) + '</span><b>' + esc(v) + '</b></div>').join('') + '</div>' +
    '<div class="rp-tariff"><span>站点电价</span><b>' + (tariffs.length ? esc(tariffs.map(([k, v]) => k + ' = ' + v).join('；')) : '未设置') + '</b></div></section>' +
    (d.recentCharges.length
      ? '<section class="box"><div class="lg-box-head"><h2>最近充电订单</h2><span>' + d.recentCharges.length + ' 笔</span></div>' + d.recentCharges.map((r) => {
          const bill = p.receipts?.[r.id];
          const price = bill?.kwh && bill?.paid != null ? bill.paid / bill.kwh : null;
          return '<div class="rp-charge"><div class="between"><strong>#' + r.id + ' · ' + esc(bill?.station || '充电站未填写') + '</strong><span class="rp-price">' + (bill?.paid != null ? '¥' + num(bill.paid, 2) : '未录入') + '</span></div><small>' + esc(r.stamp) + ' · 车端输入 ' + num(r.input, 2) + ' kWh' + (bill?.kwh != null ? ' · 计费 ' + num(bill.kwh, 3) + ' kWh' : '') + '</small><div class="rp-charge-meta">' +
            (price ? '<span>折合单价 <b>¥' + num(price, 3) + '/kWh</b></span>' : '') + '<span>结束原因 <b>' + esc(reasonNames[bill?.reason] || '未填写') + '</b></span>' + (r.cost != null ? '<span>TeslaMate 费用 <b>¥' + num(r.cost, 2) + '</b></span>' : '') + '</div></div>';
        }).join('') + '</section>'
      : '<section class="box">' + empty('暂无最近充电订单') + '</section>') + '</div>' +
    '<div class="tip">能耗按功率采样估算。充电费用优先使用订单实付，未录入时再读取 TeslaMate 记录。这里的参数只用于估算，不控制车辆。</div></div>';
}
function status() {
  const f = d.mqtt.fields;
  const bool = (k, yes, no) => (f[k] === 'true' ? yes : f[k] === 'false' ? no : '暂无数据');
  const mqtt = d.mqtt.connected ? '已连接' : d.mqtt.configured ? '未连接' : '未配置';
  const items = [
    ['通知轮询', online() ? '正常' : '需检查', online()],
    ['数据库', '已连接', true],
    ['MQTT 实时连接', mqtt, d.mqtt.connected],
    ['外部地名查询', d.external ? '开启' : '关闭', d.external],
    ['最短行程', d.minTrip + ' km', true],
  ];
  const car = [
    ['车辆状态', f.state || d.state || '暂无数据'],
    ['车锁', bool('locked', '已锁', '未锁')],
    ['车窗', bool('windows_open', '有开启', '已关闭')],
    ['插枪', bool('plugged_in', '已连接', '未连接')],
    ['充电状态', f.charging_state || '暂无数据'],
    ['目标电量', f.charge_limit_soc ? f.charge_limit_soc + '%' : '暂无数据'],
    ['上次采样', d.pos?.updatedAt || '暂无记录'],
    ['总里程', d.pos?.odometer != null ? num(d.pos.odometer, 0) + ' km' : '暂无数据'],
  ];
  return '<div class="st-page"><div class="st-top"><div class="st-health"><span class="lg-eyebrow">系统运行</span><h2>' + (online() ? '服务运行正常' : '轮询需要检查') + '</h2><p>最近成功轮询 · ' + esc(stamp(d.heartbeat)) + ' · v' + esc(d.version) + '</p></div><div class="st-tiles">' + items.map(([k, v, ok]) => '<div class="st-tile"><span>' + k + '</span><b>' + esc(v) + '</b><i class="' + (ok ? 'ok' : 'warn') + '"></i></div>').join('') + '</div></div>' +
    '<section class="box"><div class="lg-box-head"><h2>最近上报 · ' + esc(d.car.name) + '</h2><span>来自 MQTT 实时数据</span></div><div class="st-grid">' + car.map(([k, v]) => '<div class="st-cell"><span>' + esc(k) + '</span><b>' + esc(v) + '</b></div>').join('') + '</div>' +
    '<div class="st-foot"><p>离线和休眠时数据可能滞后，请以车辆实际状态为准。</p><a target="_blank" rel="noreferrer" href="https://github.com/nowscott/TeslaMateNotifier/releases">查看 GitHub 版本记录 ↗</a></div></section></div>';
}
function draw() {
  $('heading').textContent = pages[page];
  $('crumb').textContent = [
    'OVERVIEW',
    'PREVIEW',
    'HISTORY',
    'CHANNELS',
    'ROUTING',
    'ALERTS',
    'REPORTS',
    'SYSTEM',
    'TRIPS',
    'CHARGES',
    'LEDGER',
  ][page];
  $('nav').innerHTML = pages
    .map(
      (n, i) =>
        '<button data-cmd="page" data-val="' +
        i +
        '" class="' +
        (i === page ? 'selected' : '') +
        '">' +
        icon(i) +
        n +
        '</button>',
    )
    .join('');
  $('version').textContent = 'v' + d.version;
  $('clock').textContent = '更新于 ' + stamp(Date.now());
  $('car').innerHTML = opts(Object.fromEntries(d.list.map((x) => [x.id, x.name])), id);
  $c.innerHTML = !d.car
    ? empty('尚未绑定车辆')
    : [
        dashboard,
        preview,
        () => events(d.events),
        channels,
        routes,
        rules,
        costs,
        status,
        detailTripsView,
        detailChargesView,
        ledgerView,
      ][page]();
  if (page === 1 && d.car) showPreview();
  $('nav').querySelector('.selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
async function refresh(next = id) {
  const status = await api('status', { id: next });
  d = status;
  s = d.settings;
  id = d.car?.id || 0;
  mark(false);
  drive = d.recent?.[0]?.id || 0;
  detailTrips = null;
  detailCharges = null;
  ledger = null;
  ledgerFilter = '全部';
  $('shell').hidden = false;
  $('login').hidden = true;
  sessionStorage.setItem('session', token);
  $('key').value = '';
  draw();
}
function profile() {
  return ((s.cars ??= {})[id] ??= {});
}
function toggle(arr, k, yes) {
  return yes ? [...new Set([...(arr || []), k])] : (arr || []).filter((x) => x !== k);
}
$c.addEventListener('input', (e) => {
  const el = e.target,
    field = el.dataset.field;
  if (!field) return;
  const [type, k] = field.split(':');
  if (type === 'alert') {
    const p = profile();
    p.alerts = toggle(p.alerts ?? s.alerts, k, el.checked);
  } else if (['paid', 'kwh', 'station', 'orderId', 'reason'].includes(type)) {
    const receipts = (profile().receipts ??= {});
    const bill = (receipts[k] ??= {});
    if (el.value === '') delete bill[type];
    else bill[type] = ['paid', 'kwh'].includes(type) ? Number(el.value) : el.value;
    if (!Object.keys(bill).length) delete receipts[k];
  } else if (field === 'stationTariffs') {
    const tariffs = {};
    for (const line of el.value.split(/\n/)) {
      const i = line.indexOf('=');
      if (i < 1) continue;
      const name = line.slice(0, i).trim();
      const plan = line.slice(i + 1).trim();
      if (name && plan) tariffs[name] = plan;
    }
    if (Object.keys(tariffs).length) profile().stationTariffs = tariffs;
    else delete profile().stationTariffs;
  } else if (type === 'chargePrice') {
    const prices = (profile().chargePrices ??= {});
    if (el.value === '') delete prices[k];
    else prices[k] = Number(el.value);
  } else if (type === 'report') s.reports = toggle(s.reports, k, el.checked);
  else {
    const p = page === 3 ? s.channels[el.closest('[data-name]').dataset.name] : profile();
    if (el.type === 'checkbox') p[field] = el.checked;
    else if (el.value === '') delete p[field];
    else if (field === 'prices')
      p.prices = el.value
        .trim()
        .split(/[,，\s]+/)
        .map(Number);
    else p[field] = el.type === 'number' ? Number(el.value) : el.value;
  }
  mark();
});
$c.addEventListener('change', (e) => {
  const el = e.target,
    k = el.dataset.route,
    n = el.dataset.dest;
  if (k) {
    const map = scope === 'global' ? s.routes : (profile().routes ??= {});
    if (n) map[k] = toggle(map[k], n, el.checked);
    else if (el.checked) map[k] = [];
    else delete map[k];
    mark();
    draw();
    return;
  }
  if (el.id === 'kind') {
    kind = el.value;
    draw();
  }
  if (el.id === 'scope') {
    scope = el.value;
    draw();
  }
  if (el.id === 'channel') {
    channel = el.value;
    style = '';
    draw();
  }
  if (el.id === 'style') {
    style = el.value;
    showPreview();
  }
  if (el.id === 'drive') {
    drive = Number(el.value);
    showPreview();
  }
});
function reset() {
  sessionStorage.removeItem('session');
  mark(false);
  location.reload();
}
async function discard() {
  return !dirty || (await ask('放弃未保存的修改？', '将重新读取服务器配置。'));
}
$('car').onchange = async (e) => {
  const next = e.target.value;
  if (await discard()) await refresh(next);
  else e.target.value = id;
};
$('loginForm').onsubmit = async (e) => {
  e.preventDefault();
  token = $('key').value.trim();
  try {
    await refresh();
  } catch (err) {
    $('error').textContent = err.message;
  }
};
document.addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b || b.closest('dialog') || b.closest('form')) return;
  const cmd = b.dataset.cmd || b.id,
    v = b.dataset.val;
  try {
    if (cmd === 'ledgerFilter') {
      ledgerFilter = v || '全部';
      draw();
      return;
    }
    if (cmd === 'page' || cmd === 'drive') {
      if (dirty && [1, 2].includes(Number(v)) && cmd === 'page') {
        toast('请先保存设置或刷新放弃修改');
        return;
      }
      if (cmd === 'drive') {
        if (dirty) throw Error('请先保存设置');
        kind = 'trip';
        drive = Number(v);
        page = 1;
      } else {
        page = Number(v);
        if (page === 8) detailTrips = await api('trips', { id });
        if (page === 9) detailCharges = await api('charges', { id });
        if (page === 10) ledger = await api('ledger');
      }
      draw();
      window.scrollTo(0, 0);
    }
    if (cmd === 'exit' && (await discard())) reset();
    if (cmd === 'refresh' && (await discard())) await refresh();






    if (cmd === 'preview') await showPreview();

  } catch (err) {
    toast(err.message);
  } finally {
    b.disabled = false;
  }
});
window.addEventListener('beforeunload', (e) => {
  if (dirty) {
    e.preventDefault();
    e.returnValue = true;
  }
});
if (token) refresh().catch((e) => ($('error').textContent = e.message));
