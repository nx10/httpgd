// An R session driven over stdin, as in tests/stress/run.mjs: each command is
// followed by a sentinel line, and the session answers when R reaches it.
//
// R runs as an interactive session. Non-interactive R blocks in a plain read
// of stdin between commands, so the server's requests for R's main thread
// (any new plot size) wait 1.5 s and then get the stored size; interactive R
// serves them while it waits for input, as in a terminal or an IDE.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function rCommand(given) {
  if (given) {
    // R.exe on Windows is a launcher; Rterm.exe is the process to talk to.
    if (process.platform === 'win32' && /[\\/]R(\.exe)?$/i.test(given)) {
      const dir = path.dirname(given);
      for (const term of [path.join(dir, 'Rterm.exe'), path.join(dir, 'x64', 'Rterm.exe')]) {
        if (fs.existsSync(term)) return term;
      }
      throw new Error(`no Rterm.exe next to ${given}`);
    }
    return given;
  }
  if (process.platform === 'win32' && process.env.R_HOME) return path.join(process.env.R_HOME, 'bin', 'x64', 'Rterm.exe');
  return 'R';
}

export class RSession {
  constructor({ cmd, cwd, log }) {
    this.log = fs.createWriteStream(log);
    this.listeners = new Set();
    this.waiting = new Map();
    this.n = 0;
    // With --interactive --no-readline and a pipe, R on Unix prints each
    // line it reads right after the prompt ("> line" before setup.R, then
    // the line alone); Rterm --ess does not. Lines equal to the next one
    // sent are those echoes and are dropped.
    this.echoes = process.platform !== 'win32';
    this.sent = [];
    const interactive = process.platform === 'win32' ? ['--ess'] : ['--interactive', '--no-readline'];
    this.proc = spawn(cmd, ['--vanilla', '--quiet', ...interactive], {
      cwd,
      env: { ...process.env, R_DEFAULT_DEVICE: 'pdf' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stop = (err) => {
      this.dead ??= err;
      for (const w of this.waiting.values()) w.reject(err);
      this.waiting.clear();
    };
    this.exited = new Promise((resolve) => {
      this.proc.on('exit', (code, signal) => {
        stop(new Error(`R exited (code ${code}, signal ${signal}); see ${log}`));
        resolve();
      });
      // not started at all
      this.proc.on('error', (e) => {
        stop(e);
        resolve();
      });
    });
    let partial = '';
    this.proc.stdout.on('data', (d) => {
      this.log.write(d);
      partial += d.toString('utf8');
      const lines = partial.split(/\r?\n/);
      partial = lines.pop();
      for (const line of lines) this.onLine(line);
    });
    this.proc.stderr.on('data', (d) => this.log.write(d));
    // Writes after R died fail here (EPIPE) instead of crashing Node.
    this.proc.stdin.on('error', (e) => stop(new Error(`writing to R: ${e.message}`)));
  }

  onLine(line) {
    // R's first prompt is still "> "; setup.R turns prompts into @@p lines.
    if (this.echoes && this.sent.length && line.replace(/^(?:[>+] )+/, '') === this.sent[0]) {
      this.sent.shift();
      return;
    }
    const m = /^(?:[>+] )*@@(\S+)\s*(.*?)\s*$/.exec(line);
    if (!m) {
      for (const f of this.listeners) f(line);
      return;
    }
    if (m[1] === 'error') {
      const err = new Error(`R error; see ${this.log.path}`);
      this.dead = err;
      for (const w of this.waiting.values()) w.reject(err);
      this.waiting.clear();
      return;
    }
    const w = this.waiting.get(m[1]);
    if (w) {
      this.waiting.delete(m[1]);
      w.resolve(m[2]);
    }
  }

  onOutput(f) {
    this.listeners.add(f);
    return () => this.listeners.delete(f);
  }

  // Waits for the next "@@<key> <value>" line and returns the value.
  expect(key, ms = 60000) {
    if (this.dead) return Promise.reject(this.dead);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(key);
        reject(new Error(`R: no @@${key} within ${ms} ms`));
      }, ms);
      this.waiting.set(key, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
    });
  }

  send(code) {
    if (this.echoes) this.sent.push(...code.split('\n'));
    this.proc.stdin.write(code + '\n');
  }

  // Runs code as one top-level command; resolves once R is done with it.
  run(code, ms) {
    if (this.dead) return Promise.reject(this.dead);
    const key = `done${++this.n}`;
    const done = this.expect(key, ms);
    this.send(code);
    this.send(`cat("@@${key}\\n"); flush(stdout())`);
    return done;
  }

  async quit() {
    const running = this.proc.pid && this.proc.exitCode === null && this.proc.signalCode === null;
    if (running && this.proc.stdin.writable) {
      this.send('q("no")');
      this.proc.stdin.end();
    }
    const timer = setTimeout(() => this.proc.kill(), 10000);
    await this.exited;
    clearTimeout(timer);
    this.log.end();
  }
}
