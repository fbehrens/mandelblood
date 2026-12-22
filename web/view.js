// Deep coordinates: BigInt fixed point with FRAC fractional bits. The y axis points down.
export const FRAC = 960;
const ONE = 2 ** FRAC;

export const toBig = (x) => BigInt(Math.trunc(x * ONE));
export const toNum = (b) => Number(b) / ONE;

/** Sign and little-endian u32 limbs, keeping only the precision that `step` needs. */
export function toLimbs(b, step) {
  const n = Math.min(FRAC / 32, Math.ceil((64 - Math.log2(step)) / 32));
  let mag = (b < 0n ? -b : b) >> BigInt(FRAC - 32 * n);
  const words = new Uint32Array(n + 1);
  for (let i = 0; i <= n; i++, mag >>= 32n) words[i] = Number(mag & 0xffffffffn);
  return { neg: b < 0n ? 1 : 0, words };
}
