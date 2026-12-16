const { chromium } = require('playwright');
(async () => {
  const [group, base, ilvl, out] = process.argv.slice(2);
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
  await p.goto('https://www.craftofexile.com/?game=poe2', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await p.waitForTimeout(6000);
  await p.click(`text="${group}"`); await p.waitForTimeout(1500);
  if (!base) { const t = await p.evaluate(() => document.body.innerText); console.log(t.split('Choose a base')[1]?.slice(0, 600)); await b.close(); return; }
  await p.click(`text="${base}" >> nth=0`); await p.waitForTimeout(1500);
  await p.fill('#poecILvlInput', ilvl); await p.press('#poecILvlInput', 'Enter'); await p.waitForTimeout(2500);
  require('fs').writeFileSync(out, await p.evaluate(() => document.body.innerText));
  await b.close();
})();
