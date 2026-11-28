// Concurrency stress test for httpgd and unigd.
//
// Starts an R session that runs httpgd (stress.R) and drives it step by step,
// client processes that hammer the servers (client.mjs), and a watchdog.
// Fails on R crashes or hangs, invariant violations, bad or missing
// responses, slow /state while R is busy and sanitizer reports.
//
//   node tests/stress/run.mjs [--duration 300] [--clients 4] [--lanes 8]
//     [--seed N] [--out DIR] [--r PATH] [--interrupts yes|no]
//     [--sanitizer asan|tsan|ubsan] [--state-p99 0.5] [--state-max 10]
//     [--bound 70] [--step-timeout 120] [--ggplot yes|no]
//
// --bound: seconds a request may take; --step-timeout: seconds without
// output from R before it counts as hung (backtrace with gdb, then killed).
// A request open for 30 s also triggers a backtrace (stuck-backtrace-*.txt).
// Device events and slow steps are in events.jsonl.
//
// R must find httpgd and unigd (set R_LIBS). --r is the R executable
// (default: R, or Rterm.exe under R_HOME on Windows). --sanitizer preloads
// the runtime into R (packages built with -fsanitize=...) and collects its
// reports. Exit status 1 on any failure; details in <out>/summary.json.

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const defaults = {
  duration: 300,
  clients: 4,
  lanes: 8,
  seed: String(Date.now() % 1000000),
  out: '',
  r: '',
  interrupts: process.platform === 'win32' ? 'no' : 'yes',
  sanitizer: '',
  'state-p99': 0.5,
  'state-max': 10,
  'step-timeout': 120,
  bound: 70,
  ggplot: 'yes',
};
const opt = { ...defaults };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(argv[i]);
  if (!m || !(m[1] in defaults)) {
    console.error(`unknown argument ${argv[i]}`);
    process.exit(2);
  }
  opt[m[1]] = m[2] ?? argv[++i];
}
for (const k of ['duration', 'clients', 'lanes', 'state-p99', 'state-max', 'step-timeout', 'bound']) opt[k] = Number(opt[k]);
// Instrumented code is slower (TSan about 10x on large raster renders), so
// the limits are wider unless given.
const slowdown = { asan: [4, 1], ubsan: [2, 1], tsan: [10, 3] }[opt.sanitizer] ?? [1, 1];
for (const [k, f] of [['state-p99', slowdown[0]], ['state-max', slowdown[0]], ['bound', slowdown[1]], ['step-timeout', slowdown[1]]]) {
  if (!argv.some((a) => a.startsWith('--' + k))) opt[k] *= f;
}
const OUT = path.resolve(opt.out || fs.mkdtempSync(path.join(os.tmpdir(), 'httpgd-stress-')));
// Output of an earlier run is replaced; any other non-empty directory is
// refused, so a mistyped --out never wipes files.
const MARKER = '.httpgd-stress-output';
fs.mkdirSync(OUT, { recursive: true });
const existing = fs.readdirSync(OUT);
if (existing.length && !existing.includes(MARKER)) {
  console.error(`--out ${OUT} is not empty and holds no earlier stress test output; refusing to clear it`);
  process.exit(2);
}
for (const f of existing) fs.rmSync(path.join(OUT, f), { recursive: true, force: true });
fs.writeFileSync(path.join(OUT, MARKER), '');

