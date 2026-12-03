const { chromium, devices } = require('playwright');
const S = __dirname;
(async () => {
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  for (const [name, opts] of [['desktop', { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }], ['laptop', { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 }], ['big', { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 }], ['mac', { viewport: { width: 1440, height: 800 }, deviceScaleFactor: 1 }], ['tablet', { viewport: { width: 1000, height: 800 }, deviceScaleFactor: 1 }], ['phone', devices['iPhone 14']]]) {
    const p = await (await b.newContext({ ...opts, serviceWorkers: 'block' })).newPage();
    const logs = []; p.on('pageerror', (e) => logs.push(e.message));
    await p.addInitScript(() => localStorage.setItem('ddp-pocket-producer', 'x'));
    await p.goto('http://localhost:4173/');
    await p.locator('input[type=file]').first().setInputFiles(S + '/fx/demo-ddp.zip');
    await p.waitForSelector('.nums', { timeout: 60000 });
    await p.locator('.ln').nth(2).click(); await p.waitForTimeout(3000);
    await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(300);
    await p.screenshot({ path: `${S}/cols-${name}.png` });
    await p.evaluate(() => scrollTo(0, 100000)); await p.waitForTimeout(700);
    const r = await p.evaluate(() => { const q = (s) => document.querySelector(s); const rect = (s) => { const e = q(s).getBoundingClientRect(); return [Math.round(e.top), Math.round(e.height)]; };
      const l = q('.tool-left'), rr = q('.tool-right');
      return { vh: innerHeight, tl: rect('.w-timeline'), left: rect('.tool-left'), right: rect('.tool-right'), leftScrolls: l.scrollHeight > l.clientHeight + 1, rightScrolls: rr.scrollHeight > rr.clientHeight + 1, transportTop: Math.round(q('.transport').getBoundingClientRect().top), faces: Math.round(q('.vu-faces').getBoundingClientRect().height) }; });
    console.log(name, JSON.stringify(r), 'LOGS', logs);
    await p.screenshot({ path: `${S}/cols-${name}-scrolled.png` });
    await p.close();
  }
  await b.close();
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
