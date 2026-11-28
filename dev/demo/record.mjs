// Records the httpgd README demo: real R over stdin, the real viewer in
// headless Chromium on a stage page, captured with the CDP screencast and
// encoded to a GIF.
//
//   node record.mjs [--out DIR] [--r PATH] [--width 960] [--height 540]
//     [--dpr 1.125] [--headed] [--no-encode] [encode.mjs options]
//
// --width and --height are the stage in CSS pixels; the GIF is that times
// --dpr. --gif-width scales the GIF afterwards.
//
// R must find httpgd and its unigd (set R_LIBS). --r is the R executable
// (default: R, or Rterm.exe under R_HOME on Windows). Each step waits for
// a condition and checks its outcome, so a changed viewer fails the run
// with a message instead of recording a wrong demo.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { RSession, rCommand } from './r.mjs';
import { encode, encodeDefaults } from './encode.mjs';
import { parseArgs } from './args.mjs';
import { storyboard } from './storyboard.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const defaults = { out: path.join(HERE, 'out'), r: '', width: 960, height: 540, dpr: 1.125, headed: false, encode: true, port: '57203' };
const all = parseArgs(process.argv.slice(2), { ...defaults, ...encodeDefaults });
const opt = {};
const enc = {};
for (const [k, v] of Object.entries(all)) (k in defaults ? opt : enc)[k] = v;

const OUT = path.resolve(opt.out);
const FRAMES = path.join(OUT, 'frames');
// Only an earlier recording is replaced, never another directory.
const MARKER = '.httpgd-demo-output';
fs.mkdirSync(OUT, { recursive: true });
const existing = fs.readdirSync(OUT);
if (existing.length && !existing.includes(MARKER)) {
  console.error(`--out ${OUT} is not empty and holds no earlier recording; refusing to clear it`);
  process.exit(2);
}
for (const f of existing) fs.rmSync(path.join(OUT, f), { recursive: true, force: true });
fs.writeFileSync(path.join(OUT, MARKER), '');
fs.mkdirSync(FRAMES);

const T0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1).padStart(5)}s]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Screencast ------------------------------------------------------------------

async function screencast(page) {
  const cdp = await page.context().newCDPSession(page);
  const frames = [];
  const writes = [];
  let writeError = null;
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    const file = `f${String(frames.length).padStart(5, '0')}.png`;
    frames.push({ file: `frames/${file}`, t: metadata.timestamp });
    writes.push(fs.promises.writeFile(path.join(FRAMES, file), Buffer.from(data, 'base64')).catch((e) => (writeError ??= e)));
  });
  const size = { maxWidth: Math.round(opt.width * opt.dpr), maxHeight: Math.round(opt.height * opt.dpr) };
  await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1, ...size });
  return {
    async stop() {
      // The last change needs a moment to arrive.
      await sleep(300);
      await cdp.send('Page.stopScreencast');
      await Promise.all(writes);
      if (writeError) throw writeError;
      return frames;
    },
  };
}

// Director: what the storyboard is written in --------------------------------

