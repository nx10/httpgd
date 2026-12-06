// Stress test client: hammers the httpgd servers listed in <out>/server.json
// with random requests over raw sockets and checks every response.
//
//   node client.mjs --id 1 --out DIR [--lanes 8] [--seed 1] [--bound 70]
//
// Writes client-<id>.failures.jsonl (as they happen), client-<id>.state.csv
// (start time and latency of every /state request) and client-<id>.json
// (counts and latencies) when <out>/stop appears.

import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1]]);
    return acc;
  }, []),
);
const ID = Number(args.id ?? 1);
const OUT = args.out;
const LANES = Number(args.lanes ?? 8);
const BOUND_MS = Number(args.bound ?? 70) * 1000;
let seed = Number(args.seed ?? Date.now()) >>> 0 || 1;

// xorshift32, so runs can be repeated
function rnd() {
  seed ^= seed << 13;
  seed >>>= 0;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  seed >>>= 0;
  return seed / 4294967296;
}
const rint = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
function pickw(table) {
  const total = table.reduce((s, [, w]) => s + w, 0);
  let u = rnd() * total;
  for (const [v, w] of table) {
    if ((u -= w) < 0) return v;
  }
  return table[table.length - 1][0];
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now();

// Results ------------------------------------------------------------------

const failuresFile = path.join(OUT, `client-${ID}.failures.jsonl`);
const stateFile = path.join(OUT, `client-${ID}.state.csv`);
const counts = {};
const latencies = {}; // category -> ms[]
let stateLines = [];
let failureCount = 0;
let toleratedCount = 0;

function count(key, n = 1) {
  counts[key] = (counts[key] ?? 0) + n;
}
const noteCounts = {};
function note(type, detail) {
  count(type);
  noteCounts[type] = (noteCounts[type] ?? 0) + 1;
  if (noteCounts[type] <= 20) fs.appendFileSync(path.join(OUT, `client-${ID}.notes.jsonl`), JSON.stringify({ time: now(), type, detail }) + '\n');
}
function latency(cat, ms) {
  (latencies[cat] ??= []).push(ms);
}
function failure(type, detail, ctx = {}) {
  failureCount++;
  const rec = { time: now(), client: ID, type, detail, ...ctx };
  fs.appendFileSync(failuresFile, JSON.stringify(rec) + '\n');
}

// Server info ----------------------------------------------------------------

let server = { gen: -1, epoch: 0, mutate: true, devices: [] };
let serverText = '';

// Read every time (mtime granularity can hide a rewrite); gen orders them.
function readServer() {
  try {
    const text = fs.readFileSync(path.join(OUT, 'server.json'), 'utf8');
    if (text === serverText) return;
    const s = JSON.parse(text);
    serverText = text;
    if (s.gen >= server.gen) server = s;
  } catch {
    // being replaced; next time
  }
}

const openDevices = () => server.devices.filter((d) => d.state === 'open');
function deviceOpen(key) {
  readServer();
  return openDevices().some((d) => d.key === key);
}

// Per device: what responses so far tell about it.
const seen = new Map(); // key -> { upid, ids, hsize, renderers }
function devInfo(key) {
  if (!seen.has(key)) seen.set(key, { upid: -1, ids: [], hsize: 0, renderers: null });
  return seen.get(key);
}

// Requests -------------------------------------------------------------------

const PREFIXES = ['', '', '', '/x/y', '/absproxy/8787', '/proxy/absolute/1234'];

function withToken(dev, p, mode) {
  if (mode === 'query') return p + (p.includes('?') ? '&' : '?') + 'token=' + dev.token;
  return p;
}

function requestText(dev, p, { method = 'GET', tokenMode = 'header', close = true, extra = [] } = {}) {
  const lines = [`${method} ${withToken(dev, p, tokenMode)} HTTP/1.1`, `Host: 127.0.0.1:${dev.port}`];
  if (tokenMode === 'header') lines.push(`X-HTTPGD-TOKEN: ${dev.token}`);
  if (tokenMode === 'wrong') lines.push('X-HTTPGD-TOKEN: wrong');
  if (close) lines.push('Connection: close');
  return lines.concat(extra).join('\r\n') + '\r\n\r\n';
}

// Incremental HTTP/1.1 response parser (Content-Length or chunked).
class ResponseParser {
  constructor() {
    this.buf = Buffer.alloc(0);
    this.responses = [];
    this.cur = null;
    this.error = null;
  }
  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    this.parse();
  }
  // Bytes of a response that has started but not finished.
  partial() {
    return this.cur !== null || this.buf.length > 0;
  }
  parse() {
    for (;;) {
      if (this.error) return;
      if (!this.cur) {
        const end = this.buf.indexOf('\r\n\r\n');
        if (end < 0) {
          if (this.buf.length > 65536) this.error = 'header too long';
          return;
        }
        const head = this.buf.subarray(0, end).toString('latin1').split('\r\n');
        this.buf = this.buf.subarray(end + 4);
        const m = /^HTTP\/1\.[01] (\d{3})(?: .*)?$/.exec(head[0]);
        if (!m) {
          this.error = `bad status line ${JSON.stringify(head[0].slice(0, 80))}`;
          return;
        }
        const headers = {};
        for (const h of head.slice(1)) {
          const i = h.indexOf(':');
          if (i <= 0) {
            this.error = `bad header ${JSON.stringify(h.slice(0, 80))}`;
            return;
          }
          const k = h.slice(0, i).trim().toLowerCase();
          const v = h.slice(i + 1).trim();
          headers[k] = k in headers ? headers[k] + ', ' + v : v;
        }
        const te = (headers['transfer-encoding'] ?? '').toLowerCase();
        const cl = headers['content-length'];
        if (cl !== undefined && !/^\d+$/.test(cl)) {
          this.error = `bad content-length ${cl}`;
          return;
        }
        this.cur = {
          status: Number(m[1]),
          headers,
          chunked: te.includes('chunked'),
          length: cl === undefined ? null : Number(cl),
          body: [],
          got: 0,
          firstByte: now(),
        };
        if (this.cur.status === 101) {
          this.finish();
          return; // the rest is WebSocket data
        }
      }
      if (this.cur.chunked) {
        const nl = this.buf.indexOf('\r\n');
        if (nl < 0) return;
        const size = parseInt(this.buf.subarray(0, nl).toString('latin1'), 16);
        if (Number.isNaN(size)) {
          this.error = 'bad chunk size';
          return;
        }
        if (this.buf.length < nl + 2 + size + 2) return;
        if (size === 0) {
          this.buf = this.buf.subarray(nl + 4);
          this.finish();
          continue;
        }
        this.cur.body.push(this.buf.subarray(nl + 2, nl + 2 + size));
        this.cur.got += size;
        this.buf = this.buf.subarray(nl + 2 + size + 2);
        continue;
      }
      const len = this.cur.length ?? 0;
      const need = len - this.cur.got;
      if (need > 0) {
        if (!this.buf.length) return;
        const take = this.buf.subarray(0, need);
        this.cur.body.push(take);
        this.cur.got += take.length;
        this.buf = this.buf.subarray(take.length);
        if (this.cur.got < len) return;
      }
      this.finish();
    }
  }
  finish() {
    const r = this.cur;
    r.body = Buffer.concat(r.body);
    this.responses.push(r);
    this.cur = null;
  }
}

