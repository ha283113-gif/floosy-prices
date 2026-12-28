
/* بيجيب أسعار الأسهم المصرية وصناديقك ويكتبها في prices.json.
   المصادر: TradingView (الأسهم)، FoudaLens (الصناديق)
   https://foudalens.com
*/
import { readFile, writeFile } from 'node:fs/promises';

export function parseFund(html) {
  // تنظيف الصفحة وتحويلها لنص قابل للبحث
  const text = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/\s+/g, ' ')
    .trim();

  // صيغ مختلفة لقراءة السعر والتاريخ
  const patterns = [
    // السعر ثم EGP ثم Unit price (NAV) ثم التاريخ
    /([\d,]+(?:\.\d+)?)\s*EGP[\s\S]{0,300}?Unit\s*price\s*\(NAV\)\s*[,·-]?\s*(\d{4}-\d{2}-\d{2})/i,

    // Unit price (NAV) ثم التاريخ ثم السعر
    /Unit\s*price\s*\(NAV\)\s*[,·-]?\s*(\d{4}-\d{2}-\d{2})[\s\S]{0,300}?([\d,]+(?:\.\d+)?)\s*EGP/i,

    // latest published unit price is ...
    /latest published unit price is\s*([\d,]+(?:\.\d+)?)\s*EGP\s*as of\s*(\d{4}-\d{2}-\d{2})/i,

    // latest published unit price of ... is ...
    /latest published unit price of[\s\S]{1,200}?\bis\s*([\d,]+(?:\.\d+)?)\s*EGP\s*as of\s*(\d{4}-\d{2}-\d{2})/i
  ];

  for (let i = 0; i < patterns.length; i++) {
    const m = text.match(patterns[i]);
    if (!m) continue;

    // الصيغة الثانية ترتيب السعر والتاريخ فيها معكوس
    const priceText = i === 1 ? m[2] : m[1];
    const date = i === 1 ? m[1] : m[2];

    const price = Number(priceText.replace(/,/g, ''));

    if (
      Number.isFinite(price) &&
      price > 0 &&
      /^\d{4}-\d{2}-\d{2}$/.test(date)
    ) {
      return { price, date };
    }
  }

  return null;
}

export function parseStocks(json) {
  const out = {};

  for (const row of json?.data || []) {
    const [name, close] = row.d || [];

    if (name && close > 0) {
      out[name] = close;
    }
  }

  return out;
}

const get = async (url, opt = {}) => {
  const r = await fetch(url, {
    ...opt,
    headers: {
      'user-agent': 'Mozilla/5.0 (floosy-prices; personal daily update)',
      ...opt.headers
    },
    signal: AbortSignal.timeout(30000)
  });

  if (!r.ok) {
    throw new Error(`${r.status} ${url}`);
  }

  return r;
};

export async function update(dir = new URL('.', import.meta.url)) {
  const funds = JSON.parse(
    await readFile(new URL('funds.json', dir), 'utf8')
  );

  let old = {};

  try {
    old = JSON.parse(
      await readFile(new URL('prices.json', dir), 'utf8')
    );
  } catch {}

  const today = new Date().toLocaleDateString('en-CA', {
    timeZone: 'Africa/Cairo'
  });

  // لو مصدر وقع بنسيب آخر سعر معروف بتاريخه
  const out = {
    updated: today,
    stocks: old.stocks || {},
    funds: old.funds || {},
    errors: []
  };

  // تحديث أسعار الأسهم - نفس الكود الأصلي
  try {
    const r = await get(
      'https://scanner.tradingview.com/egypt/scan',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json'
        },
        body: JSON.stringify({
          columns: ['name', 'close'],
          range: [0, 1000]
        })
      }
    );

    const list = parseStocks(await r.json());

    if (Object.keys(list).length < 50) {
      throw new Error('عدد الأسهم قليل بشكل غير طبيعي');
    }

    for (const [k, price] of Object.entries(list)) {
      out.stocks[k] = {
        price,
        date: today
      };
    }
  } catch (e) {
    out.errors.push('stocks: ' + e.message);
  }

  // تحديث أسعار صناديق الاستثمار
  for (const [name, slug] of Object.entries(funds)) {
    try {
      const response = await get(
        `https://foudalens.com/en/fund/${encodeURIComponent(slug)}`
      );

      const html = await response.text();
      const found = parseFund(html);

      if (!found) {
        throw new Error('لم أتمكن من استخراج السعر والتاريخ من الصفحة');
      }

      out.funds[name] = found;

      console.log(
        `Fund updated: ${name} = ${found.price} EGP (${found.date})`
      );
    } catch (e) {
      out.errors.push(`${name}: ${e.message}`);
    }
  }

  // حفظ الأسعار والنتائج
  await writeFile(
    new URL('prices.json', dir),
    JSON.stringify(out, null, 1)
  );

  return out;
}

if (
  process.argv[1] &&
  import.meta.url.endsWith(
    process.argv[1].replace(/\\/g, '/').split('/').pop()
  )
) {
  const out = await update();

  console.log(
    `stocks: ${Object.keys(out.stocks).length}, funds:`,
    out.funds
  );

  if (out.errors.length) {
    console.error(out.errors.join('\n'));
  }
}
