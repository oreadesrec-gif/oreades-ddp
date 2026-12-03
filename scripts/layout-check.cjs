// Layout check on six screen sizes, against a static preview of the build (npx vite preview --port 4173).
// Prints what could go wrong: page errors, a timeline bar that overflows, tool panels that have to scroll,
// a track list squeezed to nothing. Screenshots go to out/.
const { chromium, devices } = require('playwright');
const path = require('path'), fs = require('fs');
const URL0 = process.env.DDP_URL || 'http://localhost:4173/';
const FIXTURE = process.env.DDP_FIXTURE || path.join(__dirname, '..', 'out', 'demo-ddp.zip');
const OUT = path.join(__dirname, '..', 'out');
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  let bad = 0;
  for (const [name, opts] of [['desktop', { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }], ['laptop', { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 }],
    ['big', { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 }], ['mac', { viewport: { width: 1440, height: 800 }, deviceScaleFactor: 1 }],
    ['tablet', { viewport: { width: 1000, height: 800 }, deviceScaleFactor: 1 }], ['phone', devices['iPhone 14']]]) {
    const p = await (await b.newContext({ ...opts, serviceWorkers: 'block' })).newPage();
    const logs = []; p.on('pageerror', (e) => logs.push(e.message));
    await p.addInitScript(() => localStorage.setItem('ddp-pocket-producer', 'x'));
    await p.goto(URL0);
    await p.locator('input[type=file]').first().setInputFiles(FIXTURE);
    await p.waitForSelector('.mx-nums', { timeout: 60000 });
    await p.locator('.ln').nth(2).click(); await p.waitForTimeout(2500);
    await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(300);
    await p.screenshot({ path: path.join(OUT, `layout-${name}.png`) });
    const top = await p.evaluate(() => { const bar = document.querySelector('.wave-bar'); return { barOverflow: bar.scrollWidth - bar.clientWidth, pageOverflow: document.documentElement.scrollWidth - innerWidth }; });
    await p.evaluate(() => scrollTo(0, 100000)); await p.waitForTimeout(700);
    const r = await p.evaluate(() => {
      const q = (s) => document.querySelector(s), rect = (s) => { const e = q(s).getBoundingClientRect(); return [Math.round(e.top), Math.round(e.height)]; };
      const l = q('.tool-left'), rr = q('.tool-right');
      return { vh: innerHeight, timeline: rect('.w-timeline'), folded: !!q('.wave.is-mini'), left: rect('.tool-left'), right: rect('.tool-right'),
        leftScrolls: l.scrollHeight > l.clientHeight + 1, rightScrolls: rr.scrollHeight > rr.clientHeight + 1,
        transport: rect('.transport'), meters: Math.round(q('.lvl-bars').getBoundingClientRect().height), trackListWidth: Math.round(q('.liner').getBoundingClientRect().width) };
    });
    await p.screenshot({ path: path.join(OUT, `layout-${name}-scrolled.png`) });
    const problems = [...logs, top.barOverflow > 1 ? 'timeline bar overflows' : '', top.pageOverflow > 1 ? 'page scrolls sideways' : '', r.leftScrolls || r.rightScrolls ? 'a tool panel scrolls' : '', r.trackListWidth < 240 ? 'track list too narrow' : ''].filter(Boolean);
    if (problems.length) bad++;
    console.log(name, JSON.stringify({ ...top, ...r }), problems.length ? 'PROBLEMS: ' + problems.join('; ') : 'ok');
    await p.close();
  }
  await b.close();
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