// Sends `chunks` (strings, written with delays between them) and reads
// responses until `expect` are complete or the connection closes.
// Returns { outcome, responses, error, ms }.
function exchange(dev, chunks, opts = {}) {
  const { expect = 1, gapMs = 0, abortAfterMs = null, abortOnData = false, slow = false } = opts;
  return new Promise((resolve) => {
    const t0 = now();
    const parser = new ResponseParser();
    let done = false;
    let outcome = null;
    let sockErr = null;
    const sock = net.connect({ host: '127.0.0.1', port: dev.port });
    const finish = (o) => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      clearTimeout(stuck);
      if (abortTimer) clearTimeout(abortTimer);
      sock.destroy();
      resolve({ outcome: o, responses: parser.responses, error: sockErr ?? parser.error, ms: now() - t0, parser });
    };
    const deadline = setTimeout(() => finish('timeout'), BOUND_MS);
    // run.mjs takes a backtrace of R on the first one
    const stuck = setTimeout(() => note('stuck_request', `${dev.key} ${String(chunks[0]).split('\r\n')[0]}`), 30000);
    let abortTimer = null;
    sock.setNoDelay(true);
    sock.on('connect', async () => {
      for (let i = 0; i < chunks.length; i++) {
        if (done) return;
        if (i > 0 && gapMs) await sleep(typeof gapMs === 'function' ? gapMs() : gapMs);
        if (done || sock.destroyed) return;
        sock.write(chunks[i]);
      }
      if (abortAfterMs !== null) abortTimer = setTimeout(() => finish('aborted'), abortAfterMs);
    });
    let slowUntil = slow ? t0 + rint(2000, 20000) : 0;
    sock.on('data', (d) => {
      if (abortOnData) return finish('aborted');
      parser.push(d);
      if (parser.error) return finish('malformed');
      if (parser.responses.length >= expect) return finish('ok');
      if (slow && now() < slowUntil) {
        sock.pause();
        setTimeout(() => !done && sock.resume(), rint(20, 400));
      }
    });
    sock.on('error', (e) => {
      sockErr = e.code ?? e.message;
    });
    sock.on('close', () => {
      if (done) return;
      if (parser.responses.length >= expect) return finish('ok');
      if (sockErr === 'ECONNREFUSED') return finish('refused');
      if (parser.partial()) return finish('truncated');
      if (parser.responses.length > 0) return finish('short');
      return finish(sockErr ? 'reset' : 'closed');
    });
  });
}

// Validation -------------------------------------------------------------------

