import { toNum, toLimbs } from './view.js';

const TILE = 64;
const LEVELS = [0.25, 0.5, 1];
const MAX_ITER = 200000;

/** Turns views into finished frames: reference orbit, tile scheduling, progressive refinement. */
export async function createRenderer(module, painter, onFrame, onError) {
  const workers = await Promise.all(Array.from({ length: Math.max(1, (navigator.hardwareConcurrency || 4) - 1) }, async () => {
    const w = new Worker('worker.js');
    await call(w, { task: 'init', module, tile: TILE });
    return w;
  }));
  const idle = [...workers];
  let ref = null;        // { x, y, data, maxIter, step }
  let job = null;        // the frame being computed
  let done = null;       // the last finished frame
  let msPerPixel = 0.0005;
  let typical = 0;       // 90th percentile of escape counts in the last frame

  function call(worker, msg) {
    return new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => (data.error ? reject(new Error(data.error)) : resolve(data));
      worker.onerror = (e) => reject(new Error(e.message));
      worker.postMessage(msg);
    });
  }

  function wantedIterations(scale) {
    const want = Math.max(400 + 50 * Math.max(0, -Math.log2(scale)), 2.5 * typical + 300);
    return Math.min(MAX_ITER, Math.round(2 ** (Math.ceil(Math.log2(want) * 2) / 2)));
  }

  async function ensureReference(v, step, maxIter) {
    const far = (a, b) => Math.abs(toNum(a - b)) > 3 * v.scale;
    const escaped = ref && ref.data.length / 2 <= ref.maxIter;
    if (ref && !far(ref.x, v.x) && !far(ref.y, v.y) && step >= ref.step && (escaped || maxIter <= ref.maxIter)) return;
    // Head room in precision and length, so that a dive reuses the orbit for a while.
    const next = { x: v.x, y: v.y, step: step / 1024, maxIter: Math.min(MAX_ITER, Math.ceil(maxIter * 1.5)) };
    const worker = idle.pop();
    try {
      const x = toLimbs(next.x, next.step), y = toLimbs(next.y, next.step);
      next.bits = (x.words.length - 1) * 32;
      next.data = (await call(worker, { task: 'orbit', x, y, maxIter: next.maxIter })).data;
    } finally {
      idle.push(worker);
    }
    ref = next;
    for (const w of workers) w.postMessage({ task: 'path', data: ref.data });
  }

  async function run(v, size, level) {
    const w = Math.ceil(size.w * level), h = Math.ceil(size.h * level);
    const step = v.scale / h, maxIter = wantedIterations(v.scale);
    const frame = { ...v, w, h, level, maxIter, size, computed: 0, cancelled: false };
    job = frame;
    await ensureReference(v, step, maxIter);
    const began = performance.now();
    const left = toNum(v.x - ref.x) - (w / 2) * step, top = toNum(v.y - ref.y) - (h / 2) * step;
    const refX = toNum(ref.x), refY = toNum(ref.y);
    const tiles = [];
    for (let y = 0; y < h; y += TILE) for (let x = 0; x < w; x += TILE) tiles.push({ x, y, w: Math.min(TILE, w - x), h: Math.min(TILE, h - y) });
    frame.texture = painter.texture(w, h);
    frame.samples = [];
    let iterations = 0;

    await Promise.all(idle.splice(0).map(async (worker) => {
      try {
        while (tiles.length && !frame.cancelled) {
          const t = tiles.pop();
          const r = await call(worker, { task: 'tile', refX, refY, left: left + t.x * step, top: top + t.y * step, step, w: t.w, h: t.h, maxIter });
          if (frame.cancelled) break;
          painter.upload(frame.texture, t.x, t.y, t.w, t.h, r.pixels);
          iterations += r.iterations;
          frame.computed += t.w * t.h;
          for (let y = 4; y < t.h; y += 8) for (let x = 4; x < t.w; x += 8) {
            frame.samples.push({ x: (t.x + x - w / 2) / h, y: (t.y + y - h / 2) / h, n: r.pixels[(y * t.w + x) * 4], d: r.pixels[(y * t.w + x) * 4 + 3] });
          }
        }
      } finally {
        idle.push(worker);
      }
    }));
    if (frame.cancelled) return painter.release(frame.texture);

    const ms = performance.now() - began;
    msPerPixel = ms / (w * h);
    const escaped = frame.samples.map((s) => s.n).filter((n) => n >= 0).sort((a, b) => a - b);
    typical = escaped[Math.floor(escaped.length * 0.9)] ?? typical;
    Object.assign(frame, { ms, rate: iterations / ms * 1000, bits: ref.bits, orbit: ref.data.length / 2 });
    done = frame;
    onFrame(frame);
  }

  const same = (f, v, size) => f && f.x === v.x && f.y === v.y && f.scale === v.scale && f.size.w === size.w && f.size.h === size.h;

  return {
    threads: workers.length,
    /** How much of the view's native resolution is computed, from 0 to 1. */
    progress(v, size) {
      const finished = same(done, v, size) ? done.level ** 2 : 0;
      const running = job && same(job, v, size) ? job.computed / (size.w * size.h) : 0;
      return Math.min(1, Math.max(finished, running));
    },
    /** Call every animation frame with the view to show; starts or cancels work as needed. */
    pump(v, size) {
      if (job) {
        // A sharp frame is only worth finishing while the view stands still.
        if (job.level > job.quick && !same(job, v, size)) job.cancelled = true;
        return;
      }
      const quick = LEVELS.findLast((l) => l * l * size.w * size.h * msPerPixel < 60) ?? LEVELS[0];
      let level = quick;
      if (same(done, v, size)) {
        if (done.level === 1 && wantedIterations(v.scale) <= done.maxIter) return;
        level = 1;
      }
      const running = run(v, size, level);
      job.quick = quick;
      running.catch(onError).finally(() => { job = null; });
    },
  };
}
