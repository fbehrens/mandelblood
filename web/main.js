import { toBig, toNum } from './view.js';
import { createPainter } from './gl.js';
import { createRenderer } from './renderer.js';

const $ = (id) => document.getElementById(id);
const canvas = $('view');
const HOME = { x: -0.65, y: 0, scale: 2.6 };
const PLACES = [
  HOME,
  { x: -0.743643887037151, y: -0.13182590420533, scale: 4e-5 },
  { x: -0.0880, y: -0.6564, scale: 0.005 },
  { x: 0.2925755, y: 0.0149977, scale: 0.004 },
  { x: -0.1011, y: -0.9563, scale: 0.05 },
];
const MIN_SCALE = 1e-240, MAX_SCALE = 6;

const fail = (e) => { console.error(e); $('error').textContent = e.message ?? e; $('error').hidden = false; };

const shared = parseHash();       // a link to a spot stays there; other visits start in Fly mode
// The whole set, but centred on the seahorses: straight ahead from HOME is only black.
let view = shared ?? place({ ...PLACES[1], scale: HOME.scale });
let velocity = 0;                 // d ln(scale) / dt
let anchor = { x: 0, y: 0 };      // zoom centre in view heights from the middle
let mode = '';                    // '', 'dive' (autopilot) or 'fly' (steered by hand)
let target = null;                // where the autopilot is heading
let fly = { way: -1, speed: 0.2, paused: false };  // way: -1 zooms in, 1 out; speed as |velocity|
let mouse = { x: 0, y: 0 };       // last pointer position, where Fly mode heads; the middle until it moves
let pan = { x: 0, y: 0 };         // steering, in view heights per second
let palette = 0;
let front = null, back = null;    // finished frames

function place(p) { return { x: toBig(p.x), y: toBig(p.y), scale: p.scale }; }

function parseHash() {
  const [x, y, scale] = location.hash.slice(1).split('_');
  const big = (s) => (s[0] === '-' ? -BigInt('0x' + s.slice(1)) : BigInt('0x' + s));
  try {
    const v = { x: big(x), y: big(y), scale: Number(scale) };
    return v.scale >= MIN_SCALE && v.scale <= MAX_SCALE && Math.abs(toNum(v.x)) < 4 && Math.abs(toNum(v.y)) < 4 ? v : null;
  } catch { return null; }
}

function saveHash() {
  history.replaceState(null, '', `#${view.x.toString(16)}_${view.y.toString(16)}_${view.scale}`);
}

function move(dx, dy) {
  const clamp = (b) => (toNum(b) > 3 ? toBig(3) : toNum(b) < -3 ? toBig(-3) : b);
  view = { ...view, x: clamp(view.x + toBig(dx * view.scale)), y: clamp(view.y + toBig(dy * view.scale)) };
}

function zoom(factor, at) {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, view.scale * factor));
  if (scale === view.scale) return void (velocity = 0);
  move(at.x * (1 - scale / view.scale), at.y * (1 - scale / view.scale));
  view.scale = scale;
}

/**
 * Picks a point to dive towards: hugging the set, with a middling escape count. The slowest pixels
 * lead into the edge of a minibrot, where the work explodes and little is left to see.
 */
function pickTarget(frame) {
  const heading = target ? offset(target, frame) : { x: 0, y: 0 };
  const near = frame.samples.filter((s) => s.n >= 0).sort((a, b) => a.d - b.d).slice(0, 400).sort((a, b) => a.n - b.n);
  if (!near.length) return;
  const middle = near[near.length >> 1].n;
  let best = -Infinity, pick;
  for (const s of near) {
    const score = -3 * Math.abs(Math.log(s.n / middle)) - 3 * Math.hypot(s.x - heading.x, s.y - heading.y) + Math.random() * 0.3;
    if (score > best) { best = score; pick = s; }
  }
  target = { x: frame.x + toBig(pick.x * frame.scale), y: frame.y + toBig(pick.y * frame.scale), pickedAt: frame.scale };
}

const offset = (p, v) => ({ x: toNum(p.x - v.x) / v.scale, y: toNum(p.y - v.y) / v.scale });

function setMode(next) {
  mode = next;
  target = null;
  for (const [id, label] of [['dive', '▶ Autopilot'], ['fly', '✈ Fly']]) {
    $(id).classList.toggle('on', mode === id);
    $(id).textContent = mode === id ? '■ Stop' : label;
  }
  $('cockpit').hidden = mode !== 'fly';
  showFlight();
}

function showFlight() {
  $('speed').textContent = (fly.speed / 0.5).toFixed(1) + '×';
  $('click').textContent = fly.paused ? 'click: resume' : 'click: pause';
  $('in').classList.toggle('on', !fly.paused && fly.way < 0);
  $('out').classList.toggle('on', !fly.paused && fly.way > 0);
}