function xmlCheck(s) {
  const stack = [];
  let root = null;
  let rootClosed = false;
  let i = 0;
  const badEntity = /&(?!(?:[A-Za-z][A-Za-z0-9]*|#[0-9]+|#x[0-9A-Fa-f]+);)/;
  const nameRe = /^([A-Za-z_:][-A-Za-z0-9_:.]*)/;
  const attrRe = /\s+([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*("[^"<]*"|'[^'<]*')/y;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    const text = s.slice(i, lt < 0 ? s.length : lt);
    if (badEntity.test(text)) return 'bad entity in text';
    if ((!stack.length) && text.trim() !== '' && text.trim() !== '﻿') return 'text outside root';
    if (lt < 0) break;
    if (s.startsWith('<?', lt)) {
      const e = s.indexOf('?>', lt);
      if (e < 0) return 'unterminated processing instruction';
      i = e + 2;
      continue;
    }
    if (s.startsWith('<!--', lt)) {
      const e = s.indexOf('-->', lt + 4);
      if (e < 0) return 'unterminated comment';
      i = e + 3;
      continue;
    }
    if (s.startsWith('<![CDATA[', lt)) {
      const e = s.indexOf(']]>', lt);
      if (e < 0) return 'unterminated CDATA';
      i = e + 3;
      continue;
    }
    if (s.startsWith('<!', lt)) {
      const e = s.indexOf('>', lt);
      if (e < 0) return 'unterminated declaration';
      i = e + 1;
      continue;
    }
    // tag end, skipping quoted attribute values
    let j = lt + 1;
    let q = null;
    for (; j < s.length; j++) {
      const c = s[j];
      if (q) {
        if (c === q) q = null;
      } else if (c === '"' || c === "'") q = c;
      else if (c === '>') break;
      else if (c === '<') return 'unexpected < in tag';
    }
    if (j >= s.length) return 'unterminated tag';
    let tag = s.slice(lt + 1, j);
    i = j + 1;
    if (tag[0] === '/') {
      const name = tag.slice(1).trim();
      const open = stack.pop();
      if (open !== name) return `mismatched </${name}> for <${open}>`;
      if (!stack.length) rootClosed = true;
      continue;
    }
    const selfClose = tag.endsWith('/');
    if (selfClose) tag = tag.slice(0, -1);
    const m = nameRe.exec(tag);
    if (!m) return `bad tag name ${JSON.stringify(tag.slice(0, 30))}`;
    let pos = m[1].length;
    const names = new Set();
    for (;;) {
      attrRe.lastIndex = pos;
      const a = attrRe.exec(tag);
      if (!a) break;
      if (names.has(a[1])) return `duplicate attribute ${a[1]}`;
      names.add(a[1]);
      if (badEntity.test(a[2])) return 'bad entity in attribute';
      pos = attrRe.lastIndex;
    }
    const rest = tag.slice(pos);
    if (rest.trim() !== '') return `bad attributes in <${m[1]}>: ${JSON.stringify(rest.slice(0, 40))}`;
    if (rootClosed || (!stack.length && root)) return 'more than one root element';
    if (!root) root = m[1];
    if (selfClose) {
      if (!stack.length) rootClosed = true;
    } else stack.push(m[1]);
  }
  if (stack.length) return `unclosed <${stack[stack.length - 1]}>`;
  if (!root) return 'no root element';
  if (root !== 'svg') return `root element is <${root}>`;
  return null;
}

function parseJson(res) {
  try {
    return { value: JSON.parse(res.body.toString('utf8')) };
  } catch (e) {
    return { error: `invalid JSON: ${e.message}` };
  }
}

const isState = (s) =>
  s && Number.isInteger(s.upid) && Number.isInteger(s.hsize) && s.hsize >= 0 && typeof s.active === 'boolean';

function checkUpid(info, upid, floor, what) {
  if (upid < floor) return `${what}: upid ${upid} below ${floor} seen before the request`;
  if (upid > info.upid) info.upid = upid;
  return null;
}

// Returns an error string or null. `req` describes what was asked.
function validate(req, res, info, upidFloor) {
  const { route } = req;
  const st = res.status;
  const ct = (res.headers['content-type'] ?? '').toLowerCase();
  if (st === 500) return `status 500: ${res.body.toString('utf8').slice(0, 100)}`;
  if (req.expectStatus && st !== req.expectStatus) return `status ${st}, expected ${req.expectStatus}`;
  // the strings renderer is empty for a plot without text
  if (st === 200 && res.body.length === 0 && req.renderer !== 'strings') return '200 with empty body';
  if (res.length !== null && res.body.length !== res.length) return 'body shorter than Content-Length';
  switch (route) {
    case 'state': {
      if (st !== 200) return `status ${st}`;
      const j = parseJson(res);
      if (j.error) return j.error;
      const s = j.value;
      if (!isState(s) || typeof s.title !== 'string' || typeof s.id !== 'string') return `bad state ${res.body.toString().slice(0, 100)}`;
      info.hsize = s.hsize;
      return checkUpid(info, s.upid, upidFloor, 'state');
    }
    case 'plots': {
      if (st !== 200) return `status ${st}`;
      const j = parseJson(res);
      if (j.error) return j.error;
      const { state: s, plots } = j.value;
      if (!isState(s) || !Array.isArray(plots)) return 'bad /plots';
      if (!req.limited && s.hsize !== plots.length) return `/plots hsize ${s.hsize} but ${plots.length} plots`;
      const ids = plots.map((p) => Number(p.id));
      for (let k = 1; k < ids.length; k++) if (!(ids[k] > ids[k - 1])) return `/plots ids not increasing: ${ids.join(',')}`;
      if (!req.limited) {
        info.ids = ids;
        info.hsize = s.hsize;
      }
      return checkUpid(info, s.upid, upidFloor, 'plots');
    }
    case 'plot': {
      if (st === 404 || st === 503) return null;
      if (st === 400) return req.invalid ? null : `400 for a valid request ${req.path}`;
      if (st !== 200) return `status ${st}`;
      if (req.invalid) return `200 for an invalid request ${req.path}`;
      let r = req.renderer ?? 'svg';
      if (r === 'auto') {
        // png, or svg (svgp with inline=true), as the header says
        const got = res.headers['x-httpgd-renderer'];
        if (got !== 'png' && got !== (req.inline ? 'svgp' : 'svg')) return `auto served ${got}`;
        if (!ct.startsWith(got === 'png' ? 'image/png' : 'image/svg+xml')) return `content-type ${ct} for auto as ${got}`;
        r = got;
      }
      const mime = req.mime;
      if (mime && !ct.startsWith(mime.toLowerCase())) return `content-type ${ct} for renderer ${r}`;
      if (req.download && !(res.headers['content-disposition'] ?? '').startsWith('attachment')) return 'download without Content-Disposition';
      const b = res.body;
      if (r === 'svg') {
        const e = xmlCheck(b.toString('utf8'));
        if (e) return `invalid SVG: ${e}`;
        if (req.width && !req.zoom && !(res.headers['cache-control'] ?? '').includes('no-store')) {
          const m = /<svg[^>]*\swidth="([\d.]+)/.exec(b.toString('utf8', 0, 2000));
          if (m && Math.abs(Number(m[1]) - req.width) > 1) note(req.download ? 'download_svg_size_mismatch' : 'svg_size_mismatch', `${req.fullPath}: width ${m[1]}, cache-control ${res.headers['cache-control']}`);
        }
      } else if (r === 'png') {
        const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        if (b.length < 33 || !b.subarray(0, 8).equals(sig)) return 'invalid PNG signature';
        if (b.subarray(b.length - 8, b.length - 4).toString('latin1') !== 'IEND') return 'PNG without IEND';
        if (req.width && !req.zoom && !(res.headers['cache-control'] ?? '').includes('no-store')) {
          if (b.readUInt32BE(16) !== req.width || b.readUInt32BE(20) !== req.height) note(req.download ? 'download_png_size_mismatch' : 'png_size_mismatch', `${req.fullPath}: ${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`);
        }
      } else if (r === 'json') {
        const j = parseJson(res);
        if (j.error) return j.error;
      } else if (r === 'pdf') {
        if (b.subarray(0, 5).toString('latin1') !== '%PDF-') return 'invalid PDF header';
        if (!b.subarray(Math.max(0, b.length - 64)).toString('latin1').includes('%%EOF')) return 'PDF without %%EOF';
      }
      return null;
    }
    case 'remove':
    case 'clear': {
      if (st === 404 || st === 503) return null;
      if (st !== 200) return `status ${st}`;
      const j = parseJson(res);
      if (j.error) return j.error;
      if (!isState(j.value)) return `bad state ${res.body.toString().slice(0, 100)}`;
      return checkUpid(info, j.value.upid, upidFloor, route);
    }
    case 'renderers': {
      if (st !== 200) return `status ${st}`;
      const j = parseJson(res);
      if (j.error) return j.error;
      if (!Array.isArray(j.value.renderers) || !j.value.renderers.length) return 'no renderers';
      info.renderers = j.value.renderers;
      return null;
    }
    case 'info': {
      if (st !== 200) return `status ${st}`;
      const j = parseJson(res);
      if (j.error) return j.error;
      if (typeof j.value.version !== 'string') return 'bad /info';
      return null;
    }
    case 'live': {
      if (st !== 200) return `status ${st}`;
      if (!ct.startsWith('text/html')) return `content-type ${ct}`;
      if (!/<html/i.test(res.body.toString('utf8'))) return 'not HTML';
      return null;
    }
    case 'static': {
      if (st !== 200) return `status ${st}`;
      return null;
    }
    case 'notfound':
      return st === 404 ? null : `status ${st}, expected 404`;
    case 'badtoken':
      return st === 401 ? null : `status ${st}, expected 401`;
    case 'garbage':
      return st >= 400 && st < 500 ? null : `status ${st} for garbage`;
    default:
      return `unknown route ${route}`;
  }
}

let staticFiles = null;
function learnStatic(html) {
  const names = new Set();
  for (const m of html.matchAll(/(?:src|href)="(?:\.\/)?([A-Za-z0-9._-]+)"/g)) names.add(m[1]);
  if (names.size) staticFiles = [...names];
}

// Builds a random request for device `dev`.
function makeRequest(dev, kind) {
  const info = devInfo(dev.key);
  const prefix = rnd() < 0.25 ? pick(PREFIXES.slice(3)) : '';
  const tokenMode = rnd() < 0.5 ? 'header' : 'query';
  const req = { route: kind, prefix, tokenMode, path: '' };
  switch (kind) {
    case 'state':
    case 'info':
    case 'renderers':
    case 'live':
      req.path = `/${kind}`;
      break;
    case 'plots':
      if (rnd() < 0.2) {
        req.path = `/plots?index=${rint(0, info.hsize + 1)}&limit=${rint(0, 5)}`;
        req.limited = true;
      } else req.path = '/plots';
      break;
    case 'plot':
    case 'download': {
      req.route = 'plot';
      const q = [];
      const rs = info.renderers;
      let ren = 'svg';
      const u = rnd();
      if (rs && u < 0.15) ren = 'png';
      else if (rs && u < 0.3) ren = pick(rs).id;
      else if (u < 0.4) ren = 'auto';
      if (ren !== 'svg') q.push(`renderer=${ren}`);
      if (ren === 'auto' && rnd() < 0.5) {
        q.push('inline=true');
        req.inline = true;
      }
      req.renderer = ren;
      req.mime = rs?.find((r) => r.id === ren)?.mime ?? (ren === 'svg' ? 'image/svg+xml' : null);
      const raster = ['png', 'tiff', 'jpeg', 'bmp'].includes(ren);
      const s = rnd();
      if (kind === 'download' || s < 0.7) {
        let w;
        let h;
        if (s < 0.6 || kind === 'download') {
          w = rint(50, 1500);
          h = rint(50, 1200);
        } else if (raster) {
          [w, h] = rnd() < 0.05 ? [5000, 5000] : [rint(1000, 2000), rint(1000, 2000)];
        } else {
          w = rint(1000, 10000);
          h = rint(1000, Math.min(10000, Math.floor(5e7 / w)));
        }
        q.push(`width=${w}`, `height=${h}`);
        req.width = w;
        req.height = h;
        if (rnd() < 0.15) {
          const z = pick([0.5, 1.5, 2]);
          q.push(`zoom=${z}`);
          req.zoom = z;
        }
      }
      const t = rnd();
      if (t < 0.25 && info.ids.length) q.push(`id=${pick(info.ids)}`);
      else if (t < 0.4) q.push(`index=${rint(0, info.hsize)}`);
      if (kind === 'download') {
        q.push(`download=${encodeURIComponent(pick(['plot.svg', 'pä.svg', 'a"b.png', 'x']))}`);
        req.download = true;
      }
      req.path = '/plot' + (q.length ? '?' + q.join('&') : '');
      break;
    }
    case 'invalid': {
      req.route = 'plot';
      req.invalid = true;
      req.path = '/plot?' + pick(['width=0&height=10', 'width=abc', 'height=-1', 'zoom=0', 'zoom=1000', 'width=10001', 'width=9000&height=9000', 'zoom=nan&width=10&height=10']);
      break;
    }
    case 'remove': {
      const t = rnd();
      req.path = t < 0.4 && info.ids.length ? `/remove?id=${pick(info.ids)}` : `/remove?index=${rint(0, info.hsize)}`;
      break;
    }
    case 'clear':
      req.path = '/clear';
      break;
    case 'static':
      req.path = '/' + (staticFiles ? pick(staticFiles) : 'index.html');
      req.tokenMode = 'none';
      break;
    case 'notfound':
      req.path = pick(['/nope.xyz', '/..%2f..%2fetc', '/state/extra', '/plot/1']);
      break;
    case 'badtoken':
      req.path = pick(['/state', '/plots', '/plot', '/remove?index=0', '/clear']);
      req.tokenMode = pick(['none', 'wrong']);
      break;
    default:
      throw new Error(kind);
  }
  req.fullPath = prefix + req.path;
  return req;
}

const MUTATING = new Set(['remove', 'clear']);
let inFlightMutations = 0;

function context(dev, req, extra = {}) {
  return { dev: dev.key, port: dev.port, path: req ? req.fullPath : undefined, ...extra };
}

// Classifies a transport outcome; failures only while the device is open.
function transportProblem(dev, r, what, req) {
  if (r.outcome === 'timeout') {
    failure('timeout', `${what}: no response within ${BOUND_MS / 1000} s`, context(dev, req, { ms: r.ms }));
    return true;
  }
  if (r.outcome === 'malformed') {
    failure('malformed', `${what}: ${r.error}`, context(dev, req));
    return true;
  }
  if (r.outcome !== 'ok') {
    if (deviceOpen(dev.key)) {
      failure(r.outcome, `${what}: connection ${r.outcome} (${r.error ?? 'no error'}) after ${r.ms} ms`, context(dev, req));
    } else {
      toleratedCount++;
      count(`tolerated_${r.outcome}`);
    }
    return true;
  }
  return false;
}

function cat(req, res) {
  let c = req.route;
  if (c === 'plot') c = req.width ? (req.renderer === 'svg' ? 'plot_size' : 'plot_size_' + req.renderer) : 'plot_stored';
  return `${c}:${res ? res.status : 'x'}`;
}

async function simple(dev, kind) {
  const req = makeRequest(dev, kind);
  const info = devInfo(dev.key);
  const floor = info.upid;
  const mut = MUTATING.has(req.route);
  if (mut) inFlightMutations++;
  let r;
  try {
    r = await exchange(dev, [requestText(dev, req.fullPath, { tokenMode: req.tokenMode })]);
  } finally {
    if (mut) inFlightMutations--;
  }
  count(`req_${req.route}`);
  if (transportProblem(dev, r, req.route, req)) return;
  const res = r.responses[0];
  latency(cat(req, res), r.ms);
  count(`status_${res.status}`);
  if (req.route === 'state') stateLines.push(`${now() - r.ms},${r.ms},${dev.key}`);
  if (req.route === 'live' && res.status === 200) learnStatic(res.body.toString('utf8'));
  const err = validate(req, res, info, floor);
  if (err) {
    if (deviceOpen(dev.key)) failure('invalid_response', err, context(dev, req, { status: res.status, ms: r.ms }));
    else count('tolerated_invalid');
  }
}

async function pipeline(dev) {
  const kinds = Array.from({ length: rint(2, 5) }, () => pickw([['state', 4], ['plots', 2], ['plot', 3], ['info', 1]]));
  const reqs = kinds.map((k) => makeRequest(dev, k));
  const info = devInfo(dev.key);
  const floor = info.upid;
  const text = reqs.map((q) => requestText(dev, q.fullPath, { tokenMode: q.tokenMode, close: false })).join('');
  const r = await exchange(dev, [text], { expect: reqs.length });
  count('req_pipeline');
  latency(`pipeline:${r.outcome}`, r.ms);
  if (r.outcome === 'short') {
    const last = r.responses[r.responses.length - 1];
    if (!/close/i.test(last.headers.connection ?? '') && deviceOpen(dev.key)) {
      failure('pipeline_cut', `${r.responses.length}/${reqs.length} responses, last without Connection: close`, context(dev, null, { paths: reqs.map((q) => q.fullPath) }));
    }
    count('pipeline_short');
  } else if (transportProblem(dev, r, 'pipeline', reqs[0])) return;
  r.responses.forEach((res, i) => {
    const err = validate(reqs[i], res, info, floor);
    if (err && deviceOpen(dev.key)) failure('pipeline_response', `response ${i + 1}/${reqs.length}: ${err}`, context(dev, reqs[i], { status: res.status, paths: reqs.map((q) => q.fullPath) }));
  });
}

async function split(dev) {
  const req = makeRequest(dev, pickw([['state', 3], ['plot', 3], ['plots', 1], ['live', 1]]));
  const info = devInfo(dev.key);
  const floor = info.upid;
  const text = requestText(dev, req.fullPath, { tokenMode: req.tokenMode });
  const cuts = Array.from({ length: rint(1, 3) }, () => rint(1, text.length - 1)).sort((a, b) => a - b);
  const chunks = [];
  let last = 0;
  for (const c of cuts) {
    if (c > last) chunks.push(text.slice(last, c));
    last = c;
  }
  chunks.push(text.slice(last));
  const r = await exchange(dev, chunks, { gapMs: () => rint(1, 300) });
  count('req_split');
  if (transportProblem(dev, r, 'split', req)) return;
  const res = r.responses[0];
  latency(`split:${res.status}`, r.ms);
  const err = validate(req, res, info, floor);
  if (err && deviceOpen(dev.key)) failure('split_response', err, context(dev, req, { status: res.status, chunks: chunks.length }));
}

async function slow(dev) {
  const req = makeRequest(dev, pickw([['plot', 3], ['live', 1], ['download', 1]]));
  const info = devInfo(dev.key);
  const r = await exchange(dev, [requestText(dev, req.fullPath, { tokenMode: req.tokenMode })], { slow: true });
  count('req_slow');
  if (transportProblem(dev, r, 'slow', req)) return;
  const res = r.responses[0];
  latency(`slow:${res.status}`, r.ms);
  const err = validate(req, res, info, -1);
  if (err && deviceOpen(dev.key)) failure('slow_response', err, context(dev, req, { status: res.status, ms: r.ms }));
}

async function abort(dev) {
  const req = makeRequest(dev, pickw([['state', 2], ['plot', 4], ['plots', 1], ['live', 1], ['download', 1]]));
  const text = requestText(dev, req.fullPath, { tokenMode: req.tokenMode });
  const u = rnd();
  const chunks = u < 0.2 ? [text.slice(0, rint(1, text.length - 1))] : [text];
  const opts = u < 0.6 ? { abortAfterMs: rint(0, 300) } : { abortOnData: true };
  if (u < 0.2) opts.abortAfterMs = rint(0, 500);
  await exchange(dev, chunks, opts);
  count('req_abort');
}

// Several requests on one connection, each sent after the previous answer.
async function sequential(dev) {
  const info = devInfo(dev.key);
  const n = rint(2, 6);
  await new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port: dev.port });
    const parser = new ResponseParser();
    let i = 0;
    let req = null;
    let floor = -1;
    let t0 = 0;
    let finished = false;
    let sockErr = null;
    const end = (problem, type = 'sequential') => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      sock.destroy();
      // a missing answer counts whether or not the device is still open
      if (problem && (type === 'timeout' || deviceOpen(dev.key))) failure(type, problem, context(dev, req, { request: i }));
      else if (problem) count('tolerated_sequential');
      resolve();
    };
    const timer = setTimeout(() => end(`sequential: no response within ${BOUND_MS / 1000} s`, 'timeout'), BOUND_MS);
    const next = () => {
      if (i >= n) return end(null);
      req = makeRequest(dev, pickw([['state', 3], ['plots', 2], ['plot', 2], ['info', 1]]));
      floor = info.upid;
      t0 = now();
      sock.write(requestText(dev, req.fullPath, { tokenMode: req.tokenMode, close: false }));
    };
    sock.on('connect', next);
    sock.on('data', (d) => {
      parser.push(d);
      if (parser.error) return end(`malformed: ${parser.error}`);
      while (parser.responses.length) {
        const res = parser.responses.shift();
        latency(`sequential:${res.status}`, now() - t0);
        const err = validate(req, res, info, floor);
        if (err) return end(err);
        i++;
        if (/close/i.test(res.headers.connection ?? '')) return end(null);
        next();
      }
    });
    sock.on('error', (e) => {
      sockErr = e.code ?? e.message;
    });
    // Closed with a request unanswered: only after "Connection: close"
    // (handled above) is that expected, as in pipeline().
    sock.on('close', () => {
      if (i >= n) return end(null);
      if (req === null) return end(`connection failed (${sockErr ?? 'closed'})`, sockErr === 'ECONNREFUSED' ? 'refused' : 'closed');
      if (parser.partial()) return end(`response ${i + 1}/${n} truncated`, 'truncated');
      end(`closed without answering request ${i + 1}/${n} and without Connection: close (${sockErr ?? 'no error'})`, 'sequential_cut');
    });
  });
  count('req_sequential');
}

