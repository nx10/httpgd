// Composes the screenshots into one image: tiles of the same size, a small
// label above each, on the navy of the logo. Rendered by Chromium, so the
// labels use the image's fonts.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { WIDTH, HEIGHT } from './common.mjs';

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// tiles: [{ label, file }] with files in out. Writes grid.png (2x) and
// grid-small.png (1x) and returns the browser version.
export async function composeGrid(out, tiles) {
  const tile = { w: WIDTH / 2, h: HEIGHT / 2 };
  // one row of up to three
  const cols = Math.min(tiles.length, 3);
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><style>
  * { margin: 0; box-sizing: border-box; }
  body { background: #11223d; font-family: Inter, sans-serif; width: max-content; }
  main { display: grid; grid-template-columns: repeat(${cols}, ${tile.w}px); gap: 28px 32px; padding: 32px 36px 36px; }
  figure { display: flex; flex-direction: column; gap: 10px; }
  figcaption { color: #dbe2e3; font-size: 15px; font-weight: 600; letter-spacing: 0.01em; padding-left: 2px; }
  img { display: block; width: ${tile.w}px; height: ${tile.h}px; border-radius: 8px;
        box-shadow: 0 0 0 1px rgb(255 255 255 / 0.08), 0 10px 28px rgb(0 0 0 / 0.35); }
</style></head><body><main>
${tiles.map((t) => `<figure><figcaption>${esc(t.label)}</figcaption><img src="${esc(t.file)}" alt="${esc(t.label)}"></figure>`).join('\n')}
</main></body></html>`;
  const page = path.join(out, '.grid.html');
  fs.writeFileSync(page, html);
  const browser = await chromium.launch({ args: ['--force-color-profile=srgb', '--disable-lcd-text', '--font-render-hinting=none'] });
  try {
    for (const [name, dpr] of [['grid.png', 2], ['grid-small.png', 1]]) {
      const context = await browser.newContext({ viewport: { width: 400, height: 300 }, deviceScaleFactor: dpr });
      const p = await context.newPage();
      await p.goto(pathToFileURL(page).href);
      await p.evaluate(() => document.fonts.ready);
      const ok = await p.evaluate(() => [...document.images].every((i) => i.complete && i.naturalWidth > 0));
      if (!ok) throw new Error('grid: a screenshot did not load');
      await p.locator('body').screenshot({ path: path.join(out, name) });
      await context.close();
    }
    return browser.version();
  } finally {
    await browser.close();
    fs.rmSync(page, { force: true });
  }
}
