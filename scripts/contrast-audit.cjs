const { chromium, devices } = require('playwright');
const S = __dirname, U = 'http://127.0.0.1:4180/';
const audit = () => {
  const parse = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (m) { const p = m[1].split(/[ ,/]+/).map(Number); return [p[0], p[1], p[2], p[3] === undefined ? 1 : p[3]]; }
    const s = c.match(/color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)/); if (s) return [s[1] * 255, s[2] * 255, s[3] * 255, s[4] === undefined ? 1 : +s[4]]; return [0, 0, 0, 0]; };
  const over = (f, b) => [0, 1, 2].map((i) => f[i] * f[3] + b[i] * (1 - f[3]));
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const bgOf = (el) => { const chain = []; for (let e = el; e; e = e.parentElement) chain.push(e);
    let bg = parse(getComputedStyle(document.documentElement).getPropertyValue('--bg').trim().replace(/^#(..)(..)(..)$/, (_, r, g, b) => `rgb(${parseInt(r, 16)},${parseInt(g, 16)},${parseInt(b, 16)})`)).slice(0, 3);
    for (const e of chain.reverse()) { const c = parse(getComputedStyle(e).backgroundColor); if (c[3] > 0) bg = over(c, bg); } return bg; };
  const out = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n.textContent.trim(); const el = n.parentElement;
    if (!t || !el || seen.has(el)) continue; seen.add(el);
    const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
    if (r.width === 0 || cs.visibility === 'hidden' || el.closest('[disabled], .busy')) continue;
    let op = 1; for (let e = el; e; e = e.parentElement) op *= +getComputedStyle(e).opacity;
    if (op < 0.05) continue;
    const fg0 = parse(cs.color); if (cs.webkitTextFillColor && cs.backgroundClip === 'text') continue;
    const bg = bgOf(el), fg = over([fg0[0], fg0[1], fg0[2], fg0[3] * op], bg);
    const a = lum(fg), b = lum(bg), ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), size = parseFloat(cs.fontSize);
    if (ratio < 4.5 || size < 11) out.push(`${ratio.toFixed(1)}:1 ${size}px <${el.className || el.tagName.toLowerCase()}> "${t.slice(0, 28)}"`);
  }
  return [...new Set(out)];
};
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  const p = await ctx.newPage();
  await p.goto(U); await p.waitForSelector('text=Create producer access');
  console.log('login', await p.evaluate(audit));
  await p.locator('input[type=password]').nth(0).fill('studio-pass-123'); await p.locator('input[type=password]').nth(1).fill('studio-pass-123');
  await p.getByRole('button', { name: 'Create access' }).click(); await p.waitForSelector('.dash');
  await p.locator('input[type=file]').first().setInputFiles(S + '/fx/demo-ddp.zip');
  await p.waitForSelector('.readout.hero', { timeout: 60000 });
  await p.getByRole('button', { name: 'Share', exact: true }).click();
  await p.getByRole('button', { name: 'Upload and create link' }).click();
  await p.waitForSelector('.linkbox input', { timeout: 120000 });
  const link = await p.locator('.linkbox input').inputValue();
  await p.getByRole('button', { name: 'Close' }).click();
  for (const d of await p.locator('details').all()) await d.evaluate((e) => { e.open = true; });
  await p.waitForTimeout(2500);
  console.log('producer dark', await p.evaluate(audit));
  await p.getByRole('button', { name: 'Albums' }).click(); await p.waitForSelector('.album-card');
  console.log('albums dark', await p.evaluate(audit));
  for (const [name, opts] of [['artist', { viewport: { width: 1440, height: 900 } }], ['phone', devices['iPhone 14']]]) {
    const q = await (await b.newContext({ ...opts, serviceWorkers: 'block' })).newPage();
    await q.goto(link); await q.waitForSelector('.ln', { timeout: 60000 });
    for (const d of await q.locator('details').all()) await d.evaluate((e) => { e.open = true; });
    await q.waitForTimeout(2500);
    console.log(name, 'dark', await q.evaluate(audit));
    await q.getByRole('button', { name: /^Look:/ }).click(); await q.waitForTimeout(1200);
    console.log(name, 'light', await q.evaluate(audit));
    if (name === 'artist') { await q.screenshot({ path: S + '/v17-light.png' }); await q.getByRole('button', { name: /^Look:/ }).click(); await q.waitForTimeout(600); await q.locator('.ln').nth(1).click(); await q.waitForTimeout(2500); await q.screenshot({ path: S + '/v17-dark.png' }); await q.evaluate(() => scrollTo(0, 800)); await q.waitForTimeout(500); await q.screenshot({ path: S + '/v17-dark2.png' }); }
  }
  await b.close();
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
