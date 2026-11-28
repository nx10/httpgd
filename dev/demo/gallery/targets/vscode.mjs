// VS Code desktop with the R extension (REditorSupport vscode-R). Its
// httpgd backend starts hgd() in the R terminal and shows the plots in its
// own plot viewer, a webview beside the editor, fed by httpgd's API.

import fs from 'node:fs';
import path from 'node:path';
import { PLOT, log, until, sleep, writeFiles, sh, readJson } from '../common.mjs';
import { launch, command, clearNotifications } from '../electron.mjs';

export const label = 'VS Code';
export const how = 'The R extension with r.plot.backend set to "httpgd": its plot viewer beside the editor, drawn by httpgd.';

export function versions() {
  // installed as <publisher>.<name>-<version>
  const ext = (id) => {
    const dir = fs.readdirSync('/opt/vscode-ext').find((d) => d.startsWith(`${id}-`) && /^\d/.test(d.slice(id.length + 1)));
    return readJson(`/opt/vscode-ext/${dir}/package.json`).version;
  };
  return {
    'VS Code': sh('code --version --no-sandbox --user-data-dir /tmp/vscode-version').split('\n')[0],
    'R extension (REditorSupport.r)': ext('reditorsupport.r'),
    'R syntax extension (REditorSupport.r-syntax)': ext('reditorsupport.r-syntax'),
  };
}

export async function shoot(ctx) {
  const { work } = ctx;
  const ws = path.join(work, 'project');
  writeFiles(ws, { 'plot.R': `library(ggplot2)\n\n${PLOT}\n` });
  const page = await launch(ctx, {
    exe: '/usr/share/code/code',
    userData: path.join(work, 'user'),
    args: ['--extensions-dir=/opt/vscode-ext', ws, path.join(ws, 'plot.R')],
    settings: {
      'workbench.colorTheme': 'Default Light Modern',
      'workbench.startupEditor': 'none',
      'workbench.tips.enabled': false,
      'workbench.secondarySideBar.defaultVisibility': 'hidden',
      'workbench.activityBar.location': 'default',
      'window.titleBarStyle': 'custom',
      'window.commandCenter': false,
      'window.restoreWindows': 'none',
      'chat.disableAIFeatures': true,
      'security.workspace.trust.enabled': false,
      'telemetry.telemetryLevel': 'off',
      'update.mode': 'none',
      'extensions.autoUpdate': false,
      'extensions.autoCheckUpdates': false,
      'extensions.ignoreRecommendations': true,
      'editor.fontFamily': 'JetBrains Mono',
      'editor.fontSize': 14,
      'editor.minimap.enabled': false,
      'terminal.integrated.fontFamily': 'JetBrains Mono',
      'terminal.integrated.fontSize': 13,
      'terminal.integrated.gpuAcceleration': 'off',
      'r.rterm.linux': '/usr/local/bin/R',
      'r.rterm.option': ['--no-save', '--no-restore', '--quiet'],
      'r.lsp.enabled': false,
      'r.lsp.promptToInstall': false,
      'r.plot.backend': 'httpgd',
      'r.sessionWatcher': true,
    },
  });
  const line = (text) => page.locator('.monaco-editor .view-line', { hasText: text });
  await line('geom_point').waitFor({ timeout: 60000 });
  log('editor shows plot.R');
  await page.keyboard.press('Control+B'); // the file explorer makes room
  await command(page, 'R: Create R terminal');
  // the session watcher attaches once R has started
  await until('R session attached', () => page.locator('.statusbar-item', { hasText: /^R \d+\.\d+\.\d+: \d+$/ }).count(), 60000).catch(async (e) => {
    const items = await page.locator('.statusbar-item').allTextContents();
    throw new Error(`${e.message}; status bar: ${items.join(' | ')}`);
  });
  log('R attached');
  const terminal = () => page.locator('.terminal-wrapper .xterm-rows').innerText();
  const prompted = async (code) => {
    const rows = (await terminal()).split('\n').map((l) => l.trimEnd()).filter(Boolean);
    return rows.some((l) => l.includes(code)) && rows.at(-1) === '>';
  };
  // One statement at a time, as a person would (Ctrl+Enter runs the
  // statement at the cursor), so the terminal shows each with its prompt.
  await until('R prompt', () => prompted('Connected to VS Code'));
  await line('library(ggplot2)').click();
  await page.keyboard.press('Control+Enter');
  await until('library(ggplot2) run', () => prompted('library(ggplot2)'));
  await line('ggplot(mpg').click();
  await page.keyboard.press('Control+Enter');
  await until('ggplot run', () => prompted('geom_point'));
  // vscode-R's viewer inlines the SVG that httpgd renders for its size
  let state;
  await until('plot in the R Plot viewer', async () => {
    for (const f of page.frames()) {
      state = await f
        .evaluate(() => {
          const box = document.querySelector('#largePlot');
          const svg = box?.querySelector('svg.httpgd');
          if (!svg) return null;
          const area = [box.clientWidth, box.clientHeight];
          const size = [Number(svg.getAttribute('width')), Number(svg.getAttribute('height'))];
          return { area, size, points: svg.querySelectorAll('circle').length };
        })
        .catch(() => null);
      if (state) {
        const fits = state.size.every((v, i) => Math.abs(v - state.area[i]) <= 2);
        return state.size[0] >= 300 && state.size[1] >= 200 && fits && state.points > 200;
      }
    }
    return false;
  }, 60000).catch((e) => {
    throw new Error(`${e.message}; viewer state ${JSON.stringify(state)}`);
  });
  log(`plot viewer ${JSON.stringify(state)}`);
  await page.mouse.move(400, 400);
  await clearNotifications(page);
  await sleep(500);
  await ctx.screenshot(page);
  return {};
}
