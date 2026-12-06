import { writeFile, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const SEC = 'https://data.sec.gov/submissions/CIK0001874315.json';
const companyFilings = 'https://investors.satellogic.com/financial-information/sec-filings';
const mirrorFilings = 'https://satellogic.gcs-web.com/financial-information/sec-filings';
const archive = 'https://www.sec.gov/Archives/edgar/data/1874315/';
const quarterEnd = '2026-09-30';
const symbols = { SATL: 'SATL', '00631L': '00631L.TW', '00685L': '00685L.TW', TAIEX: '^TWII', USDTWD: 'TWD=X' };
const eventForms = /^(8-K|6-K|S-1|S-3|F-1|F-3|424B\d+)(\/A)?$/;

async function json(url, headers) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

export function indicators(prices) {
  const latest = prices.at(-1);
  if (!latest || prices.length < 61) throw new Error('Insufficient history');
  const average = values => values.reduce((sum, value) => sum + value, 0) / values.length;
  const closes = prices.map(row => row.adjusted);
  const moving = Object.fromEntries([5, 10, 20, 60].map(days => [days, average(closes.slice(-days))]));
  const returns = closes.slice(-21).slice(1).map((value, index) => Math.log(value / closes.at(-21 + index)));
  const mean = average(returns);
  const volatility = Math.sqrt(252 * average(returns.map(value => (value - mean) ** 2)));
  const drawdown = closes.at(-1) / Math.max(...closes) - 1;
  const trend = latest.adjusted < moving[60] ? 'red' : latest.adjusted < moving[20] ? 'yellow' : 'green';
  const volume = prices.slice(-21, -1).map(row => row.volume).filter(value => value > 0);
  return { date: latest.date, close: latest.close, adjusted: latest.adjusted,
    change: latest.adjusted / closes.at(-2) - 1, moving, volatility, drawdown, trend,
    volume: latest.volume, volumeRatio: volume.length && latest.volume !== null ? latest.volume / average(volume) : null };
}

async function market(symbol) {
  const errors = [];
  for (const host of ['query1', 'query2']) {
    try {
      const url = 'https://' + host + '.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(symbol) + '?range=6mo&interval=1d';
      const { chart } = await json(url, { 'User-Agent': 'Mozilla/5.0' });
      const result = chart.result[0];
      const quote = result.indicators.quote[0];
      const adjusted = result.indicators.adjclose?.[0]?.adjclose ?? quote.close;
      const timezone = result.meta.exchangeTimezoneName;
      const format = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, dateStyle: 'short' });
      const prices = result.timestamp.map((time, index) => ({
        date: format.format(time * 1000), close: quote.close[index], adjusted: adjusted[index], volume: quote.volume?.[index] ?? null,
      })).filter(row => row.close > 0 && row.adjusted > 0);
      const today = format.format(new Date());
      const marketClose = result.meta.currentTradingPeriod?.regular?.end;
      if (prices.at(-1)?.date === today && (!marketClose || Date.now() < marketClose * 1000)) prices.pop();
      return { ...indicators(prices), source: 'https://finance.yahoo.com/quote/' + encodeURIComponent(symbol) + '/history/' };
    } catch (error) {
      errors.push(error.message);
    }
  }
  throw new Error(errors.join(', '));
}

export function filings(recent) {
  const rows = recent.form.map((form, index) => {
    const accession = recent.accessionNumber[index];
    return { form, date: recent.filingDate[index], period: recent.reportDate[index],
      url: archive + accession.replaceAll('-', '') + '/' + accession + '-index.htm' };
  });
  return {
    q3: rows.find(row => row.form === '10-Q' && row.period === quarterEnd) ?? null,
    latest: rows.find(row => row.form === '10-Q') ?? null,
    events: rows.filter(row => eventForms.test(row.form)).slice(0, 8),
  };
}

