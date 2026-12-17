// Genera anuncio-salvere.png a partir de anuncio-salvere.html (1080x1350, alta resolución)
// Uso: node publicidad/render.js
const { chromium } = require('playwright');
const path = require('path');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1080, height: 1350 }, deviceScaleFactor: 2 });
  await p.goto('file://' + path.join(__dirname, 'anuncio-salvere.html'));
  await p.waitForLoadState('networkidle');
  await p.evaluate(() => document.fonts.ready);
  await p.waitForTimeout(400);
  await p.locator('.poster').screenshot({ path: path.join(__dirname, 'anuncio-salvere.png') });
  await b.close();
})();