function director(page, r) {
  let viewer = null;
  let at = { x: opt.width * 0.3, y: opt.height * 0.8 };

  const stage = (fn, ...args) => page.evaluate(([fn, args]) => window.stage[fn](...args), [fn, args]);

  const fail = (msg) => {
    throw new Error(msg);
  };

  async function until(what, cond, ms = 20000) {
    const end = Date.now() + ms;
    for (;;) {
      if (await cond().catch(() => false)) return;
      if (Date.now() > end) fail(`timed out waiting for ${what}`);
      await sleep(25);
    }
  }

  // Real R output, with the random port shown as a fixed one.
  const show = (line) => line.replace(/(127\.0\.0\.1|localhost):\d+/g, `$1:${opt.port}`);
  r.onOutput((line) => stage('print', show(line)).catch(() => {}));

  async function box(target) {
    if (typeof target.x === 'number' && typeof target.width !== 'number') return target;
    const b = await target.boundingBox();
    if (!b) fail(`not visible: ${target}`);
    return b;
  }
  const center = (b) => (typeof b.width === 'number' ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : b);

  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

  const d = {
    page,
    width: opt.width,
    height: opt.height,
    get viewer() {
      return viewer;
    },
    stage,
    sleep,
    until,
    fail,
    log,

    // Types code at the prompt, one line at a time with continuation
    // prompts, then runs it in R and waits until R is done.
    async run(code, { cps = 20, seed = 1, after = 250 } = {}) {
      const ls = code.split('\n');
      for (let i = 0; i < ls.length; i++) {
        if (i > 0) await stage('prompt', '+');
        await stage('type', ls[i], { cps, seed: seed + i });
        await sleep(i === ls.length - 1 ? after : 120);
        await stage('enter');
      }
      await r.run(code);
      await stage('prompt');
    },

    // The viewer URL, from R but not shown in the terminal.
    async hgdUrl() {
      const [url] = await Promise.all([r.expect('url'), r.run('cat("@@url", httpgd::hgd_url(), "\\n")')]);
      return url;
    },

    async openViewer(url) {
      const shown = show(url.replace(/^https?:\/\//, ''));
      await stage('open', url, shown);
      const origin = new URL(url).origin;
      viewer = page.frames().find((f) => f !== page.mainFrame() && /^https?:/.test(f.url()) && new URL(f.url()).origin === origin);
      if (!viewer) fail(`viewer frame not found: ${page.frames().map((f) => f.url())}`);
      await viewer.getByText('Waiting for plots').waitFor({ timeout: 10000 });
    },

    // The plot shown, fully loaded, at the size of its area.
    async plotSettled() {
      return viewer.evaluate(() => {
        const img = document.querySelector('img[alt="Plot"]');
        if (!img || !img.complete || !img.naturalWidth || img.classList.contains('opacity-80')) return false;
        const box = img.parentElement.getBoundingClientRect();
        const u = new URL(img.src);
        return Number(u.searchParams.get('width')) === Math.round(box.width) && Number(u.searchParams.get('height')) === Math.round(box.height);
      });
    },

    async expectPlot(label) {
      await until(`plot ${label}`, async () => (await d.pageLabel()) === label && (await d.plotSettled())).catch(async (e) => {
        const now = await d.pageLabel().catch(() => 'no page label');
        fail(`${e.message} (viewer shows ${now})`);
      });
      // thumbnails load lazily; the selected one must show
      await until(`thumbnail ${label}`, () =>
        viewer.evaluate(() => {
          const t = document.querySelector('[data-selected=true] img');
          return !!t && t.complete && t.naturalWidth > 0;
        }),
      );
    },

    pageLabel: () =>
      viewer
        .getByRole('button', { name: /^Newest plot \(\d+\/\d+\)$/ })
        .textContent({ timeout: 1000 })
        .then((s) => s.trim()),

    // Pointer moves on an eased, slightly curved path; the real mouse
    // follows it, so hover states are real.
    async move(target, { ms, real = true } = {}) {
      const to = center(await box(target));
      const from = { ...at };
      const dist = Math.hypot(to.x - from.x, to.y - from.y);
      ms ??= Math.min(300 + dist * 0.9, 850);
      const nx = -(to.y - from.y) / (dist || 1);
      const ny = (to.x - from.x) / (dist || 1);
      const bow = Math.min(dist * 0.08, 30);
      const start = Date.now();
      for (;;) {
        const t = ms > 0 ? Math.min((Date.now() - start) / ms, 1) : 1;
        const e = ease(t);
        const arc = Math.sin(Math.PI * e) * bow;
        at = { x: from.x + (to.x - from.x) * e + nx * arc, y: from.y + (to.y - from.y) * e + ny * arc };
        await Promise.all([stage('pointer', at.x, at.y), real ? page.mouse.move(at.x, at.y) : null]);
        if (t >= 1) break;
        await sleep(8);
      }
    },

    async click(target, opts = {}) {
      await d.move(target, opts);
      // A target that moved meanwhile (a menu opening, say) is followed.
      const now = center(await box(target));
      if (Math.hypot(now.x - at.x, now.y - at.y) > 2) await d.move(now, { ms: 150 });
      await sleep(opts.before ?? 120);
      await stage('pointer', at.x, at.y, { down: true });
      await page.mouse.down();
      await sleep(90);
      await page.mouse.up();
      await stage('pointer', at.x, at.y, { down: false });
    },

    // Drags the divider between terminal and browser to a terminal width.
    // The stage moves the divider; the viewer only sees its frame resize.
    async drag(steps) {
      const div = await stage('divider');
      await d.move(div);
      await stage('pointer', at.x, at.y, { resizing: true });
      await sleep(150);
      await stage('dividerActive', true);
      for (const step of steps) {
        const from = await stage('split');
        const ms = step.ms ?? 700;
        const start = Date.now();
        for (;;) {
          const t = ms > 0 ? Math.min((Date.now() - start) / ms, 1) : 1;
          at = await stage('dragTo', from + (step.to - from) * ease(t), div.y);
          // The real mouse stays on the divider, out of the viewer.
          await page.mouse.move(at.x, at.y);
          if (t >= 1) break;
          await sleep(8);
        }
        if (step.then) await step.then();
      }
      await stage('dividerActive', false);
      await sleep(150);
      await stage('pointer', at.x, at.y);
      await page.mouse.move(at.x, at.y);
    },

    // The toolbar fades out when the mouse rests or leaves the plot, and
    // slides back in on movement. The pointer wakes it in the plot area
    // before aiming at a button, as a person would.
    async toolbar() {
      const bar = viewer.getByRole('button', { name: 'More actions' }).locator('..');
      const plot = await box(viewer.getByRole('img', { name: 'Plot', exact: true }).locator('..'));
      await d.move({ x: plot.x + plot.width - 70, y: plot.y + 90 });
      await until('toolbar shown', async () => {
        const faded = await bar.evaluate((el) => el.classList.contains('toolbar-faded'));
        const b = await bar.boundingBox();
        return !faded && b && b.y >= plot.y;
      });
      await sleep(550); // slide-in transition
      return bar;
    },

    async park(ms) {
      await d.move({ x: opt.width * 0.3, y: opt.height * 0.8 }, { ms });
    },
  };
  return d;
}

// Run -------------------------------------------------------------------------

const r = new RSession({ cmd: rCommand(opt.r), cwd: OUT, log: path.join(OUT, 'session.log') });
let browser;
let page;
let stageServer;
let ok = false;
try {
  r.send(`source(${JSON.stringify(path.join(HERE, 'setup.R').replace(/\\/g, '/'))})`);
  log('R ready, httpgd', await r.expect('ready', 120000));

  browser = await chromium.launch({
    headless: !opt.headed,
    channel: 'chromium',
    // The screencast captures at the real scale factor; the emulated one
    // alone gives frames at CSS size.
    args: [`--force-device-scale-factor=${opt.dpr}`, '--force-color-profile=srgb', '--font-render-hinting=none', '--disable-lcd-text', '--hide-scrollbars'],
  });
  const context = await browser.newContext({
    viewport: { width: opt.width, height: opt.height },
    deviceScaleFactor: opt.dpr,
    colorScheme: 'light',
    locale: 'en-US',
    timezoneId: 'UTC',
    acceptDownloads: true,
  });
  page = await context.newPage();
  page.on('pageerror', (e) => log('page error:', e.message));
  // The stage is served from 127.0.0.1 like the viewer: Chromium does not
  // let other origins frame a local address.
  stageServer = http.createServer((req, res) => {
    const name = path.basename(new URL(req.url, 'http://x').pathname) || 'index.html';
    const file = path.join(HERE, 'stage', name);
    const type = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' }[path.extname(name)];
    if (!type || !fs.existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': type }).end(fs.readFileSync(file));
  });
  await new Promise((resolve) => stageServer.listen(0, '127.0.0.1', resolve));
  await page.goto(`http://127.0.0.1:${stageServer.address().port}/index.html`);
  await page.evaluate(() => document.fonts.ready);

  const d = director(page, r);
  await d.park(0);
  const cast = await screencast(page);
  await sleep(400);
  const start = Date.now() / 1000;
  for (const beat of storyboard) {
    log(`beat: ${beat.name}`);
    await beat.run(d);
  }
  const end = Date.now() / 1000;
  const frames = await cast.stop();
  // Screencast timestamps are wall-clock seconds, like Date.now().
  if (!frames.some((f) => f.t >= start && f.t <= end)) throw new Error('screencast timestamps do not match the recording time');
  // Frames before the start mark are the settled first frame.
  const first = frames.findLastIndex((f) => f.t <= start);
  const used = frames.slice(Math.max(first, 0));
  if (first >= 0) used[0] = { ...used[0], t: start };
  fs.writeFileSync(path.join(OUT, 'frames.json'), JSON.stringify({ width: opt.width, height: opt.height, dpr: opt.dpr, start, end, frames: used }, null, 1));
  log(`${frames.length} frames in ${(end - start).toFixed(1)} s (${(frames.length / (end - start)).toFixed(1)} per s on average)`);
  ok = true;
} catch (e) {
  log('FAIL', e.message);
  await page?.screenshot({ path: path.join(OUT, 'failure.png') }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser?.close().catch((e) => log('closing Chromium:', e.message));
  stageServer?.close();
  await r.quit().catch((e) => log('stopping R:', e.message));
}

if (ok && opt.encode) encode(OUT, enc);