export function investorFilings(html) {
  const rows = [];
  for (const match of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const row = match[1];
    const path = row.match(/href=["'](?:https:\/\/investors\.satellogic\.com)?(\/sec-filings\/sec-filing\/[a-z\d-]+\/[\d-]+)["']/i)?.[1];
    const words = row.replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/\s+/g, ' ');
    const parts = words.match(/\b([A-Z][a-z]+\s+\d{1,2},\s+\d{4})\s+([A-Z\d-]+(?:\/A)?)\b/);
    if (!path || !parts) continue;
    const timestamp = Date.parse(parts[1] + ' UTC');
    if (!Number.isFinite(timestamp)) continue;
    rows.push({ form: parts[2], date: new Date(timestamp).toISOString().slice(0, 10),
      url: new URL(path, companyFilings).href });
  }
  if (!rows.length) throw new Error('No investor-relations filings recognized');
  return {
    source: 'investor',
    latest: rows.find(row => row.form === '10-Q') ?? null,
    events: rows.filter(row => eventForms.test(row.form)).slice(0, 8),
  };
}

function rssFilings(xml) {
  const rows = [];
  for (const item of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const content = item[1];
    const path = content.match(/(\/sec-filings\/sec-filing\/[a-z\d-]+\/[\d-]+)/i)?.[1];
    const title = content.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? '';
    const form = title.match(/\b(?:10-Q|10-K|8-K|6-K|S-1|S-3|F-1|F-3|424B\d+)(?:\/A)?\b/)?.[0];
    const time = Date.parse(content.match(/<pubDate>([^<]+)<\/pubDate>/i)?.[1]);
    if (!path || !Number.isFinite(time)) continue;
    rows.push({ form, date: new Date(time).toISOString().slice(0, 10), url: new URL(path, companyFilings).href });
  }
  if (!rows.length) throw new Error('No investor-relations RSS entries recognized');
  return { source: 'investor', latest: rows.find(row => row.form === '10-Q') ?? null,
    events: rows.filter(row => eventForms.test(row.form)).slice(0, 8) };
}

function distributorFilings(html) {
  const recent = { form: [], accessionNumber: [], filingDate: [], reportDate: [] };
  for (const match of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const fields = Array.from(match[1].matchAll(/<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi),
      ([, , cell]) => cell.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
    if (fields.length !== 5 || !/^\d{10}-\d{2}-\d{6}$/.test(fields[4])) continue;
    const date = value => {
      const time = Date.parse(value + ' UTC');
      return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : '';
    };
    if (!date(fields[2])) continue;
    recent.form.push(fields[0]);
    recent.filingDate.push(date(fields[2]));
    recent.reportDate.push(date(fields[3]));
    recent.accessionNumber.push(fields[4]);
  }
  if (!recent.form.includes('10-Q')) throw new Error('No quarterly reports recognized in the filing index');
  return { ...filings(recent), source: 'argus' };
}

async function checkFilings(known) {
  try {
    const result = await json(SEC, { 'User-Agent': 'SmartPortfolioRadar/3.0 (https://github.com/kelala0525-creator/smart-portfolio-radar)' });
    const data = filings(result.filings.recent);
    return { ...data, q3: data.q3 ?? known?.q3 ?? null, source: 'edgar' };
  } catch (error) {
    console.warn('SEC EDGAR: ' + error.message + '; checking investor-relations filings');
  }
  const sources = [[companyFilings, investorFilings], [mirrorFilings, investorFilings],
    [new URL('/rss/sec-filings.xml', companyFilings), rssFilings],
    [new URL('/rss/sec-filings.xml', mirrorFilings), rssFilings]];
  let data;
  try {
    data = await Promise.any(sources.map(async ([url, parse]) => {
      const response = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error(new URL(url).hostname + ' HTTP ' + response.status);
      return parse(await response.text());
    }));
  } catch (error) {
    console.warn(error.errors?.map(cause => cause.message).join('; ') ?? error.message);
    const response = await fetch('https://www.argusfa.com/en/stocks/satl/filings/', { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error('Argus filing index HTTP ' + response.status);
    data = distributorFilings(await response.text());
  }
  return { ...data, latest: data.latest ?? known?.latest ?? null, q3: data.q3 ?? known?.q3 ?? null };
}

async function previous() {
  const url = process.env.RADAR_PREVIOUS_URL;
  if (url) {
    try { return await json(url); } catch { /* First deployment can return 404. */ }
  }
  return JSON.parse(await readFile('site/market.json', 'utf8'));
}

async function update() {
  const snapshot = await previous();
  const now = new Date().toISOString();
  const tasks = Object.entries(symbols).map(([name, symbol]) => [name, () => market(symbol)]);
  tasks.push(['sec', () => checkFilings(snapshot.sec)]);
  const results = await Promise.all(tasks.map(async ([name, run]) => {
    const key = name === 'sec' ? snapshot : snapshot.market;
    try {
      key[name] = { ...await run(), checkedAt: now, status: 'ok' };
      return true;
    } catch (error) {
      console.warn(name + ': ' + error.message);
      key[name] = { ...key[name], status: 'error' };
      return false;
    }
  }));
  snapshot.attemptedAt = now;
  await writeFile('site/market.json', JSON.stringify(snapshot, null, 2) + '\n');
  if (!results.some(Boolean)) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await update();