async function garbage(dev) {
  const text = pick([
    'GARBAGE\r\n\r\n',
    'GET /state HTTP/9.9\r\n\r\n',
    'GET /state HTTP/1.1\r\nContent-Length: abc\r\n\r\n',
    'GET ' + '/a'.repeat(5000) + ' HTTP/1.1\r\nHost: x\r\n\r\n',
    'POST /state HTTP/1.1\r\nHost: x\r\nContent-Length: 5\r\n\r\nhello',
    '\x00\x01\x02\x03\r\n\r\n',
  ]);
  const r = await exchange(dev, [text]);
  count('req_garbage');
  if (r.outcome === 'timeout') failure('timeout', `garbage ${JSON.stringify(text.slice(0, 30))}: no response or close within bound`, context(dev, null));
  if (r.outcome === 'ok' && r.responses[0].status === 500) failure('invalid_response', 'garbage: status 500', context(dev, null));
}

// WebSockets -------------------------------------------------------------------

function wsFrame(opcode, payload) {
  const p = Buffer.from(payload);
  const mask = crypto.randomBytes(4);
  let head;
  if (p.length < 126) head = Buffer.from([0x80 | opcode, 0x80 | p.length]);
  else {
    head = Buffer.from([0x80 | opcode, 0x80 | 126, p.length >> 8, p.length & 0xff]);
  }
  const masked = Buffer.from(p.map((b, i) => b ^ mask[i % 4]));
  return Buffer.concat([head, mask, masked]);
}