function flyOn(way) { fly.way = way; fly.paused = false; showFlight(); }

/** Stops the autopilot, which would fight manual input; Fly mode carries on. */
function takeOver() { if (mode === 'dive') setMode(''); }

function go(p) { takeOver(); velocity = 0; view = place(p); }

function onFrame(f) {
  if (front && front.scale === f.scale && front.x === f.x && front.y === f.y) painter.release(front.texture);
  else {
    if (back) painter.release(back.texture);
    back = front;
  }
  front = f;
  if (mode === 'dive' && (!target || f.scale < target.pickedAt / 6)) pickTarget(f);
  $('iter').textContent = f.maxIter.toLocaleString('en');
  $('rate').textContent = (f.rate / 1e9).toFixed(2) + ' G/s';
  $('frame').textContent = `${f.ms.toFixed(0)} ms · ${f.w}×${f.h}`;
  $('bits').textContent = `${f.bits}-bit · ${f.orbit.toLocaleString('en')} steps`;
}

function layer(f) {
  const o = offset(view, f);
  return { texture: f.texture, x: o.x, y: o.y, zoom: view.scale / f.scale };
}

/** Eases the zoom velocity, slowing dives that outrun the workers instead of flying into a blur. */
function cruise(wanted, dt) {
  const lag = front ? Math.log2(front.scale / view.scale) : 0;
  const speed = wanted < 0 ? wanted * Math.min(1, Math.max(0, 2 - lag)) : wanted;
  velocity += (speed - velocity) * (1 - Math.exp(-3 * dt));
}

function steer(dt) {
  const axis = (minus, plus) => held.has(plus) - held.has(minus);
  const ease = 1 - Math.exp(-6 * dt);
  pan.x += (axis('ArrowLeft', 'ArrowRight') * 0.6 - pan.x) * ease;
  pan.y += (axis('ArrowUp', 'ArrowDown') * 0.6 - pan.y) * ease;
  if (Math.hypot(pan.x, pan.y) < 0.002) pan = { x: 0, y: 0 };
  else move(pan.x * dt, pan.y * dt);
}

let last = performance.now(), saved = 0;
function tick(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  const ratio = devicePixelRatio || 1;
  const size = { w: Math.max(1, Math.round(innerWidth * ratio)), h: Math.max(1, Math.round(innerHeight * ratio)) };
  if (canvas.width !== size.w || canvas.height !== size.h) { canvas.width = size.w; canvas.height = size.h; }

  steer(dt);
  const zoomKey = held.has('o') - held.has('i');
  if (mode === 'dive' && target) {
    if (view.scale <= MIN_SCALE * 1.01) setMode('');
    else {
      cruise(-0.8, dt);
      anchor = offset(target, view);
      const pull = 1 - Math.exp(-0.9 * dt);
      move(anchor.x * pull, anchor.y * pull);
      anchor = offset(target, view);
    }
  } else if (mode === 'fly') {
    anchor = mouse;
    cruise(fly.paused ? 0 : fly.way * fly.speed, dt);
  } else if (zoomKey) {
    anchor = { x: 0, y: 0 };
    cruise(zoomKey, dt);
  } else velocity *= Math.exp(-5 * dt);
  if (Math.abs(velocity) > 0.005) zoom(Math.exp(velocity * dt), anchor);
  else velocity = 0;

  // Zooming out or steering, render the view we are about to reach so that the edges are filled.
  const ahead = { ...view };
  if (velocity > 0) ahead.scale = Math.min(MAX_SCALE, view.scale * Math.exp(velocity * 0.12));
  if (pan.x || pan.y) {
    ahead.x += toBig(pan.x * 0.1 * view.scale);
    ahead.y += toBig(pan.y * 0.1 * view.scale);
  }
  renderer.pump(ahead, size);
  painter.draw([front, back].filter(Boolean).map(layer), now / 1000, palette);

  const sharp = renderer.progress(view, size);
  $('progress').style.transform = `scaleX(${sharp})`;
  $('progress').classList.toggle('done', sharp === 1);
  $('sharp').textContent = sharp === 1 ? 'native' : Math.floor(sharp * 100) + ' %';

  const depth = HOME.scale / view.scale;
  $('zoom').textContent = depth < 1e6 ? depth.toFixed(depth < 10 ? 1 : 0) + '×' : depth.toExponential(1).replace(/e\+(\d+)/, (_, n) => ' · 10' + [...n].map((d) => '⁰¹²³⁴⁵⁶⁷⁸⁹'[d]).join('')) + '×';
  $('depth').style.width = Math.min(100, Math.max(0, Math.log(depth) / Math.log(HOME.scale / MIN_SCALE) * 100)) + '%';
  if (now - saved > 1000 && !dragging.size) { saveHash(); saved = now; }
  requestAnimationFrame(tick);
}

