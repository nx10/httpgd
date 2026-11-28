// Web IDEs (RStudio Server, JupyterLab): the server runs in the container,
// Chromium shows it at the tile size.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { WIDTH, HEIGHT, DPR, until, sleep } from './common.mjs';

// Opens url in Chromium; closing ctx closes the browser, then what ctx
// closed before.
export async function openPage(ctx, url) {
  const browser = await chromium.launch({
    // headed in the X server: some IDEs turn away "HeadlessChrome"
    headless: false,
    args: ['--force-color-profile=srgb', '--disable-lcd-text', '--hide-scrollbars', '--window-position=0,0'],
  });
  const before = ctx.close;
  ctx.close = async () => {
    await browser.close();
    await before?.();
  };
  // A target that timed out meanwhile has already been closed.
  if (ctx.signal.aborted) {
    await browser.close();
    ctx.signal.throwIfAborted();
  }
  const context = await browser.newContext({
    viewport: { width: WIDTH, height: HEIGHT },
    deviceScaleFactor: DPR,
    colorScheme: 'light',
    locale: 'en-US',
    timezoneId: 'UTC',
  });
  const page = await context.newPage();
  ctx.page = page;
  await page.goto(url);
  return page;
}

// Starts a server process; closing ctx (or stop()) ends it and its
// children. A process that fails to start or exits early fails reachable()
// instead of the run.
export function serve(ctx, cmd, args, { log, env = {}, cwd } = {}) {
  ctx.signal.throwIfAborted();
  const out = fs.openSync(log, 'w');
  let proc;
  try {
    proc = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', out, out], detached: true });
  } finally {
    fs.closeSync(out);
  }
  let exited = false;
  let error = null;
  proc.on('exit', (code, signal) => {
    exited = true;
    error ??= new Error(`${cmd} exited (code ${code}, signal ${signal}); see ${log}`);
  });
  proc.on('error', (e) => {
    exited = true;
    error ??= new Error(`${cmd}: ${e.message}`);
  });
  const server = {
    get error() {
      return error;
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
  ctx.close = () => server.stop();
  return server;
}

// Waits until server answers at url.
export async function reachable(server, url, ms = 60000) {
  const end = Date.now() + ms;
  for (;;) {
    if (server.error) throw server.error;
    try {
      if ((await fetch(url, { redirect: 'manual' })).status < 500) return;
    } catch {}
    if (Date.now() > end) throw new Error(`timed out waiting for ${url} to answer`);
    await sleep(100);
  }
}
