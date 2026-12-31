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
  return (
    items
      .map(
        (e) =>
          '<div class="row"><div class="circle">' +
          icon(3) +
          '</div><div class="grow"><strong>' +
          esc(e.title) +
          '</strong><small>' +
          esc(stamp(e.ts) + ' · ' + e.channel + ' · ' + kinds[e.kind]) +
          '</small>' +
          (e.error ? '<small class="bad">' + esc(e.error) + '</small>' : '') +
          '</div>' +
          badge(e.status === 'accepted' ? '接口已接收' : '失败', e.status === 'accepted' ? 'good' : 'failed') +
          '</div>',
      )
      .join('') || empty('还没有推送记录')
  );
}
function dashboard() {
  const m = d.trips,
    c = d.charging,
    p = d.pos,
    peak = Math.max(1, ...d.daily.map((x) => x.km));
  const metric = (title, v, u, sub) =>
    '<div class="box"><p>' +
    title +
    '</p><div class="num">' +
    v +
    '<small>' +
    u +
    '</small></div><small>' +
    esc(sub) +
    '</small></div>';
  const chart = d.daily
    .map(
      ({ d: day, km }) =>
        '<div class="col" title="' +
        day +
        ' · ' +
        num(km) +
        ' km">' +
        (km ? '<b>' + num(km, 0) + '</b>' : '') +
        '<i style="height:' +
        (km / peak) * 100 +
        '%"></i><small>' +
        day.slice(-2) +
        '</small></div>',
    )
    .join('');
  const state =
    { offline: '离线', online: '在线', asleep: '休眠', charging: '充电中', driving: '行驶中' }[
      d.mqtt.fields.state || d.state
    ] || '暂无数据';
  return (
    '<div class="stats">' +
    metric('本月行驶', num(m.km), 'km', m.n + ' 次行程') +
    metric('本月驾驶', num(m.minutes / 60), '小时', m.minutes + ' 分钟') +
    metric(
      '本月充入电池',
      num(c.kwh, 2),
      'kWh',
      c.receipts ? c.receipts + ' 笔订单计费 ' + num(c.billed, 3) + ' kWh' : c.n + ' 次充电',
    ) +
    metric(
      c.estimates ? '充电费用（含暂估）' : '已记充电费用',
      c.costed || c.estimates ? num(c.cost + c.estimated, 2) : '—',
      '元',
      c.costed + ' 次已记 · ' + c.estimates + ' 次暂估 · ' + (c.n - c.costed - c.estimates) + ' 次未记',
    ) +
    '</div>' +
    '<div class="split"><section class="box chartbox"><div class="between"><h2>近 14 天里程</h2><small>单位 km</small></div><p>' +
    d.daily[0].d.slice(5) +
    ' 至 ' +
    d.daily.at(-1).d.slice(5) +
    ' · 共 ' +
    num(d.daily.reduce((n, v) => n + v.km, 0)) +
    ' km</p><div class="chart">' +
    chart +
    '</div></section>' +
    '<section class="box dark"><div class="between"><h2>' +
    esc(d.car.name) +
    '</h2>' +
    badge(state) +
    '</div><p>最近采样 · ' +
    esc(p?.updatedAt || '暂无记录') +
    '</p><div class="num">' +
    num(p?.battery, 0) +
    '<small>% 电量</small></div><div class="battery"><div style="width:' +
    Math.min(100, Math.max(0, p?.battery || 0)) +
    '%"></div></div><div class="between"><div><small>表显续航</small><b>' +
    num(p?.rangeKm, 0) +
    ' km</b></div><div><small>总里程</small><b>' +
    num(p?.odometer, 0) +
    ' km</b></div></div></section></div>' +
    '<div class="split">' +
    box(
      '最近行程',
      d.recent
        .slice(0, 5)
        .map(
          (x) =>
            '<div class="row"><span class="circle">' +
            icon(3) +
            '</span><div class="grow"><strong>' +
            esc(x.from || '未知地点') +
            ' → ' +
            esc(x.to || '未知地点') +
            '</strong><small>' +
            esc(x.stamp) +
            '</small></div><b>' +
            num(x.km) +
            ' km</b><small>' +
            x.minutes +
            ' 分</small>' +
            link('预览', 'drive', x.id) +
            '</div>',
        )
        .join('') || empty('暂无行程'),
    ) +
    '<section class="box"><div class="between"><h2>通知服务</h2>' +
    badge(online() ? '运行正常' : '轮询异常', online() ? 'good' : 'warn') +
    '</div>' +
    kv('MQTT', d.mqtt.connected ? '已连接' : '未连接') +
    kv('已配置渠道', Object.keys(s.channels).length + ' 个') +
    kv('最近轮询', stamp(d.heartbeat).split(' ').at(-1)) +
    '<div class="row">' +
    link('查看推送记录', 'page', 2) +
    link('管理推送渠道', 'page', 3) +
    '</div></section></div>'
  );
}
function detailTripsView() {
  if (!detailTrips) return box('全部里程', empty('正在加载…'));
  return (
    box(
      '常用地点 · 按历史行程起点和终点出现次数',
      detailTrips.places.length
        ? detailTrips.places
            .map(
              (p) =>
                '<div class="row"><div class="grow"><strong>' +
                esc(p.name) +
                '</strong><small>' +
                num(p.lat, 5) +
                ', ' +
                num(p.lon, 5) +
                '</small></div><b>' +
                p.n +
                ' 次</b></div>',
            )
            .join('')
        : empty('暂无地点'),
    ) +
    box(
      '全部里程 · ' +
        detailTrips.rows.length +
        ' 条',
      detailTrips.rows
        .map(
          (x) =>
            '<div class="row"><span class="circle">' +
            icon(3) +
            '</span><div class="grow"><strong>' +
            esc(x.from) +
            ' → ' +
            esc(x.to) +
            '</strong><small>' +
            esc(x.stamp) +
            ' – ' +
            esc(x.endTime) +
            '</small></div><b>' +
            num(x.km) +
            ' km</b><small>' +
            x.minutes +
            ' 分</small>' +
            link('预览', 'drive', x.id) +
            '</div>',
        )
        .join('') || empty('暂无行程'),
    )
  );
}
function detailChargesView() {
  if (!detailCharges) return box('全部充电', empty('正在加载…'));
  return box(
    '全部充电 · ' +
      detailCharges.rows.length +
      ' 条',
    detailCharges.rows
      .map((x) => {
        const money = x.paid !== undefined ? '实付 ¥' + num(x.paid, 2) : x.cost != null ? '¥' + num(x.cost, 2) : '';
        const kwh = x.billedKwh !== undefined ? '计费 ' + num(x.billedKwh, 3) : '输入 ' + num(x.input, 2);
        return (
          '<div class="row"><span class="circle">' +
          icon(9) +
          '</span><div class="grow"><strong>' +
          esc(x.station) +
          '</strong><small>' +
          esc(x.stamp) +
          (x.endTime ? ' – ' + esc(x.endTime) : '') +
          ' · ' +
          kwh +
          ' kWh · ' +
          x.minutes +
          ' 分</small></div>' +
          (money ? '<b>' + money + '</b>' : '') +
          '</div>'
        );
      })
      .join('') || empty('暂无充电记录'),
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
    '<div class="preview"><div class="stack">' +
    box(
      '预览设置',
      '<div class="stack" style="margin-top:18px">' +
        select('消息类型', 'kind', Object.fromEntries(d.kinds.map((k) => [k, kinds[k]])), kind) +
        select('渠道 · 模拟项无需凭据', 'channel', list, channel) +
        select(
          '样式 · 仅影响预览',
          'style',
          {
            '': '默认设置',
            compact: '精简摘要',
            text: '纯文本',
            ...(channel === 'demo:pushplus' || s.channels[channel]?.type === 'pushplus'
              ? { markdown: 'Markdown' }
              : {}),
          },
          style,
        ) +
        (kind === 'trip'
          ? select(
              '行程',
              'drive',
              Object.fromEntries(d.recent.map((r) => [r.id, r.stamp + ' · ' + num(r.km) + ' km']).reverse()),
              drive || d.recent[0]?.id,
            )
          : '') +
        '<button class="primary" data-cmd="preview">生成预览</button></div>',
    ) +
    '<div class="tip">预览不会发送通知。图文为浏览器模拟，客户端可能过滤样式。' +
    (d.external ? '面板只读取已有地名缓存，实际推送可能补充地标。' : '') +
    '</div><div id="budget"></div></div><div class="screen"><div class="phone" id="phone">' +
    empty('正在生成…') +
    '</div></div></div>'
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
  return (
    Object.entries(s.channels)
      .map(([name, c]) => {
        const rows = [
          ['类型', drivers[c.type]],
          ['消息样式', styleNames[c.style || 'auto'] || c.style || '渠道默认'],
          ...(c.prefix ? [['标题前缀', c.prefix]] : []),
          ...(c.footer ? [['附加文字', c.footer]] : []),
          ...(c.type === 'pushplus'
            ? [
                ['隐藏路线图', c.hideMap ? '是' : '否'],
                ['卡片强调色', c.accent || '#2563eb'],
              ]
            : []),
          ...(c.type === 'bark' && c.sound ? [['提示音', c.sound]] : []),
          [
            c.type === 'pushplus' ? 'Token' : '接口地址',
            c.token || c.url ? '已配置（已脱敏）' : '使用默认配置',
          ],
        ];
        return box(
          (drivers[c.type] || c.type) + ' · ' + name,
          rows.map(([k, v]) => kv(k, v)).join(''),
        );
      })
      .join('') +
    '<div class="tip">本页只展示当前推送渠道配置，新增或修改渠道请由维护者在配置文件中完成。</div>'
  );
}
function routes() {
  const global = scope === 'global';
  const local = s.cars?.[id]?.routes ?? {};
  const map = global ? s.routes : local;
  const names = Object.keys(s.channels);
  const label = (n) => (n === s.channels[n]?.type ? drivers[n] : n);
  const rows = ['default', ...d.kinds]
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
      const choices = names
        .map((n) => badge(label(n), selected.includes(n) ? 'good' : ''))
        .join(' ');
      return `<div class="route-row">
      <div><strong>${k === 'default' ? (global ? '全局默认' : '本车默认') : kinds[k]}</strong><small>${source}</small></div>
      <div class="route-options"><div class="chips">${choices}</div></div>
      <div class="route-result">${result}${vehicleOverride ? '<small>本车设置优先</small>' : ''}</div>
    </div>`;
    });
  return `<section class="box routing">
    <div class="between"><h2>哪些消息发到哪里？</h2><select id="scope" aria-label="接收范围">${opts({ global: '全局配置', car: '仅 ' + d.car.name }, scope)}</select></div>
    <div class="tip">本页只展示当前路由配置；亮起的标签为该类型实际使用的渠道，修改请由维护者在配置文件中完成。</div>
    <div class="route-row route-head"><span>消息类型</span><span>当前选中渠道</span><span>${esc(d.car.name)} · 当前结果</span></div>
    ${rows.join('')}
    <details><summary>全局配置和本车设置同时存在时，按哪个发送？</summary>
    <p>按“本车该类型 → 本车默认 → 全局该类型 → 全局默认”的顺序，使用第一项已设置的规则。明确留空也算已设置。家庭月报汇总所有车辆，只使用全局的家庭月报渠道。</p></details>
  </section>`;
}
function rules() {
  const p = { ...s, ...s.cars?.[id] },
    live = d.mqtt;
  const enabled = Object.entries(ruleNames)
    .filter(([k]) => p.alerts?.includes(k))
    .map(([, n]) => badge(n, 'good'))
    .join(' ');
  const thresholds = [
    ['低电量阈值', p.low != null ? p.low + '%' : '20%'],
    ['停车掉电阈值', (p.drain != null ? p.drain : 5) + ' 个百分点'],
    ['停车后等待', (p.delay != null ? p.delay : 10) + ' 分钟'],
    ['持续在线判定', (p.awake != null ? p.awake : 120) + ' 分钟'],
    ['自定义胎压下限', p.tire != null ? p.tire + ' bar' : '使用车辆自带警告'],
    ['家庭电子围栏', p.home || '家'],
  ];
  return (
    '<div class="tip ' +
    (live.connected ? '' : 'alert') +
    '">' +
    (live.connected ? '已连接 MQTT。' : 'MQTT 未连接，实时车窗、车锁和充电中断判断不可用。') +
    ' 数据超过 15 分钟或车辆离线时暂停判断。每种异常持续期间仅提醒一次。</div>' +
    box(
      '已启用提醒 · ' + d.car.name,
      (enabled ? '<div class="chips">' + enabled + '</div>' : empty('未启用任何车辆提醒')) +
        '<p>使用消息分配中的“车辆提醒”渠道。车窗与车锁提醒需要确认车内无人。胎压默认只采用车辆发出的警告。</p>',
    ) +
    box(
      '提醒阈值',
      thresholds.map(([k, v]) => kv(k, v)).join('') +
        '<div class="tip">阈值只用于说明当前配置，不在面板内修改。</div>',
    )
  );
}
function costs() {
  const p = { ...s, ...s.cars?.[id] };
  const reports = ['monthly', 'yearly', 'family']
    .map((k) => badge(kinds[k], s.reports?.includes(k) ? 'good' : ''))
    .join(' ');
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
  return (
    box(
      '自动报告 · 全部车辆',
      '<div class="chips" style="margin:16px 0">' +
        reports +
        '</div><p>月报与家庭汇总每月 1 日 08:00，年报每年 1 月 1 日 08:00。周报在周' +
        (d.weekly.full ? '一' : '日') +
        ' ' +
        d.weekly.time +
        ' 发送。</p>',
    ) +
    box(
      '费用与车辆参数 · ' + d.car.name,
      params.map(([k, v]) => kv(k, v)).join('') +
        (tariffs.length
          ? kv('站点电价', tariffs.map(([k, v]) => k + ' = ' + v).join('；'))
          : kv('站点电价', '未设置')),
    ) +
    (d.recentCharges.length
      ? box(
          '最近充电 · 订单与估算',
          d.recentCharges
            .map((r) => {
              const bill = p.receipts?.[r.id];
              const reasonNames = {
                manual: '用户主动结束',
                complete: '正常完成',
                fault: '设备或供电异常',
                unknown: '原因未确认',
              };
              return (
                '<div class="row"><strong>#' +
                r.id +
                ' · ' +
                esc(r.stamp) +
                '</strong><small>车端输入 ' +
                num(r.input, 2) +
                ' kWh</small></div>' +
                kv('订单实付', bill?.paid != null ? '¥' + num(bill.paid, 2) : '未录入') +
                kv('订单计费电量', bill?.kwh != null ? num(bill.kwh, 2) + ' kWh' : '未录入') +
                (bill?.station ? kv('充电站名称', bill.station) : '') +
                (bill?.orderId ? kv('订单号', bill.orderId) : '') +
                kv('结束原因', reasonNames[bill?.reason] || '未填写') +
                (bill?.kwh && bill?.paid != null
                  ? kv('订单折合单价', '¥' + num(bill.paid / bill.kwh, 4) + '/kWh')
                  : '') +
                (r.cost != null
                  ? kv('TeslaMate 费用', '¥' + num(r.cost, 2))
                  : kv(
                      '备用暂估电价',
                      p.chargePrices?.[r.id] != null ? '¥' + num(p.chargePrices[r.id], 4) + '/kWh' : '未设置',
                    ))
              );
            })
            .join(''),
        )
      : '') +
    '<div class="tip">能耗按功率采样估算。充电费用优先使用订单实付，未录入时再读取 TeslaMate 记录。车辆目标优先读取 MQTT，这里的参数只用于估算，不控制车辆。</div>'
  );
}
function status() {
  const f = d.mqtt.fields;
  const bool = (k, yes, no) => (f[k] === 'true' ? yes : f[k] === 'false' ? no : '暂无数据');
  return (
    '<div class="grid">' +
    box(
      '运行状态',
      kv('版本', 'v' + d.version) +
        kv('通知轮询', online() ? '正常' : '请检查日志') +
        kv('最近成功', stamp(d.heartbeat)) +
        kv('数据库', '已连接') +
        kv('MQTT', d.mqtt.connected ? '已连接' : d.mqtt.configured ? '未连接' : '未配置') +
        kv('外部地名查询', d.external ? '开启' : '关闭') +
        kv('最短行程', d.minTrip + ' km') +
        '<a target="_blank" rel="noreferrer" href="https://github.com/nowscott/TeslaMateNotifier/releases">查看 GitHub 版本记录 ↗</a>',
    ) +
    box(
      '最近上报 · ' + d.car.name,
      kv('车辆状态', f.state || d.state || '暂无数据') +
        kv('车锁', bool('locked', '已锁', '未锁')) +
        kv('车窗', bool('windows_open', '有开启', '已关闭')) +
        kv('插枪', bool('plugged_in', '已连接', '未连接')) +
        kv('充电状态', f.charging_state || '暂无数据') +
        kv('目标电量', f.charge_limit_soc ? f.charge_limit_soc + '%' : '暂无数据') +
        kv('上次采样', d.pos?.updatedAt || '暂无记录'),
    ) +
    '</div><p>离线或休眠时数据可能滞后，请以车辆实际状态为准。</p>'
  );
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
        () => box('最近 100 条 · 全部车辆', events(d.events)),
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
