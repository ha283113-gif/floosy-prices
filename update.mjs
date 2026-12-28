
/*
 * تحديث أسعار الأسهم المصرية وصناديق الاستثمار.
 * المصادر:
 * - الأسهم: TradingView
 * - الصناديق: FoudaLens
 *
 * التشغيل:
 * node update.mjs stocks
 * node update.mjs funds
 * node update.mjs (لتحديث الاثنين)
 */

import { readFile, writeFile } from 'node:fs/promises';

// تحويل رموز HTML إلى نص عادي
function decodeHtml(value) {
  return value
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, n) =>
      String.fromCharCode(Number(n))
    )
    .replace(/&#x([0-9a-f]+);/gi, (_, n) =>
      String.fromCharCode(parseInt(n, 16))
    );
}

// تنظيف HTML وتحويله إلى نص
function cleanHtml(html) {
  return decodeHtml(
    html
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

// استخراج قائمة الصناديق وروابط صفحاتها تلقائيًا
export function parseFundDirectory(html) {
  const found = new Map();

  const anchors = html.matchAll(
    /<a\b([^>]*)>([\s\S]*?)<\/a>/gi
  );

  for (const match of anchors) {
    const attributes = match[1];
    const content = match[2];

    const hrefMatch = attributes.match(
      /href\s*=\s*["']([^"']+)["']/i
    );

    if (!hrefMatch) continue;

    try {
      const url = new URL(
        decodeHtml(hrefMatch[1]),
        'https://foudalens.com'
      );

      const slugMatch = url.pathname.match(
        /^\/en\/fund\/([^/]+)\/?$/
      );

      if (!slugMatch) continue;

      const slug = decodeURIComponent(slugMatch[1]);

      const name = cleanHtml(
        content.replace(/<img\b[^>]*>/gi, ' ')
      );

      if (!found.has(slug)) {
        found.set(slug, name || slug);
      }
    } catch {
      continue;
    }
  }

  return Object.fromEntries(found);
}

// استخراج سعر الصندوق وتاريخه وعملته
export function parseFund(html) {
  const text = cleanHtml(html);

  const patterns = [
    /([\d,]+(?:\.\d+)?)\s*(EGP|USD|EUR)\s*[\s\S]{0,300}?Unit\s*price\s*\(NAV\)\s*[,·-]?\s*(\d{4}-\d{2}-\d{2})/i,

    /Unit\s*price\s*\(NAV\)\s*[,·-]?\s*(\d{4}-\d{2}-\d{2})[\s\S]{0,300}?([\d,]+(?:\.\d+)?)\s*(EGP|USD|EUR)/i,

    /latest published unit price is\s*([\d,]+(?:\.\d+)?)\s*(EGP|USD|EUR)\s*as of\s*(\d{4}-\d{2}-\d{2})/i,

    /latest published unit price of[\s\S]{1,200}?\bis\s*([\d,]+(?:\.\d+)?)\s*(EGP|USD|EUR)\s*as of\s*(\d{4}-\d{2}-\d{2})/i
  ];

  for (let i = 0; i < patterns.length; i++) {
    const m = text.match(patterns[i]);
    if (!m) continue;

    let priceText;
    let currency;
    let date;

    if (i === 1) {
      date = m[1];
      priceText = m[2];
      currency = m[3];
    } else {
      priceText = m[1];
      currency = m[2];
      date = m[3];
    }

    const price = Number(priceText.replace(/,/g, ''));

    if (
      Number.isFinite(price) &&
      price > 0 &&
      /^\d{4}-\d{2}-\d{2}$/.test(date)
    ) {
      return { price, date, currency };
    }
  }

  return null;
}

// استخراج أسعار الأسهم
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

// تحميل البيانات من الإنترنت
const get = async (url, opt = {}) => {
  const r = await fetch(url, {
    ...opt,
    headers: {
      'user-agent': 'Mozilla/5.0 (floosy-prices; automatic update)',
      ...opt.headers
    },
    signal: AbortSignal.timeout(30000)
  });

  if (!r.ok) {
    throw new Error(`${r.status} ${url}`);
  }

  return r;
};

// تنفيذ مجموعة طلبات بعدد متزامن محدود
async function runConcurrent(items, limit, task) {
  let index = 0;

  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (true) {
        const current = index++;

        if (current >= items.length) break;

        await task(items[current]);
      }
    }
  );

  await Promise.all(workers);
}