// Input
const dragging = new Map();
let press = null;                 // where the button went down, until it turns into a drag
const held = new Set();           // steering and zoom keys that are down
const toView = (e) => ({ x: (e.clientX - innerWidth / 2) / innerHeight, y: (e.clientY - innerHeight / 2) / innerHeight });

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  setMode('');
  anchor = toView(e);
  const delta = e.deltaY * (e.deltaMode ? 30 : 1) * (e.ctrlKey ? 6 : 1);
  velocity = Math.max(-6, Math.min(6, velocity + delta * 0.012));
}, { passive: false });
canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  mouse = toView(e);
  dragging.set(e.pointerId, mouse);
  press = e.button === 0 && dragging.size === 1 ? { x: e.clientX, y: e.clientY } : null;
  takeOver();
  if (mode !== 'fly') velocity = 0;
});
canvas.addEventListener('pointermove', (e) => {
  const was = dragging.get(e.pointerId), now = toView(e);
  mouse = now;
  if (!was) return;
  dragging.set(e.pointerId, now);
  if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4) press = null;
  const other = [...dragging].find(([id]) => id !== e.pointerId)?.[1];
  const share = other ? 0.5 : 1;
  move((was.x - now.x) * share, (was.y - now.y) * share);
  if (other) {
    const before = Math.hypot(was.x - other.x, was.y - other.y), after = Math.hypot(now.x - other.x, now.y - other.y);
    if (after > 0.01) zoom(before / after, { x: (now.x + other.x) / 2, y: (now.y + other.y) / 2 });
  }
});
canvas.addEventListener('pointerup', (e) => {
  dragging.delete(e.pointerId);
  if (press && mode === 'fly') { fly.paused = !fly.paused; showFlight(); }
  press = null;
});
canvas.addEventListener('pointercancel', (e) => { dragging.delete(e.pointerId); press = null; });
canvas.addEventListener('dblclick', (e) => {
  if (mode === 'fly') return;     // there, clicks pause and resume
  anchor = toView(e);
  velocity = -6;
});

const actions = {
  dive: () => { setMode(mode === 'dive' ? '' : 'dive'); if (mode && front) pickTarget(front); },
  fly: () => { flyOn(-1); setMode(mode === 'fly' ? '' : 'fly'); },
  slow: () => { fly.speed = Math.max(0.05, fly.speed / 1.25); showFlight(); },
  fast: () => { fly.speed = Math.min(4, fly.speed * 1.25); showFlight(); },
  in: () => flyOn(-1),
  out: () => flyOn(1),
  stop: () => setMode(''),
  palette: () => { palette = (palette + 1) % painter.palettes; },
  home: () => go(HOME),
  hide: () => document.body.classList.toggle('bare'),
  explain: () => { setMode(''); held.clear(); $('explainer').showModal(); $('video').play().catch(() => {}); },
};
$('explainer').addEventListener('close', () => $('video').pause());
$('explainer').addEventListener('click', (e) => { if (e.target === $('explainer')) $('explainer').close(); });
for (const id of ['dive', 'fly', 'slow', 'fast', 'in', 'out', 'palette', 'home', 'explain']) $(id).onclick = actions[id];
document.querySelectorAll('[data-place]').forEach((b) => { b.onclick = () => go(PLACES[b.dataset.place]); });
addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || $('explainer').open) return;
  if (e.key === 'Enter' && e.target.tagName === 'A') return;  // let links open
  if (/^(Arrow(Left|Right|Up|Down)|i|o)$/.test(e.key)) {
    e.preventDefault();
    held.add(e.key);
    takeOver();
  }
  const flying = mode === 'fly' ? { s: 'slow', f: 'fast', i: 'in', o: 'out' }[e.key] : undefined;
  const action = flying ?? { ' ': 'dive', Enter: 'fly', Escape: 'stop', p: 'palette', h: 'home', u: 'hide', '?': 'explain' }[e.key];
  if (action) {
    e.preventDefault();
    if (flying || !e.repeat) actions[action]();
  } else if (PLACES[e.key]) go(PLACES[e.key]);
});
addEventListener('keyup', (e) => held.delete(e.key));
addEventListener('blur', () => held.clear());

let painter, renderer;
try {
  painter = createPainter(canvas);
  const bytes = await (await fetch('mandel.wasm')).arrayBuffer();
  renderer = await createRenderer(await WebAssembly.compile(bytes), painter, onFrame, fail);
  $('threads').textContent = `${renderer.threads} × SIMD`;
  $('size').textContent = (bytes.byteLength / 1024).toFixed(1) + ' KB';
  if (!shared) setMode('fly');
  requestAnimationFrame(tick);
} catch (e) { fail(e); }