const log = (...a) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1).padStart(6)}s]`, ...a);
const T0 = Date.now();
const failures = [];
const fail = (type, detail, extra = {}) => {
  failures.push({ source: 'harness', type, detail, ...extra });
  log(`FAIL ${type}: ${detail}`);
};

function rCommand() {
  if (opt.r) {
    // R.exe on Windows is a launcher; Rterm.exe is the process to talk to.
    // R.home("bin") is bin/x64 already; R_HOME/bin has a launcher too.
    if (process.platform === 'win32' && /[\\/]R(\.exe)?$/i.test(opt.r)) {
      const dir = path.dirname(opt.r);
      for (const term of [path.join(dir, 'Rterm.exe'), path.join(dir, 'x64', 'Rterm.exe')]) {
        if (fs.existsSync(term)) return term;
      }
      console.error(`no Rterm.exe next to ${opt.r}: killing R would only stop the launcher`);
      process.exit(2);
    }
    return opt.r;
  }
  if (process.platform === 'win32' && process.env.R_HOME) return path.join(process.env.R_HOME, 'bin', 'x64', 'Rterm.exe');
  return 'R';
}

function sanitizerEnv() {
  const env = {};
  if (!opt.sanitizer) return env;
  const lib = { asan: 'libasan.so', tsan: 'libtsan.so', ubsan: 'libubsan.so' }[opt.sanitizer];
  if (!lib) throw new Error(`unknown sanitizer ${opt.sanitizer}`);
  const cc = process.env.CC || 'gcc';
  const so = execFileSync(cc, [`-print-file-name=${lib}`], { encoding: 'utf8' }).trim();
  env.LD_PRELOAD = [so, process.env.LD_PRELOAD].filter(Boolean).join(':');
  const logp = (n) => path.join(OUT, n);
  env.ASAN_OPTIONS = `detect_leaks=0:alloc_dealloc_mismatch=0:detect_odr_violation=0:log_path=${logp('asan.log')}:print_suppressions=0`;
  env.UBSAN_OPTIONS = `print_stacktrace=1:log_path=${logp('ubsan.log')}`;
  env.TSAN_OPTIONS = `log_path=${logp('tsan.log')}:second_deadlock_stack=1:report_signal_unsafe=0:history_size=4:exitcode=0`;
  // <name>.supp next to this script; the asan build includes ubsan.
  const supps = { asan: ['asan', 'ubsan'], tsan: ['tsan'], ubsan: ['ubsan'] }[opt.sanitizer];
  for (const name of supps) {
    const supp = path.join(HERE, `${name}.supp`);
    if (fs.existsSync(supp)) env[`${name.toUpperCase()}_OPTIONS`] += `:suppressions=${supp}`;
  }
  return env;
}

// R session ------------------------------------------------------------------

// The R front end is a shell script, and shells crash with libtsan
// preloaded: with a sanitizer, R's binary runs directly with the
// environment the front end would set.
function rDirect(cmd) {
  const code = 'for (n in c("R_HOME", "R_SHARE_DIR", "R_INCLUDE_DIR", "R_DOC_DIR", "R_ARCH", "LD_LIBRARY_PATH")) cat(n, "=", Sys.getenv(n), "\\n", sep = "")';
  const out = execFileSync(cmd, ['--vanilla', '-s', '-e', code], { encoding: 'utf8' });
  const env = Object.fromEntries(out.split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  return { cmd: path.join(env.R_HOME, 'bin', 'exec', env.R_ARCH ?? '', 'R'), env };
}

let rCmd = rCommand();
let rEnv = { ...process.env, R_DEFAULT_DEVICE: 'pdf' };
if (opt.sanitizer && process.platform !== 'win32') {
  const d = rDirect(rCmd);
  rCmd = d.cmd;
  rEnv = { ...rEnv, ...d.env };
}
rEnv = { ...rEnv, ...sanitizerEnv() };
const R = spawn(rCmd, ['--no-echo', '--no-save', '--no-restore', '--quiet'], {
  cwd: OUT,
  env: rEnv,
  stdio: ['pipe', 'pipe', 'pipe'],
});
const sessionLog = fs.createWriteStream(path.join(OUT, 'session.log'));
let rExit = null;
const rExited = new Promise((resolve) =>
  R.on('exit', (code, signal) => {
    rExit = { code, signal, time: Date.now() };
    fs.writeFileSync(path.join(OUT, 'stop'), ''); // clients stop too
    resolve();
  }),
);
R.on('error', (e) => {
  fail('r_spawn', e.message);
  process.exit(1);
});

let lastBeat = Date.now();
let lastLine = '';
let ready = null;
let done = false;
let steps = 0;
let finishing = false;
const stepTimes = {};
let partial = '';
R.stdout.on('data', (d) => {
  sessionLog.write(d);
  partial += d.toString('utf8');
  const lines = partial.split(/\r?\n/);
  partial = lines.pop();
  for (const line of lines) onLine(line);
});
R.stderr.on('data', (d) => sessionLog.write(d));

const send = (cmd) => {
  if (!R.stdin.destroyed) R.stdin.write(cmd + '\n');
};

let wantSteps = true;
function onLine(line) {
  if (!line.startsWith('@@')) return;
  lastBeat = Date.now();
  lastLine = line;
  if (line.startsWith('@@READY')) {
    ready = line;
    log(line);
    send('.stress$step()');
  } else if (line.startsWith('@@STEP')) {
    steps++;
    const [, , name, secs] = line.split(' ');
    const s = (stepTimes[name] ??= { n: 0, total: 0, max: 0 });
    s.n++;
    s.total += Number(secs);
    s.max = Math.max(s.max, Number(secs));
    if (wantSteps) send('.stress$step()');
    else if (!finishing) {
      finishing = true;
      send('.stress$finish()');
    }
  } else if (line.startsWith('@@DONE')) {
    done = true;
    log(line);
    send('q("no")');
    R.stdin.end();
  } else if (line.startsWith('@@FAIL')) {
    log(line);
  }
}

const rStr = (s) => JSON.stringify(s.replace(/\\/g, '/'));
send(`source(${rStr(path.join(HERE, 'stress.R'))})`);
send(`.stress$init(${rStr(OUT)}, seed = ${Number(opt.seed)}, clients = ${opt.clients}, ggplot = ${opt.ggplot === 'yes' ? 'TRUE' : 'FALSE'})`);

// Watchdog -------------------------------------------------------------------

let hung = false;
function backtrace() {
  if (process.platform === 'win32') return 'no debugger on Windows';
  try {
    return execFileSync('gdb', ['-p', String(R.pid), '-batch', '-ex', 'set pagination off', '-ex', 'thread apply all bt'], {
      encoding: 'utf8',
      timeout: 60000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    return `gdb failed: ${e.message}\n${e.stdout ?? ''}`;
  }
}

function checkHang() {
  if (rExit || hung) return;
  const quiet = (Date.now() - lastBeat) / 1000;
  if (quiet > opt['step-timeout']) {
    hung = true;
    const bt = backtrace();
    fs.writeFileSync(path.join(OUT, 'hang-backtrace.txt'), bt);
    fail('r_hang', `no output from R for ${quiet.toFixed(0)} s; last line: ${lastLine}`, {
      serverJson: safeRead(path.join(OUT, 'server.json')),
    });
    R.kill('SIGKILL');
  }
}
// setImmediate: R's output that is already waiting is read first.
const watchdog = setInterval(() => setImmediate(checkHang), 1000);

// A request without an answer for 30 s: what the server threads are doing
// (first two times).
let stuckDumps = 0;
const stuckWatch = setInterval(() => {
  if (rExit || stuckDumps >= 2) return;
  for (let i = 1; i <= opt.clients; i++) {
    const s = safeRead(path.join(OUT, `client-${i}.notes.jsonl`)) ?? '';
    const n = (s.match(/"stuck_request"/g) ?? []).length;
    if (n > stuckDumps) {
      stuckDumps++;
      log(`request stuck for 30 s (client ${i}); taking a backtrace`);
      fs.writeFileSync(path.join(OUT, `stuck-backtrace-${stuckDumps}.txt`), backtrace());
      return;
    }
  }
}, 2000);

function safeRead(f) {
  try {
    return fs.readFileSync(f, 'utf8');
  } catch {
    return null;
  }
}

// Interrupts (POSIX only): SIGINT at random times during the steps.
let interrupts = 0;
function scheduleInterrupt() {
  if (opt.interrupts !== 'yes' || process.platform === 'win32') return;
  setTimeout(() => {
    if (rExit || !wantSteps || !ready) return;
    interrupts++;
    fs.appendFileSync(path.join(OUT, 'interrupts.txt'), `${Date.now() / 1000}\n`);
    R.kill('SIGINT');
    scheduleInterrupt();
  }, 5000 + Math.random() * 25000);
}

// Clients --------------------------------------------------------------------

const clients = [];
async function waitFor(cond, ms) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 100));
  }
  return true;
}

function startClients() {
  for (let i = 1; i <= opt.clients; i++) {
    const out = fs.createWriteStream(path.join(OUT, `client-${i}.log`));
    const c = spawn(process.execPath, [path.join(HERE, 'client.mjs'), '--id', String(i), '--out', OUT, '--lanes', String(opt.lanes), '--seed', String(Number(opt.seed) * 100 + i), '--bound', String(opt.bound)], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    c.stdout.pipe(out);
    c.stderr.pipe(out);
    const rec = { id: i, proc: c, exit: null };
    rec.exited = new Promise((resolve) =>
      c.on('exit', (code, signal) => {
        rec.exit = { code, signal };
        resolve();
      }),
    );
    clients.push(rec);
  }
}

// Analysis -------------------------------------------------------------------

function readJsonl(f) {
  const s = safeRead(f);
  if (!s) return [];
  return s
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return { type: 'unparsable', detail: l };
      }
    });
}

function pct(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}
const dist = (v) => {
  v.sort((a, b) => a - b);
  return { n: v.length, p50: pct(v, 50), p90: pct(v, 90), p99: pct(v, 99), max: v.length ? v[v.length - 1] : null };
};

// Sanitizer reports in the log files and in R's stderr (session.log): the
// first line and the stack lines after it.
function sanitizerReports() {
  const start = /(ERROR|WARNING): (Address|Thread|Undefined|Leak)Sanitizer|runtime error:/;
  const reports = [];
  const scan = (file, text) => {
    let cur = null;
    const flush = () => {
      if (!cur) return;
      const body = cur.lines.join('\n');
      // first frame outside the sanitizer's interceptors
      const frame = (/#\d+ (?:0x[0-9a-f]+ in )?((?!memcpy|memset|memmove|<null>)[^\n]*)/.exec(body) ?? [, ''])[1];
      reports.push({ file, head: cur.head, frame: frame.slice(0, 200), ours: /unigd|httpgd|crow|asio/i.test(body), text: body.slice(0, 20000) });
      cur = null;
    };
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith('@@')) continue;
      if (start.test(line)) {
        flush();
        cur = { head: line.replace(/^==\d+==/, '').trim(), lines: [line] };
      } else if (cur) {
        if (/^\s*(#\d+|SUMMARY|Read of|Write of|Previous|Location|Mutex|Thread|  )|^={5,}|^\s*$/.test(line) && cur.lines.length < 400) cur.lines.push(line);
        else flush();
      }
    }
    flush();
  };
  for (const f of fs.readdirSync(OUT)) {
    if (/^(asan|ubsan|tsan)\.log\./.test(f)) scan(f, fs.readFileSync(path.join(OUT, f), 'utf8'));
  }
  scan('session.log', safeRead(path.join(OUT, 'session.log')) ?? '');
  return reports;
}

function analyze() {
  const summary = { options: opt, out: OUT, steps, interrupts, ready, rExit, hung, seconds: (Date.now() - T0) / 1000 };
  const all = [...failures];
  if (!ready) all.push({ source: 'harness', type: 'r_start', detail: 'R session did not become ready' });
  if (rExit && !done && !hung) {
    all.push({ source: 'harness', type: 'r_crash', detail: `R exited (code ${rExit.code}, signal ${rExit.signal}) before finishing`, tail: (safeRead(path.join(OUT, 'session.log')) ?? '').slice(-6000) });
  }
  if (rExit && done && rExit.code !== 0) all.push({ source: 'harness', type: 'r_exit', detail: `R exit code ${rExit.code}, signal ${rExit.signal}` });
  for (const f of readJsonl(path.join(OUT, 'session-failures.jsonl'))) all.push({ source: 'session', ...f });
  summary.session = JSON.parse(safeRead(path.join(OUT, 'session.json')) ?? 'null');
  // R's own output besides the @@ lines: warnings, messages
  const rOut = {};
  for (const l of (safeRead(path.join(OUT, 'session.log')) ?? '').split(/\r?\n/)) {
    // sanitizer stack frames are reported separately
    if (l && !l.startsWith('@@') && !/^\s+#\d+ |runtime error:|^SUMMARY: /.test(l)) rOut[l.slice(0, 160)] = (rOut[l.slice(0, 160)] ?? 0) + 1;
  }
  summary.rOutput = rOut;
  summary.stepTimes = stepTimes;

  const counts = {};
  const lat = {};
  for (const c of clients) {
    for (const f of readJsonl(path.join(OUT, `client-${c.id}.failures.jsonl`))) {
      // Connection errors once R is gone follow from that failure.
      if (rExit && !done && f.time > rExit.time - 1000 && ['refused', 'reset', 'closed', 'truncated', 'short', 'ws', 'sequential', 'sequential_cut'].includes(f.type)) {
        summary.afterRExit = (summary.afterRExit ?? 0) + 1;
        continue;
      }
      all.push({ source: `client-${c.id}`, ...f });
    }
    if (c.exit && c.exit.code !== 0) all.push({ source: `client-${c.id}`, type: 'client_exit', detail: `exit ${c.exit.code} ${c.exit.signal}`, log: (safeRead(path.join(OUT, `client-${c.id}.log`)) ?? '').slice(-3000) });
    const s = JSON.parse(safeRead(path.join(OUT, `client-${c.id}.json`)) ?? 'null');
    if (!s) {
      all.push({ source: `client-${c.id}`, type: 'client_summary', detail: 'no summary written' });
      continue;
    }
    for (const [k, v] of Object.entries(s.counts)) counts[k] = (counts[k] ?? 0) + v;
    for (const [k, v] of Object.entries(s.raw)) (lat[k] ??= []).push(...v);
  }
  summary.counts = Object.fromEntries(Object.entries(counts).sort());
  summary.latencyMs = Object.fromEntries(Object.entries(lat).sort().map(([k, v]) => [k, dist(v)]));

  // /state latency while R is busy
  const busy = readJsonl(path.join(OUT, 'busy.jsonl'));
  const states = [];
  for (const c of clients) {
    for (const l of (safeRead(path.join(OUT, `client-${c.id}.state.csv`)) ?? '').split('\n')) {
      const [t, ms] = l.split(',').map(Number);
      if (Number.isFinite(t) && Number.isFinite(ms)) states.push([t / 1000, ms / 1000]);
    }
  }
  busy.sort((a, b) => a.start - b.start);
  const inBusy = [];
  const idle = [];
  for (const [t, s] of states) {
    const b = busy.some((x) => t >= x.start && t + s <= x.end + 0.05);
    (b ? inBusy : idle).push(s);
  }
  summary.stateBusySeconds = dist(inBusy);
  summary.stateIdleSeconds = dist(idle);
  summary.busyPhases = busy.length;
  if (inBusy.length >= 20) {
    if (summary.stateBusySeconds.p99 > opt['state-p99']) all.push({ source: 'harness', type: 'state_latency', detail: `/state p99 ${summary.stateBusySeconds.p99.toFixed(3)} s while R is busy (limit ${opt['state-p99']} s)` });
  }
  const stateMax = Math.max(summary.stateBusySeconds.max ?? 0, summary.stateIdleSeconds.max ?? 0);
  if (stateMax > opt['state-max']) all.push({ source: 'harness', type: 'state_latency', detail: `/state max ${stateMax.toFixed(3)} s (limit ${opt['state-max']} s)` });

  const san = sanitizerReports();
  summary.sanitizer = san.map(({ file, head, frame, ours }) => ({ file, head, frame, ours }));
  if (san.length) {
    fs.writeFileSync(path.join(OUT, 'sanitizer-reports.txt'), san.map((r) => `### ${r.file}: ${r.head}\n${r.text}\n`).join('\n'));
  }
  for (const r of san) {
    if (r.ours || opt.sanitizer === 'asan') all.push({ source: 'sanitizer', type: opt.sanitizer || 'sanitizer', detail: `${r.head} in ${r.frame}`, file: r.file });
  }

  summary.failures = all;
  // group by type for the overview
  const byType = {};
  for (const f of all) {
    const k = f.source === 'sanitizer' ? `sanitizer: ${f.detail}` : `${f.source.replace(/-\d+$/, '')}/${f.type}`;
    (byType[k] ??= { n: 0, first: f.detail }).n++;
  }
  summary.failureTypes = byType;
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 1));
  return summary;
}

