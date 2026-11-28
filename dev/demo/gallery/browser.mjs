// Web IDEs (RStudio Server, JupyterLab): the server runs in the container,
// Chromium shows it at the tile size.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { WIDTH, HEIGHT, DPR, until } from './common.mjs';

// Opens url in Chromium; closing ctx closes the browser, then what ctx
// closed before.
export async function openPage(ctx, url) {
  const browser = await chromium.launch({
    // headed in the X server: some IDEs turn away "HeadlessChrome"
    headless: false,
    args: ['--force-color-profile=srgb', '--disable-lcd-text', '--hide-scrollbars', '--window-position=0,0'],
  });
  const context = await browser.newContext({
    viewport: { width: WIDTH, height: HEIGHT },
    deviceScaleFactor: DPR,
    colorScheme: 'light',
    locale: 'en-US',
    timezoneId: 'UTC',
  });
  const before = ctx.close;
  ctx.close = async () => {
    await browser.close();
    await before?.();
  };
  const page = await context.newPage();
  ctx.page = page;
  await page.goto(url);
  return page;
}

// Starts a server process; stop() ends it and its children.
export function serve(cmd, args, { log, env = {}, cwd } = {}) {
  const out = fs.openSync(log, 'w');
  const proc = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', out, out], detached: true });
  let exited = false;
  proc.on('exit', () => (exited = true));
  return {
    proc,
    get exited() {
      return exited;
    },
    async stop() {
      if (exited) return;
      try {
        process.kill(-proc.pid, 'SIGTERM');
      } catch {}
      await until('server exit', () => exited, 10000).catch(() => {
        try {
          process.kill(-proc.pid, 'SIGKILL');
        } catch {}
      });
    },
  };
}

// Waits until url answers.
export async function reachable(url, ms = 60000) {
  await until(`${url} answering`, async () => {
    const r = await fetch(url, { redirect: 'manual' });
    return r.status < 500;
  }, ms);
}
