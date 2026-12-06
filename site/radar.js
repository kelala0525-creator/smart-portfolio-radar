const tracked = [
  ['SATL', 'Satellogic', 'USD'],
  ['00631L', '元大台灣50正2', 'TWD'],
  ['00685L', '群益臺灣加權正2', 'TWD'],
];
const signals = { green: '綠燈 · 趨勢偏強', yellow: '黃燈 · 持續觀察', red: '紅燈 · 趨勢轉弱', gray: '灰燈 · 資料不足' };
const number = (value, digits = 2) => Number.isFinite(value)
  ? value.toLocaleString('zh-TW', { maximumFractionDigits: digits }) : '—';
const percent = value => Number.isFinite(value) ? number(value * 100) + '%' : '—';
const stale = record => !record || record.status !== 'ok'
  || !Number.isFinite(Date.parse(record.date)) || Date.now() - Date.parse(record.date) > 5 * 86400000;

function add(parent, tag, content, className) {
  const item = document.createElement(tag);
  if (content) item.textContent = content;
  if (className) item.className = className;
  parent.append(item);
  return item;
}

function link(parent, label, href) {
  if (!/^https:\/\/(www\.sec\.gov|finance\.yahoo\.com|investors\.satellogic\.com)\//.test(href)) return;
  add(parent, 'a', label).href = href;
}

function showMarket(snapshot) {
  const market = document.querySelector('#market');
  for (const [ticker, name, currency] of tracked) {
    const row = snapshot.market[ticker];
    const status = stale(row) ? 'gray' : row.trend;
    const card = add(market, 'article', '', 'card');
    const head = add(card, 'div', '', 'card-head');
    add(head, 'h3', ticker);
    add(head, 'span', signals[status], 'badge ' + status);
    add(card, 'p', name, 'subtitle');
    add(card, 'p', Number.isFinite(row?.close) ? currency + ' ' + number(row.close) : '—', 'price');
    add(card, 'p', row?.date ? '收盤日 ' + row.date : '等待首次行情更新', 'meta');
    const details = add(card, 'dl');
    const metrics = [
      ['單日復權報酬', percent(row?.change)],
      ['5 / 10 / 20 / 60 日均線', [5, 10, 20, 60].map(days => number(row?.moving?.[days])).join(' / ')],
      ['20 日年化波動率', percent(row?.volatility)],
      ['距六個月高點', percent(row?.drawdown)],
      ['成交量｜前 20 日均量倍數', number(row?.volume, 0) + '｜' + number(row?.volumeRatio)],
    ];
    for (const [label, value] of metrics) {
      const entry = add(details, 'div');
      add(entry, 'dt', label);
      add(entry, 'dd', value);
    }
    if (row?.source) link(card, 'Yahoo Finance 歷史行情', row.source);
  }
  const index = snapshot.market.TAIEX;
  const exchange = snapshot.market.USDTWD;
  document.querySelector('#benchmarks').textContent =
    '加權指數 ' + number(index?.close) + '（' + (index?.date ?? '待更新') + '）　USD/TWD ' +
    number(exchange?.close) + '（' + (exchange?.date ?? '待更新') + '）';
}

function showFilings(sec) {
  const area = document.querySelector('#filings');
  if (sec.q3) {
    const row = add(area, 'p', '2026 年第三季 10-Q 已申報，申報日 ' + sec.q3.date + '。');
    link(row, '查看 SEC 原始文件', sec.q3.url);
  } else {
    add(area, 'p', sec.status === 'ok' ? 'SEC 本次資料未找到指定季報。' : '等待 SEC 查詢。');
  }
  if (sec.latest && sec.latest.date !== sec.q3?.date) {
    link(add(area, 'p'), '最新 10-Q · ' + sec.latest.date, sec.latest.url);
  }
  const checked = sec.checkedAt ? new Date(sec.checkedAt).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false }) : '—';
  const sources = { investor: 'Satellogic 投資人關係網站', edgar: 'SEC EDGAR', argus: 'Argus EDGAR 申報索引' };
  const source = sources[sec.source] ? ' · ' + sources[sec.source] : '';
  add(area, 'p', '最近成功查核（台灣時間） ' + checked + source + '。' +
    (sec.status === 'error' ? '本輪申報更新失敗，保留已有資料。' : ''), 'meta');
  if (sec.events?.length) {
    add(area, 'h3', '近期重大訊息與證券申報');
    const list = add(area, 'ul');
    for (const event of sec.events) link(add(list, 'li'), event.date + ' · ' + event.form, event.url);
  }
}

async function load() {
  const status = document.querySelector('#update');
  try {
    const response = await fetch('market.json', { cache: 'no-cache' });
    if (!response.ok) throw new Error('行情檔載入失敗');
    const snapshot = await response.json();
    showMarket(snapshot);
    showFilings(snapshot.sec);
    const time = snapshot.attemptedAt ? new Date(snapshot.attemptedAt).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false }) : '等待首次更新';
    status.textContent = '最近更新嘗試（台灣時間） ' + time;
  } catch {
    status.textContent = '無法讀取公開資料。請稍後重新整理。';
  }
}

load();