function report(s) {
  const lines = [];
  lines.push(`\n==== httpgd stress test: ${s.steps} steps, ${s.seconds.toFixed(0)} s, ${s.interrupts} interrupts, seed ${opt.seed}`);
  lines.push(`output: ${OUT}`);
  if (s.session) {
    lines.push(`devices opened: ${s.session.devices_opened}`);
    lines.push(`actions: ${JSON.stringify(s.session.counts)}`);
  }
  const reqs = Object.entries(s.counts).filter(([k]) => k.startsWith('req_'));
  lines.push(`requests: ${reqs.map(([k, v]) => `${k.slice(4)}=${v}`).join(' ')}`);
  lines.push(`statuses: ${Object.entries(s.counts).filter(([k]) => k.startsWith('status_')).map(([k, v]) => `${k.slice(7)}=${v}`).join(' ')}`);
  const other = Object.entries(s.counts).filter(([k]) => !k.startsWith('req_') && !k.startsWith('status_'));
  lines.push(`other: ${other.map(([k, v]) => `${k}=${v}`).join(' ')}`);
  lines.push('latency (ms)               n      p50      p90      p99      max');
  for (const [k, v] of Object.entries(s.latencyMs)) {
    lines.push(`  ${k.padEnd(22)} ${String(v.n).padStart(6)} ${[v.p50, v.p90, v.p99, v.max].map((x) => String(x).padStart(8)).join(' ')}`);
  }
  const f = (x) => (x === null ? '-' : x.toFixed(3));
  lines.push(`/state while R busy (s): n=${s.stateBusySeconds.n} p50=${f(s.stateBusySeconds.p50)} p99=${f(s.stateBusySeconds.p99)} max=${f(s.stateBusySeconds.max)} (${s.busyPhases} busy phases)`);
  lines.push(`/state otherwise (s):    n=${s.stateIdleSeconds.n} p50=${f(s.stateIdleSeconds.p50)} p99=${f(s.stateIdleSeconds.p99)} max=${f(s.stateIdleSeconds.max)}`);
  if (s.sanitizer.length) lines.push(`sanitizer reports: ${s.sanitizer.length} (see sanitizer-reports.txt)`);
  if (s.session && Object.keys(s.session.warnings ?? {}).length) lines.push(`R warnings: ${JSON.stringify(s.session.warnings)}`);
  const rOut = Object.entries(s.rOutput).sort((a, b) => b[1] - a[1]).slice(0, 15);
  if (rOut.length) lines.push('R output (top lines):', ...rOut.map(([k, v]) => `  ${String(v).padStart(5)} x ${k}`));
  const notes = [];
  for (const c of clients) notes.push(...readJsonl(path.join(OUT, `client-${c.id}.notes.jsonl`)));
  if (notes.length) lines.push('notes (first per type):', ...[...new Map(notes.map((n) => [n.type, n])).values()].map((n) => `  ${n.type}: ${n.detail}`));
  if (s.session && Object.keys(s.session.errors ?? {}).length) lines.push(`R errors in actions: ${JSON.stringify(s.session.errors)}`);
  if (s.failures.length) {
    lines.push(`\nFAILED: ${s.failures.length} failures`);
    for (const [k, v] of Object.entries(s.failureTypes)) {
      const what = k.startsWith('sanitizer: ') ? k : `${k}: ${v.first}`;
      lines.push(`  ${String(v.n).padStart(5)} x ${what.slice(0, 300)}`);
    }
  } else lines.push('\nPASSED');
  console.log(lines.join('\n'));
}

