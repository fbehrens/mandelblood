// One wasm instance per worker. Tasks: init, orbit (compute the reference), path (receive it), tile.
let wasm, path, pathFloats, out;

const alloc = (bytes) => {
  const p = wasm.blood_alloc(bytes, 16) >>> 0;
  if (!p) throw new Error('out of wasm memory');
  return p;
};
const floats = (p, n) => new Float64Array(wasm.memory.buffer, p, n);

function limbs(words) {
  const p = alloc(words.length * 4);
  new Uint32Array(wasm.memory.buffer, p, words.length).set(words);
  return p;
}

const tasks = {
  async init({ module, tile }) {
    wasm = (await WebAssembly.instantiate(module, {})).exports;
    wasm.__wasm_call_ctors?.();
    out = alloc(tile * tile * 16);
    return {};
  },
  orbit({ x, y, maxIter }) {
    const n = x.words.length, size = 2 * (maxIter + 1);
    const px = limbs(x.words), py = limbs(y.words), p = alloc(size * 8);
    const points = wasm.mandel_orbit(x.neg, px, n, y.neg, py, n, maxIter, p, size) >>> 0;
    const data = floats(p, points * 2).slice();
    wasm.blood_free(px, n * 4);
    wasm.blood_free(py, n * 4);
    wasm.blood_free(p, size * 8);
    return { data };
  },
  path({ data }) {
    if (path) wasm.blood_free(path, pathFloats * 8);
    pathFloats = data.length;
    path = alloc(pathFloats * 8);
    floats(path, pathFloats).set(data);
  },
  tile({ refX, refY, left, top, step, w, h, maxIter }) {
    const t = performance.now();
    const n = w * h * 4;
    const iterations = wasm.mandel_tile(path, pathFloats, refX, refY, left, top, step, w, h, maxIter, out, n);
    const pixels = new Float32Array(wasm.memory.buffer, out, n).slice();
    return { pixels, iterations, ms: performance.now() - t };
  },
};

onmessage = async ({ data: msg }) => {
  try {
    const result = await tasks[msg.task](msg);
    if (result) postMessage(result, [result.pixels ?? result.data].filter(Boolean).map((a) => a.buffer));
  } catch (e) {
    postMessage({ error: String(e) });
  }
};
