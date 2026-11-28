// Turns the screencast frames of a recording into the README GIF.
//
//   node encode.mjs [--out DIR] [--fps 20] [--width 0] [--dither none]
//     [--colors 256] [--stats full] [--name demo]
//
// Chrome sends a frame only when the page changes, each with a timestamp.
// The frames become a variable-rate stream (concat list with durations),
// ffmpeg resamples it to a constant rate and builds one palette for the whole
// GIF. --width 0 keeps the recorded size. --dither is none, sierra2_4a,
// floyd_steinberg or bayer:<scale>.
//
// The defaults suit flat UI colours and plots, which fit in one palette:
// dithering only adds noise to white and navy areas and makes the file
// larger, and scaling adds colours, so the stage is recorded at GIF size.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const encodeDefaults = { fps: 20, width: 0, dither: 'none', colors: 256, stats: 'full', name: 'demo' };

export function encode(out, options = {}) {
  const o = { ...encodeDefaults, ...options };
  const rec = JSON.parse(fs.readFileSync(path.join(out, 'frames.json'), 'utf8'));
  const frames = rec.frames.filter((f) => f.t <= rec.end);
  if (!frames.length) throw new Error('no frames recorded');
  // The first frame starts the GIF; times are relative to it.
  const t0 = frames[0].t;
  const list = [];
  for (let i = 0; i < frames.length; i++) {
    const next = i + 1 < frames.length ? frames[i + 1].t : rec.end;
    list.push(`file '${frames[i].file}'`, `duration ${Math.max(next - frames[i].t, 0.001).toFixed(4)}`);
  }
  // The concat demuxer ignores the last duration unless the file repeats.
  list.push(`file '${frames.at(-1).file}'`);
  fs.writeFileSync(path.join(out, 'frames.txt'), list.join('\n') + '\n');

  const [dither, scale] = o.dither.split(':');
  const use = dither === 'bayer' ? `dither=bayer:bayer_scale=${scale ?? 4}` : `dither=${dither}`;
  const resize = o.width ? `,scale=${o.width}:-2:flags=lanczos` : '';
  const vf =
    `format=rgb24,fps=${o.fps}${resize},split[a][b];` +
    `[a]palettegen=max_colors=${o.colors}:stats_mode=${o.stats}[p];` +
    `[b][p]paletteuse=${use}:diff_mode=rectangle`;
  const gif = path.join(out, `${o.name}.gif`);
  // Some frames come as RGBA; without -reinit_filter 0 that change rebuilds
  // the filter graph mid-stream and the palette pass loses frames.
  const input = ['-reinit_filter', '0', '-f', 'concat', '-safe', '0', '-i', 'frames.txt'];
  execFileSync('ffmpeg', ['-y', '-v', 'error', ...input, '-vf', vf, '-loop', '0', gif], {
    cwd: out,
    stdio: 'inherit',
  });
  const probe = execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,nb_read_frames', '-of', 'csv=p=0', gif], {
    encoding: 'utf8',
  }).trim();
  const [w, h, n] = probe.split(',').map(Number);
  const info = { gif, bytes: fs.statSync(gif).size, width: w, height: h, frames: n, fps: o.fps, seconds: +(rec.end - t0).toFixed(2), options: o };
  console.log(`${path.basename(gif)}: ${(info.bytes / 1e6).toFixed(2)} MB, ${w}x${h}, ${n} frames, ${o.fps} fps, ${info.seconds} s`);
  return info;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const opt = { out: path.join(path.dirname(fileURLToPath(import.meta.url)), 'out') };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(argv[i]);
    if (!m || !(m[1] in encodeDefaults || m[1] === 'out')) {
      console.error(`unknown argument ${argv[i]}`);
      process.exit(2);
    }
    const v = m[2] ?? argv[++i];
    opt[m[1]] = typeof encodeDefaults[m[1]] === 'number' ? Number(v) : v;
  }
  const { out, ...rest } = opt;
  encode(path.resolve(out), rest);
}
