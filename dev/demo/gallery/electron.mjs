// VS Code and Positron are Electron apps with the same workbench, driven
// with Playwright's Electron support.

import fs from 'node:fs';
import path from 'node:path';
import { _electron } from 'playwright';
import { WIDTH, HEIGHT, DPR, log, until, sleep } from './common.mjs';

// Starts the app; closing ctx closes it.
export async function launch(ctx, { exe, userData, args = [], settings, env = {} }) {
  fs.mkdirSync(path.join(userData, 'User'), { recursive: true });
  fs.writeFileSync(path.join(userData, 'User', 'settings.json'), JSON.stringify(settings, null, 2));
  const app = await _electron.launch({
    executablePath: exe,
    args: [
      '--no-sandbox',
      '--disable-gpu',
      '--disable-gpu-sandbox',
      `--force-device-scale-factor=${DPR}`,
      '--force-color-profile=srgb',
      '--disable-lcd-text',
      '--disable-workspace-trust',
      '--skip-welcome',
      '--skip-release-notes',
      '--disable-telemetry',
      '--disable-updates',
      '--password-store=basic',
      `--user-data-dir=${userData}`,
      ...args,
    ],
    env: { ...process.env, DONT_PROMPT_WSL_INSTALL: '1', ...env },
    timeout: 120000,
  });
  ctx.close = () => app.close();
  // A target that timed out meanwhile has already been closed.
  if (ctx.signal.aborted) {
    await app.close();
    ctx.signal.throwIfAborted();
  }
  const page = await app.firstWindow({ timeout: 120000 });
  ctx.page = page;
  await page.waitForSelector('.monaco-workbench', { timeout: 120000 });
  await app.evaluate(
    ({ BrowserWindow }, [w, h]) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.unmaximize();
      win.setContentSize(w, h);
      win.setPosition(0, 0);
    },
    [WIDTH, HEIGHT],
  );
  await until('window size', async () => {
    const s = await page.evaluate(() => [window.innerWidth, window.innerHeight]);
    return s[0] === WIDTH && s[1] === HEIGHT;
  });
  log('window up');
  return page;
}

// Runs a workbench command by its title in the command palette.
export async function command(page, title) {
  await page.keyboard.press('Control+Shift+P');
  const input = page.locator('.quick-input-widget input');
  await input.waitFor();
  await input.fill(`>${title}`);
  const row = page.locator('.quick-input-list .monaco-list-row', { hasText: title }).first();
  await row.waitFor({ timeout: 15000 });
  await sleep(200);
  await input.press('Enter');
  await page.locator('.quick-input-widget').waitFor({ state: 'hidden' });
}

// Closes notification toasts, so they are not in the shot.
export async function clearNotifications(page) {
  for (const b of await page.locator('.notification-toast .codicon-notifications-clear, .notification-toast .codicon-close').all()) {
    await b.click().catch(() => {});
  }
  await page.locator('.notifications-toasts .notification-toast').first().waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
}

// Drags the left edge of a workbench part (by its sash) to x.
export async function dragEdge(page, part, x) {
  const box = await page.locator(part).boundingBox();
  if (!box) throw new Error(`${part} not shown`);
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x, y);
  await page.mouse.down();
  await page.mouse.move((box.x + x) / 2, y, { steps: 5 });
  await page.mouse.move(x, y, { steps: 5 });
  await page.mouse.up();
  await until(`${part} resized`, async () => Math.abs((await page.locator(part).boundingBox()).x - x) < 8, 5000);
}