async function websocket(dev) {
  const info = devInfo(dev.key);
  const prefix = rnd() < 0.25 ? pick(PREFIXES.slice(3)) : '';
  const bad = rnd() < 0.05;
  const tokenMode = bad ? 'none' : rnd() < 0.5 ? 'header' : 'query';
  const key = crypto.randomBytes(16).toString('base64');
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  const holdMs = pickw([[rint(50, 500), 3], [rint(500, 5000), 3], [rint(5000, 20000), 1]]);
  const t0 = now();
  count('req_ws');
  await new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port: dev.port });
    const parser = new ResponseParser();
    let upgraded = false;
    let buf = Buffer.alloc(0);
    let finished = false;
    let closeSent = false;
    let pongWanted = 0;
    let upidSeen = -1;
    let oversized = false;
    const timers = [];
    const end = (problem, type = 'ws') => {
      if (finished) return;
      finished = true;
      timers.forEach(clearTimeout);
      sock.destroy();
      if (problem) {
        if (deviceOpen(dev.key)) failure(type, problem, { dev: dev.key, port: dev.port, prefix, ms: now() - t0 });
        else count('tolerated_ws');
      }
      resolve();
    };
    timers.push(setTimeout(() => end(`no handshake or close within ${BOUND_MS / 1000} s`, 'timeout'), BOUND_MS));
    sock.on('connect', () => {
      const q = tokenMode === 'query' ? `?token=${dev.token}` : '';
      const lines = [
        `GET ${prefix}/${q} HTTP/1.1`,
        `Host: 127.0.0.1:${dev.port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13',
      ];
      if (tokenMode === 'header') lines.push(`X-HTTPGD-TOKEN: ${dev.token}`);
      sock.write(lines.join('\r\n') + '\r\n\r\n');
    });
    const onFrames = () => {
      while (buf.length >= 2) {
        const op = buf[0] & 0x0f;
        if (buf[1] & 0x80) return end('server frame is masked');
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          off = 10;
        }
        if (buf.length < off + len) return;
        const payload = buf.subarray(off, off + len);
        buf = buf.subarray(off + len);
        if (op === 1) {
          count('ws_text');
          let s;
          try {
            s = JSON.parse(payload.toString('utf8'));
          } catch {
            return end(`invalid JSON frame ${payload.toString('utf8').slice(0, 80)}`);
          }
          if (!isState(s)) return end(`bad state frame ${payload.toString('utf8').slice(0, 80)}`);
          if (s.upid < upidSeen) note('ws_upid_back', `${dev.key}: ${s.upid} after ${upidSeen}`);
          upidSeen = Math.max(upidSeen, s.upid);
          info.upid = Math.max(info.upid, s.upid);
        } else if (op === 10) {
          pongWanted = 0;
          count('ws_pong');
        } else if (op === 8) {
          count('ws_close_frame');
          if (!closeSent && !oversized && deviceOpen(dev.key)) note('ws_server_close_frame_open', `${dev.key} after ${now() - t0} ms`);
          return end(null);
        } else if (op === 9) {
          sock.write(wsFrame(10, payload));
        }
      }
    };
    sock.on('data', (d) => {
      if (!upgraded) {
        parser.push(d);
        if (parser.error) return end(`handshake: ${parser.error}`, 'malformed');
        if (!parser.responses.length) return;
        const res = parser.responses[0];
        latency(`ws_handshake:${res.status}`, now() - t0);
        if (bad) return end(res.status === 101 ? 'upgrade without token' : null);
        if (res.status !== 101) return end(`handshake status ${res.status}`);
        if (res.headers['sec-websocket-accept'] !== accept) return end('bad Sec-WebSocket-Accept');
        upgraded = true;
        buf = parser.buf;
        // hold, poke, then close one of several ways
        const poke = () => {
          if (finished) return;
          const u = rnd();
          if (u < 0.4) {
            sock.write(wsFrame(9, 'ping'));
            pongWanted = now();
          } else if (u < 0.6) sock.write(wsFrame(1, 'hello'));
          else if (u < 0.63) {
            oversized = true;
            sock.write(wsFrame(1, 'x'.repeat(2000)));
          }
          timers.push(setTimeout(poke, rint(100, 3000)));
        };
        timers.push(setTimeout(poke, rint(10, 1000)));
        timers.push(
          setTimeout(() => {
            if (finished) return;
            if (pongWanted && now() - pongWanted > 10000 && deviceOpen(dev.key)) count('ws_pong_missing');
            if (rnd() < 0.5) {
              closeSent = true;
              sock.write(wsFrame(8, Buffer.from([0x03, 0xe8])));
              timers.push(setTimeout(() => end(null), 5000));
            } else end(null);
          }, holdMs),
        );
        onFrames();
        return;
      }
      buf = Buffer.concat([buf, d]);
      onFrames();
    });
    sock.on('error', () => {});
    sock.on('close', () => {
      if (finished) return;
      if (!upgraded) return end(bad ? null : parser.partial() ? 'handshake truncated' : 'closed before handshake');
      if (!closeSent && !oversized) {
        if (deviceOpen(dev.key)) note('ws_closed_by_server_open', `${dev.key} after ${now() - t0} ms, hold ${holdMs} ms`);
        else count('ws_closed_by_server_closing');
      }
      end(null);
    });
  });
}

// Lanes ----------------------------------------------------------------------

const SCENARIOS = [
  ['state', 20],
  ['plots', 8],
  ['plot', 25],
  ['download', 3],
  ['invalid', 2],
  ['remove', 3],
  ['clear', 0.3],
  ['renderers', 1],
  ['info', 1],
  ['live', 1.5],
  ['static', 1.5],
  ['notfound', 1],
  ['badtoken', 1.5],
  ['ws', 5],
  ['pipeline', 4],
  ['split', 3],
  ['slow', 2],
  ['abort', 4],
  ['sequential', 2],
  ['garbage', 0.5],
];

const stopFile = path.join(OUT, 'stop');
let stopping = false;

async function lane() {
  while (!stopping) {
    readServer();
    const devs = openDevices();
    if (!devs.length) {
      await sleep(50);
      continue;
    }
    const dev = pick(devs);
    let kind = pickw(SCENARIOS);
    if (MUTATING.has(kind) && !server.mutate) kind = 'state';
    try {
      switch (kind) {
        case 'ws':
          await websocket(dev);
          break;
        case 'pipeline':
          await pipeline(dev);
          break;
        case 'split':
          await split(dev);
          break;
        case 'slow':
          await slow(dev);
          break;
        case 'abort':
          await abort(dev);
          break;
        case 'sequential':
          await sequential(dev);
          break;
        case 'garbage':
          await garbage(dev);
          break;
        default:
          await simple(dev, kind);
      }
    } catch (e) {
      failure('client_bug', `${kind}: ${e.stack}`);
    }
    if (rnd() < 0.3) await sleep(rint(0, 50));
  }
}

// Acknowledges an exact phase once no remove or clear is in flight.
let acked = -1;
function ackLoop() {
  readServer();
  if (!server.mutate && server.epoch > acked && inFlightMutations === 0) {
    acked = server.epoch;
    const f = path.join(OUT, `ack-${ID}.txt`);
    fs.writeFileSync(f + '.tmp', String(acked));
    try {
      fs.renameSync(f + '.tmp', f);
    } catch {
      acked = -1;
    }
  }
  if (stateLines.length) {
    fs.appendFileSync(stateFile, stateLines.join('\n') + '\n');
    stateLines = [];
  }
  if (fs.existsSync(stopFile)) stopping = true;
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

async function main() {
  fs.writeFileSync(failuresFile, '');
  fs.writeFileSync(stateFile, '');
  const t = setInterval(ackLoop, 50);
  ackLoop();
  await Promise.all(Array.from({ length: LANES }, lane));
  clearInterval(t);
  ackLoop();
  const lat = {};
  for (const [k, v] of Object.entries(latencies)) {
    v.sort((a, b) => a - b);
    lat[k] = { n: v.length, p50: percentile(v, 50), p90: percentile(v, 90), p99: percentile(v, 99), max: v[v.length - 1] };
  }
  fs.writeFileSync(path.join(OUT, `client-${ID}.json`), JSON.stringify({ id: ID, failures: failureCount, tolerated: toleratedCount, counts, latencies: lat, raw: latencies }));
  process.exit(0);
}

main();
