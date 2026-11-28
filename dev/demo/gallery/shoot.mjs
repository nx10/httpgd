// Takes the editor screenshots and composes the gallery.
//
//   node shoot.mjs [--out DIR] [--targets vscode,positron,rstudio,jupyter]
//     [--work DIR] [--no-grid]
//
// Runs in the gallery container (see README.md), where the editors are
// installed and an X server is running. Each target starts its editor,
// shows plot code and httpgd's plot, checks that the plot is shown and
// takes the screenshot; one that fails leaves <target>-failure.png. Writes
// <target>.png, grid.png, grid-small.png and manifest.json.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../args.mjs';
import { log, sh, readJson } from './common.mjs';
import { composeGrid } from './grid.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ALL = ['vscode', 'positron', 'rstudio', 'jupyter'];
const opt = parseArgs(process.argv.slice(2), {
  out: path.join(HERE, 'out'),
  targets: ALL.join(','),
  work: path.join(os.tmpdir(), 'gallery-work'),
  grid: true,
});
const names = opt.targets.split(',').filter(Boolean);
for (const n of names) {
  if (!ALL.includes(n)) {
    console.error(`unknown target ${n}; targets are ${ALL.join(', ')}`);
    process.exit(2);
  }
}

const OUT = path.resolve(opt.out);
// Only an earlier gallery is replaced, never another directory.
const MARKER = '.httpgd-gallery-output';
fs.mkdirSync(OUT, { recursive: true });
const existing = fs.readdirSync(OUT);
if (existing.length && !existing.includes(MARKER)) {
  console.error(`--out ${OUT} is not empty and holds no earlier gallery; refusing to clear it`);
  process.exit(2);
}
for (const f of existing) fs.rmSync(path.join(OUT, f), { recursive: true, force: true });
fs.writeFileSync(path.join(OUT, MARKER), '');

const LIMIT = 5 * 60000;
const tiles = [];
const editors = {};
const failed = [];
for (const name of names) {
  const t = await import(`./targets/${name}.mjs`);
  const work = path.join(opt.work, name);
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  const file = `${name}.png`;
  log(`${name}: start`);
  // Targets set ctx.page (for a failure screenshot) and ctx.close. After a
  // timeout, ctx.signal is aborted: a target still running can not start an
  // editor or write its screenshot any more.
  const abort = new AbortController();
  const ctx = {
    work,
    page: null,
    signal: abort.signal,
    async screenshot(page) {
      abort.signal.throwIfAborted();
      await page.screenshot({ path: path.join(OUT, file) });
    },
  };
  try {
    let timer;
    const limit = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`took over ${LIMIT / 60000} minutes`)), LIMIT)));
    const run = t.shoot(ctx);
    run.catch(() => {}); // still running after a timeout: fails on its own
    await Promise.race([run, limit]).finally(() => {
      clearTimeout(timer);
      abort.abort(new Error('target timed out'));
    });
    const versions = t.versions();
    tiles.push({ target: name, label: t.label, how: t.how, file });
    Object.assign(editors, versions);
    log(`${name}: ok`);
  } catch (e) {
    log(`${name}: FAIL ${e.stack}`);
    await ctx.page?.screenshot({ path: path.join(OUT, `${name}-failure.png`) }).catch(() => {});
    failed.push(name);
  } finally {
    await ctx.close?.().catch((e) => log(`${name}: closing: ${e.message}`));
  }
}

const rPackages = sh(`Rscript -e 'for (p in c("httpgd", "unigd", "ggplot2")) cat(p, format(packageVersion(p)), fill = TRUE)'`);
const manifest = {
  created: new Date().toISOString(),
  tiles,
  failed,
  versions: {
    ...editors,
    R: sh(`Rscript -e 'cat(R.version$major, R.version$minor, sep = ".")'`),
    ...Object.fromEntries(rPackages.split(/\r?\n/).map((l) => l.trim().split(' '))),
    Playwright: readJson(path.join(HERE, '..', 'node_modules', 'playwright', 'package.json')).version,
    OS: /PRETTY_NAME="([^"]+)"/.exec(fs.readFileSync('/etc/os-release', 'utf8'))?.[1],
  },
};
if (opt.grid && tiles.length) {
  manifest.versions.Chromium = await composeGrid(OUT, tiles);
  log(`grid of ${tiles.length}: ${path.join(OUT, 'grid.png')}`);
}
fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
if (failed.length) {
  log(`failed: ${failed.join(', ')}`);
  process.exitCode = 1;
}