// التحديث الرئيسي
export async function update(
  dir = new URL('.', import.meta.url),
  mode = 'all'
) {
  if (!['all', 'stocks', 'funds'].includes(mode)) {
    throw new Error(
      'نوع التحديث غير صحيح. استخدم stocks أو funds أو all.'
    );
  }

  let manualFunds = {};

  if (mode === 'all' || mode === 'funds') {
    try {
      manualFunds = JSON.parse(
        await readFile(new URL('funds.json', dir), 'utf8')
      );
    } catch {
      console.log(
        'funds.json غير موجود، سيتم الاعتماد على القائمة التلقائية.'
      );
    }
  }

  let old = {};

  try {
    old = JSON.parse(
      await readFile(new URL('prices.json', dir), 'utf8')
    );
  } catch {}

  const today = new Date().toLocaleDateString('en-CA', {
    timeZone: 'Africa/Cairo'
  });

  const out = {
    updated: today,
    stocks: old.stocks || {},
    funds: old.funds || {},
    errors: []
  };

  // ==================================
  // تحديث الأسهم فقط عند طلب ذلك
  // ==================================

  if (mode === 'all' || mode === 'stocks') {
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

      for (const [symbol, price] of Object.entries(list)) {
        out.stocks[symbol] = {
          price,
          date: today
        };
      }

      console.log(
        `Stocks updated: ${Object.keys(list).length}`
      );
    } catch (e) {
      out.errors.push('stocks: ' + e.message);
    }
  }

  // ==================================
  // تحديث الصناديق فقط عند طلب ذلك
  // ==================================

  if (mode === 'all' || mode === 'funds') {
    let discoveredFunds = {};

    try {
      const response = await get(
        'https://foudalens.com/en/funds'
      );

      const html = await response.text();

      discoveredFunds = parseFundDirectory(html);

      if (Object.keys(discoveredFunds).length < 50) {
        throw new Error(
          `عدد الصناديق المكتشفة قليل: ${Object.keys(discoveredFunds).length}`
        );
      }

      console.log(
        `Discovered funds: ${Object.keys(discoveredFunds).length}`
      );
    } catch (e) {
      out.errors.push('fund discovery: ' + e.message);

      console.log(
        'سيتم استخدام قائمة الصناديق اليدوية كبديل.'
      );

      discoveredFunds = Object.fromEntries(
        Object.entries(manualFunds).map(
          ([name, slug]) => [slug, name]
        )
      );
    }

    const oldNamesBySlug = {};

    for (const [name, slug] of Object.entries(manualFunds)) {
      oldNamesBySlug[slug] = name;
    }

    const fundEntries = Object.entries(discoveredFunds);

    let successfulFunds = 0;

    await runConcurrent(
      fundEntries,
      8,
      async ([slug, discoveredName]) => {
        try {
          const response = await get(
            `https://foudalens.com/en/fund/${encodeURIComponent(slug)}`
          );

          const html = await response.text();
          const found = parseFund(html);

          if (!found) {
            throw new Error(
              'لم أتمكن من استخراج السعر والتاريخ'
            );
          }

          let name = oldNamesBySlug[slug] || discoveredName;

          if (
            out.funds[name] &&
            !oldNamesBySlug[slug]
          ) {
            name = `${name} (${slug})`;
          }

          out.funds[name] = found;
          successfulFunds++;

          console.log(
            `Fund updated: ${name} = ${found.price} ${found.currency} (${found.date})`
          );
        } catch (e) {
          out.errors.push(
            `${discoveredName} (${slug}): ${e.message}`
          );
        }
      }
    );

    console.log(
      `Funds updated: ${successfulFunds}/${fundEntries.length}`
    );
  }

  // ==================================
  // حفظ النتائج
  // ==================================

  await writeFile(
    new URL('prices.json', dir),
    JSON.stringify(out, null, 1)
  );

  console.log(
    `Finished: mode=${mode}, stocks=${Object.keys(out.stocks).length}, funds=${Object.keys(out.funds).length}, errors=${out.errors.length}`
  );

  return out;
}

// تشغيل الملف مباشرة
if (
  process.argv[1] &&
  import.meta.url.endsWith(
    process.argv[1].replace(/\\/g, '/').split('/').pop()
  )
) {
  const mode = process.argv[2] || 'all';

  const out = await update(
    new URL('.', import.meta.url),
    mode
  );

  if (out.errors.length) {
    console.error(out.errors.join('\n'));
  }

  if (out.errors.length) {
    process.exitCode = 1;
  }
}
