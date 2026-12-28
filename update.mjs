/* بيجيب أسعار الأسهم المصرية وصناديقك ويكتبها في prices.json. بيانات سوق عامة بس.
   المصادر: TradingView (الأسهم)، FoudaLens (الصناديق) https://foudalens.com */
import { readFile, writeFile } from 'node:fs/promises';

export function parseFund(html) {
  const text = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const m = text.match(/latest published unit price is\s*([\d,]+(?:\.\d+)?)\s*EGP\s*as of\s*(\d{4}-\d{2}-\d{2})/i)
    || text.match(/([\d,]+(?:\.\d+)?)\s*EGP\s*Unit price \(NAV\),\s*(\d{4}-\d{2}-\d{2})/i);
  if (!m) return null;
  const price = +m[1].replace(/,/g, '');
  return price > 0 ? { price, date: m[2] } : null;
}
export function parseStocks(json) {
  const out = {};
  for (const row of json?.data || []) {
    const [name, close] = row.d || [];
    if (name && close > 0) out[name] = close;
  }
  return out;
}

const get = async (url, opt = {}) => {
  const r = await fetch(url, { ...opt, headers: { 'user-agent': 'Mozilla/5.0 (floosy-prices; personal daily update)', ...opt.headers }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r;
};

export async function update(dir = new URL('.', import.meta.url)) {
  const funds = JSON.parse(await readFile(new URL('funds.json', dir), 'utf8'));
  let old = {};
  try { old = JSON.parse(await readFile(new URL('prices.json', dir), 'utf8')); } catch {}
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
  /* لو مصدر وقع بنسيب آخر سعر معروف بتاريخه */
  const out = { updated: today, stocks: old.stocks || {}, funds: old.funds || {}, errors: [] };

  try {
    const r = await get('https://scanner.tradingview.com/egypt/scan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ columns: ['name', 'close'], range: [0, 1000] }) });
    const list = parseStocks(await r.json());
    if (Object.keys(list).length < 50) throw new Error('عدد الأسهم قليل بشكل غير طبيعي');
    for (const [k, price] of Object.entries(list)) out.stocks[k] = { price, date: today };
  } catch (e) { out.errors.push('stocks: ' + e.message); }

  for (const [name, slug] of Object.entries(funds)) {
    try {
      const found = parseFund(await (await get(`https://foudalens.com/en/fund/${encodeURIComponent(slug)}`)).text());
      if (!found) throw new Error('السعر مش موجود في الصفحة');
      out.funds[name] = found;
    } catch (e) { out.errors.push(`${name}: ${e.message}`); }
  }
  await writeFile(new URL('prices.json', dir), JSON.stringify(out, null, 1));
  return out;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  const out = await update();
  console.log(`stocks: ${Object.keys(out.stocks).length}, funds:`, out.funds);
  if (out.errors.length) console.error(out.errors.join('\n'));
}
