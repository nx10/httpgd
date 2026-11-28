// Shared by the targets: what every tile shows, waits that fail loudly, and
// checks of the httpgd viewer.

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

// Each window, in CSS pixels; screenshots are this times DPR.
export const WIDTH = 1280;
export const HEIGHT = 800;
export const DPR = 2;

// The plot every tile shows, as it appears in the editor.
export const PLOT = 'ggplot(mpg, aes(displ, hwy)) +\n  geom_point(aes(colour = class))';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const T0 = Date.now();
export const log = (...a) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1).padStart(6)}s]`, ...a);

export async function until(what, cond, ms = 30000) {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    try {
      if (await cond()) return;
    } catch (e) {
      last = e;
    }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}${last ? ` (${last.message.split('\n')[0]})` : ''}`);
    await sleep(100);
  }
}

// A free port on 127.0.0.1, for servers inside the container.
export function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

export function writeFiles(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

// The frame (any depth) that shows httpgd's web viewer.
export function viewerFrame(frames) {
  return frames.find((f) => {
    try {
      const u = new URL(f.url());
      return /^https?:$/.test(u.protocol) && /\/live$/.test(u.pathname);
    } catch {
      return false;
    }
  });
}

// httpgd's viewer shows exactly one plot, loaded, drawn at the size of its
// area; with storedSize, drawn at the device's size and scaled to fill it.
export function plotState(frame, { storedSize = false } = {}) {
  return frame.evaluate((storedSize) => {
    const img = document.querySelector('img[alt="Plot"]');
    if (!img) return { ok: false, why: 'no plot image' };
    const box = img.parentElement.getBoundingClientRect();
    const u = new URL(img.src, location.href);
    const s = {
      loaded: img.complete && img.naturalWidth > 0,
      stale: img.classList.contains('opacity-80'),
      area: [Math.round(box.width), Math.round(box.height)],
      plot: [Number(u.searchParams.get('width')), Number(u.searchParams.get('height'))],
      // an SVG's own size: the stored size when R could not redraw (busy, or
      // not running its event loop)
      natural: [img.naturalWidth, img.naturalHeight],
      shown: [Math.round(img.getBoundingClientRect().width), Math.round(img.getBoundingClientRect().height)],
      src: img.src.replace(/token=[^&]+/, 'token=…'),
      label: [...document.querySelectorAll('button')].map((b) => b.textContent.trim()).find((t) => /^\d+\/\d+$/.test(t)),
    };
    const near = (a, b) => Math.abs(a[0] - b[0]) <= 1 && Math.abs(a[1] - b[1]) <= 1;
    const aspect = (a) => a[0] / a[1];
    const drawn = storedSize ? Math.abs(aspect(s.natural) / aspect(s.area) - 1) < 0.01 && near(s.shown, s.area) : near(s.natural, s.area);
    s.ok = s.loaded && !s.stale && s.area[0] >= 200 && s.area[1] >= 150 && near(s.plot, s.area) && drawn && s.label === '1/1';
    return s;
  }, storedSize);
}

// Waits until the viewer shows the one plot at the size of its area.
export async function expectViewer(what, frames, { ms = 60000, storedSize = false } = {}) {
  let frame;
  await until(`${what}: httpgd viewer frame`, () => (frame = viewerFrame(frames())), ms);
  let last;
  await until(`${what}: plot shown in the httpgd viewer`, async () => (last = await plotState(frame, { storedSize })).ok, ms).catch((e) => {
    throw new Error(`${e.message}; viewer state ${JSON.stringify(last)}`);
  });
  log(`${what}: viewer state ${JSON.stringify(last)}`);
  // The toolbar fades out once the pointer rests outside the plot.
  await until(`${what}: viewer toolbar faded out`, () =>
    frame.evaluate(() => {
      const more = [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'More actions');
      return !more || more.parentElement.classList.contains('toolbar-faded');
    }),
  );
  await sleep(600); // fade transition
  return frame;
}

// Output of a command, trimmed; for the version manifest.
export function sh(cmd) {
  return execSync(cmd, { encoding: 'utf8', env: { ...process.env, DONT_PROMPT_WSL_INSTALL: '1' } }).trim();
}

export const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