// Main -----------------------------------------------------------------------

(async () => {
  if (!(await waitFor(() => ready || rExit, 120000))) fail('r_start', 'R did not print @@READY within 120 s');
  if (ready && !rExit) {
    startClients();
    scheduleInterrupt();
    const end = Date.now() + opt.duration * 1000;
    await waitFor(() => Date.now() > end || rExit, opt.duration * 1000 + 1000);
    log(`duration over after ${steps} steps; stopping clients`);
    // Clients finish their requests; R keeps stepping meanwhile.
    fs.writeFileSync(path.join(OUT, 'stop'), '');
    const stopped = await waitFor(() => clients.every((c) => c.exit), (opt.bound + 20) * 1000);
    if (!stopped) {
      fail('client_stop', 'clients did not stop in time');
      for (const c of clients) if (!c.exit) c.proc.kill('SIGKILL');
    }
    wantSteps = false;
    await waitFor(() => rExit, 180000);
  }
  if (!rExit) {
    fail('r_exit', 'R did not exit after finish()');
    R.kill('SIGKILL');
  }
  await rExited;
  for (const c of clients) if (!c.exit) c.proc.kill('SIGKILL');
  await Promise.all(clients.map((c) => c.exited));
  clearInterval(watchdog);
  clearInterval(stuckWatch);
  sessionLog.end();
  const s = analyze();
  report(s);
  process.exit(s.failures.length ? 1 : 0);
})();
