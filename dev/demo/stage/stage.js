// Stage page: a terminal pane, a minimal browser frame with the real viewer
// in an iframe, and a drawn mouse pointer (headless Chromium draws none).
// record.mjs drives it through window.stage.
'use strict';

const $ = (id) => document.getElementById(id);
const lines = $('term-lines');
const pointer = $('pointer');
const viewer = $('viewer');

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Just enough R highlighting: strings, numbers, comments.
function highlight(src) {
  const re = /("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?)|(#.*$)|(\b\d+(?:\.\d+)?\b)/g;
  let out = '';
  let last = 0;
  for (const m of src.matchAll(re)) {
    out += esc(src.slice(last, m.index));
    const cls = m[1] ? 's' : m[2] ? 'c' : 'n';
    out += `<span class="${cls}">${esc(m[0])}</span>`;
    last = m.index + m[0].length;
  }
  return out + esc(src.slice(last));
}

let input = null; // { el, prompt, text }
const caret = document.createElement('span');
caret.className = 'caret';

function addLine(cls) {
  const el = document.createElement('div');
  el.className = 'line ' + (cls || '');
  lines.appendChild(el);
  return el;
}

function renderInput() {
  input.el.innerHTML = `<span class="p">${input.prompt} </span>${highlight(input.text)}`;
  input.el.appendChild(caret);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

window.stage = {
  setSplit(px) {
    document.documentElement.style.setProperty('--term-w', `${Math.round(px)}px`);
  },
  split() {
    return $('term').getBoundingClientRect().width;
  },
  dividerActive(on) {
    $('divider').classList.toggle('active', on);
  },
  // Divider and pointer together, for a drag step.
  dragTo(px, y) {
    window.stage.setSplit(px);
    const { x } = window.stage.divider();
    window.stage.pointer(x, y, { down: true, resizing: true });
    return { x, y };
  },
  divider() {
    const r = $('divider').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  },

  prompt(kind = '>') {
    input = { el: addLine(), prompt: kind, text: '' };
    renderInput();
  },
  // Types text at the prompt: about `cps` characters per second with
  // seeded jitter, a little slower after spaces and punctuation.
  async type(text, { cps = 16, seed = 1 } = {}) {
    const r = rng(seed);
    lines.classList.add('typing');
    for (const ch of text) {
      input.text += ch;
      renderInput();
      let ms = (1000 / cps) * (0.6 + 0.8 * r());
      if (/[ ,(+]/.test(ch)) ms *= 1.25;
      await sleep(ms);
    }
    lines.classList.remove('typing');
  },
  // Enter: the input line loses the caret.
  enter() {
    caret.remove();
    input = null;
  },
  print(text) {
    for (const l of text.split('\n')) addLine('out').textContent = l;
  },
  clear() {
    lines.textContent = '';
  },

  async open(url, shown) {
    $('url-text').textContent = shown;
    await new Promise((resolve) => {
      viewer.onload = resolve;
      viewer.src = url;
    });
    viewer.classList.add('shown');
  },
  download(name) {
    $('download-name').textContent = name;
    $('download').hidden = false;
  },

  pointer(x, y, { down = false, shown = true, resizing = false } = {}) {
    // hot spot: the arrow's tip, or the middle of the resize arrows
    const [hx, hy] = resizing ? [8.5, 10.2] : [1.7, 1.3];
    pointer.style.left = `${x - hx}px`;
    pointer.style.top = `${y - hy}px`;
    pointer.classList.toggle('down', down);
    pointer.classList.toggle('shown', shown);
    pointer.classList.toggle('resizing', resizing);
  },

  // Loop seam: fade to the start frame (empty prompt, blank browser).
  async reset() {
    document.body.classList.add('fading');
    await sleep(400);
    viewer.classList.remove('shown');
    viewer.removeAttribute('src');
    $('url-text').textContent = '';
    $('download').hidden = true;
    lines.textContent = '';
    window.stage.prompt();
    // The empty prompt is the first frame: it shows at once, no fade-in.
    lines.style.transition = 'none';
    document.body.classList.remove('fading');
    void lines.offsetWidth;
    lines.style.transition = '';
  },
};

window.stage.prompt();
