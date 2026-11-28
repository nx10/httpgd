// Positron with its bundled R support (ark). Positron has its own Plots pane;
// hgd() makes httpgd the active device instead, and hgd_view() opens the
// viewer through options(viewer), which Positron shows in its Viewer pane.

import path from 'node:path';
import fs from 'node:fs';
import { PLOT, WIDTH, log, sleep, writeFiles, expectViewer, readJson } from '../common.mjs';
import { launch, clearNotifications, dragEdge } from '../electron.mjs';

export const label = 'Positron';
export const how = "hgd() and hgd_view(): httpgd's viewer in the Viewer pane.";

export function versions() {
  const p = readJson('/usr/share/positron/resources/app/product.json');
  const ark = '/usr/share/positron/resources/app/extensions/positron-r/resources/ark/VERSION';
  return {
    Positron: `${p.positronVersion}-${p.positronBuildNumber}`,
    ark: fs.readFileSync(ark, 'utf8').trim(),
  };
}

const CODE = `library(httpgd)\nlibrary(ggplot2)\n\nhgd()\nhgd_view()\n\n${PLOT}\n`;

export async function shoot(ctx) {
  const { work, png } = ctx;
  const ws = path.join(work, 'project');
  writeFiles(ws, { 'plot.R': CODE });
  const { app, page } = await launch({
    exe: '/usr/share/positron/positron',
    userData: path.join(work, 'user'),
    args: [`--extensions-dir=${path.join(work, 'ext')}`, ws, path.join(ws, 'plot.R')],
    settings: {
      'workbench.startupEditor': 'none',
      'workbench.tips.enabled': false,
      'window.restoreWindows': 'none',
      'security.workspace.trust.enabled': false,
      'telemetry.telemetryLevel': 'off',
      'update.mode': 'none',
      'extensions.autoUpdate': false,
      'extensions.autoCheckUpdates': false,
      'extensions.ignoreRecommendations': true,
      'chat.disableAIFeatures': true,
      'editor.fontFamily': 'JetBrains Mono',
      'editor.fontSize': 14,
      'editor.minimap.enabled': false,
      'console.fontFamily': 'JetBrains Mono',
      'positron.r.interpreters.default': '/usr/local/bin/R',
    },
  });
  ctx.page = page;
  ctx.close = () => app.close();
  await page.locator('.monaco-editor .view-line', { hasText: 'geom_point' }).waitFor({ timeout: 60000 });
  log('editor shows plot.R');
  // R starts by itself for a folder with R files
  await page.locator('.positron-console', { hasText: "Type 'q()' to quit R." }).waitFor({ timeout: 120000 });
  log('R console ready');
  await sleep(2000);
  await clearNotifications(page);
  await page.keyboard.press('Control+B'); // the file explorer makes room
  await page.locator('.monaco-editor .view-line', { hasText: 'geom_point' }).click();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Control+Enter');
  await page.keyboard.press('Control+End');
  // hgd_view() opens the Viewer in the secondary side bar; it gets half
  // the window
  await page.locator('.part.auxiliarybar').waitFor({ timeout: 60000 });
  await sleep(1000);
  await dragEdge(page, '.part.auxiliarybar', Math.round(WIDTH * 0.47));
  await page.mouse.move(300, 600);
  await expectViewer('Positron', () => page.frames());
  await clearNotifications(page);
  await page.screenshot({ path: png });
  return {};
}
