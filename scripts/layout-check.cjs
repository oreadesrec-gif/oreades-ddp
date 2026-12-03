const { chromium, devices } = require('playwright');
const S = __dirname;
(async () => {
  const b = await chromium.launch();
  for (const [name, opts] of [['phone', devices['iPhone 14']], ['small-phone', devices['iPhone SE']], ['tablet', { viewport: { width: 1000, height: 800 } }], ['desktop', { viewport: { width: 1440, height: 900 } }]]) {
    const p = await (await b.newContext({ ...opts, serviceWorkers: 'block' })).newPage();
    await p.addInitScript(() => localStorage.setItem('ddp-pocket-producer', 'x'));
    await p.goto('http://localhost:4173/');
    await p.locator('input[type=file]').first().setInputFiles(S + '/fx/demo-ddp.zip');
    await p.waitForSelector('.nums', { timeout: 60000 });
    const r = await p.evaluate(() => { const w = (q) => Math.round(document.querySelector(q).getBoundingClientRect().width); return { vw: innerWidth, timeline: w('.w-timeline'), tracks: w('.tracklist'), left: w('.tool-left'), right: w('.tool-right'), overflowX: document.documentElement.scrollWidth > innerWidth + 1 }; });
    console.log(name, JSON.stringify(r));
    if (name === 'phone') { await p.evaluate(() => scrollTo(0, 900)); await p.waitForTimeout(500); await p.screenshot({ path: S + '/ph-phone.png' }); }
    await p.close();
  }
  await b.close();
})();
