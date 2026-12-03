// Contrast audit: every visible text must reach 4.5:1 against what is behind it and be 11 px or larger.
// Runs against the build served with PHP on an empty data folder: (cd dist && php -S 127.0.0.1:4180).
// Text drawn on canvases (timeline, meters) is not covered: check it on the screenshots.
const { chromium, devices } = require('playwright');
const path = require('path');
const U = process.env.DDP_URL || 'http://127.0.0.1:4180/';
const FIXTURE = process.env.DDP_FIXTURE || path.join(__dirname, '..', 'out', 'demo-ddp.zip');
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
  let failures = 0;
  const report = async (label, page) => { const out = await page.evaluate(audit); if (out.length) failures += out.length; console.log(label, out.length ? out : 'ok'); };
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })).newPage();
  await p.goto(U); await p.waitForSelector('text=Create producer access');
  await report('sign-in', p);
  await p.locator('input[type=password]').nth(0).fill('studio-pass-123'); await p.locator('input[type=password]').nth(1).fill('studio-pass-123');
  await p.getByRole('button', { name: 'Create access' }).click(); await p.waitForSelector('.dash');
  await p.locator('input[type=file]').first().setInputFiles(FIXTURE);
  await p.waitForSelector('.mx-nums', { timeout: 60000 });
  await p.getByRole('button', { name: 'Share', exact: true }).click();
  await report('share sheet', p);
  await p.getByRole('button', { name: 'Upload and create link' }).click();
  await p.waitForSelector('.linkbox input', { timeout: 120000 });
  const link = await p.locator('.linkbox input').inputValue();
  await p.getByRole('button', { name: 'Close' }).click(); await p.waitForTimeout(1500);
  await report('producer dark', p);
  for (let i = 0; i < await p.locator('.tabs2-row button').count(); i++) {
    await p.locator('.tabs2-row button').nth(i).click(); await p.waitForTimeout(700);
    await report('producer tab ' + (await p.locator('.tabs2-row button').nth(i).textContent()), p);
  }
  await p.keyboard.press('?'); await p.waitForTimeout(300); await report('shortcuts', p); await p.keyboard.press('Escape');
  await p.getByRole('button', { name: /^Look:/ }).click(); await p.waitForTimeout(800);
  await report('producer light', p);
  await p.getByRole('button', { name: /^Look:/ }).click();
  await p.getByRole('button', { name: 'Albums' }).click(); await p.waitForSelector('.album-card');
  await report('albums dark', p);
  for (const [name, opts] of [['artist', { viewport: { width: 1440, height: 900 } }], ['phone', devices['iPhone 14']]]) {
    const q = await (await b.newContext({ ...opts, serviceWorkers: 'block' })).newPage();
    await q.goto(link); await q.waitForSelector('.ln', { timeout: 60000 }); await q.waitForTimeout(1500);
    await report(name + ' dark', q);
    // A comment on the timeline, its card, then the approval sheet
    await q.locator('.wave-canvas').scrollIntoViewIfNeeded();
    await q.locator('.wave-comment').click();
    const box = await q.locator('.wave-canvas').boundingBox();
    await q.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.7); await q.waitForSelector('.wave-note');
    await q.locator('.wave-note textarea').fill('A comment to check colours');
    await q.waitForTimeout(500); // let the button finish changing colour
    await report(name + ' comment form', q);
    await q.getByRole('button', { name: 'Add comment' }).click(); await q.locator('.wave-comment').click();
    await q.locator('.wave-pin').first().click(); await q.waitForSelector('.pin-card');
    await report(name + ' comment card', q);
    await q.keyboard.press('Escape');
    await q.getByRole('button', { name: 'Approve or comment' }).click(); await q.waitForSelector('.slip.drawer'); await q.waitForTimeout(400);
    await report(name + ' approval sheet', q);
    await q.getByRole('button', { name: 'Close approval' }).click();
    await q.getByRole('button', { name: /^Look:/ }).click(); await q.waitForTimeout(1000);
    await report(name + ' light', q);
    await q.getByRole('button', { name: 'Approve or comment' }).click(); await q.waitForSelector('.slip.drawer'); await q.waitForTimeout(400);
    await report(name + ' approval sheet light', q);
    await q.close();
  }
  await b.close();
  console.log(failures ? `${failures} text(s) below the bar` : 'All visible text passes');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
