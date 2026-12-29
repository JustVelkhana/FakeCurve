import { generateStream, type GeneratorId } from '../prng/index.ts';
import { computeDetrendResiduals } from './detrend.ts';

export type NoiseFilterId = 'raw' | 'ma3' | 'ma5' | 'ma7' | 'ma9' | 'ema08' | 'ema09' | 'cumsum';

export interface SeedCandidateHit {
  generator: GeneratorId;
  seed: number;
  offset: number;
  filter: NoiseFilterId;
  residualKind: 'sg' | 'exp' | 'diff1';
  r: number;
  sign: 1 | -1;
}

export interface ScanShardResult {
  topHits: SeedCandidateHit[];
  trialsEvaluated: number;
}

/** Apply a deterministic smoothing/accumulation filter to a raw PRNG vector of length N. */
export function applyNoiseFilter(raw: Float64Array, filter: NoiseFilterId): Float64Array {
  const n = raw.length;
  if (filter === 'raw') return raw;
  const out = new Float64Array(n);

  if (filter === 'cumsum') {
    let acc = 0;
    for (let i = 0; i < n; i++) {
      acc += raw[i];
      out[i] = acc;
    }
    return out;
  }

  if (filter === 'ema08' || filter === 'ema09') {
    const alpha = filter === 'ema08' ? 0.8 : 0.9;
    let u = 0;
    for (let i = 0; i < n; i++) {
      u = alpha * u + (1 - alpha) * raw[i];
      out[i] = u;
    }
    return out;
  }

  // Symmetric moving average (mode='same', matching boundary mean)
  const w = filter === 'ma3' ? 3 : filter === 'ma5' ? 5 : filter === 'ma7' ? 7 : 9;
  const half = Math.floor(w / 2);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    let cnt = 0;
    const lo = Math.max(0, i - half);
    const hi = Math.min(n - 1, i + half);
    for (let k = lo; k <= hi; k++) {
      sum += raw[k];
      cnt++;
    }
    out[i] = sum / cnt;
  }
  return out;
}

function normalizeMasked(vec: Float64Array, mask: Uint8Array): { norm: Float64Array; ok: boolean } {
  const n = vec.length;
  let sum = 0;
  let cnt = 0;
  for (let i = 0; i < n; i++) {
    if (mask[i]) {
      sum += vec[i];
      cnt++;
    }
  }
  const out = new Float64Array(n);
  if (cnt < 5) return { norm: out, ok: false };
  const mean = sum / cnt;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    if (mask[i]) {
      const d = vec[i] - mean;
      out[i] = d;
      s2 += d * d;
    }
  }
  const denom = Math.sqrt(s2);
  if (denom < 1e-12) return { norm: out, ok: false };
  for (let i = 0; i < n; i++) {
    if (mask[i]) out[i] /= denom;
  }
  return { norm: out, ok: true };
}

/** Exact Pearson r between pre-normalized zero-mean unit-norm target and arbitrary slice of stream. */
function pearsonWithUnitTarget(
  targetUnit: Float64Array,
  mask: Uint8Array,
  cand: Float64Array,
  offset: number
): number {
  const n = targetUnit.length;
  let sum = 0;
  let cnt = 0;
  for (let i = 0; i < n; i++) {
    if (mask[i]) {
      sum += cand[offset + i];
      cnt++;
    }
  }
  const mean = sum / cnt;
  let dot = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    if (mask[i]) {
      const d = cand[offset + i] - mean;
      dot += targetUnit[i] * d;
      s2 += d * d;
    }
  }
  const denom = Math.sqrt(s2);
  return denom > 1e-12 ? dot / denom : 0;
}

/** In-place iterative Radix-2 Cooley-Tukey FFT (inverse=false for forward, true for IFFT). */
function fftRadix2(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;
  // Bit-reversal permutation
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let tmp = re[i]; re[i] = re[j]; re[j] = tmp;
      tmp = im[i]; im[i] = im[j]; im[j] = tmp;
    }
  }
  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (sign * 2 * Math.PI) / len;
    const wlenRe = Math.cos(ang);
    const wlenIm = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextWRe = wRe * wlenRe - wIm * wlenIm;
        wIm = wRe * wlenIm + wIm * wlenRe;
        wRe = nextWRe;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

/**
 * Exact O(L log L) sliding-window Pearson correlation of stream[off..off+N-1] against
 * a pre-normalized (zero-mean, unit-L2-norm) template of length N across ALL offsets 0..L-N.
 */
function bestOffsetViaFft(
  stream: Float64Array,
  targetUnit: Float64Array,
  fftLen: number,
  targetFftRe: Float64Array,
  targetFftIm: Float64Array,
  sRe: Float64Array,
  sIm: Float64Array,
  winNorm: Float64Array
): { bestOffset: number; bestR: number } {
  const L = stream.length;
  const N = targetUnit.length;
  const nOff = L - N + 1;

  sRe.fill(0);
  sIm.fill(0);
  sRe.set(stream);
  fftRadix2(sRe, sIm, false);

  // Cross-correlation: IFFT(FFT(stream) * conj(FFT(target)))
  for (let i = 0; i < fftLen; i++) {
    const a = sRe[i];
    const b = sIm[i];
    const c = targetFftRe[i];
    const d = -targetFftIm[i]; // complex conjugate
    sRe[i] = a * c - b * d;
    sIm[i] = a * d + b * c;
  }
  fftRadix2(sRe, sIm, true);

  let bestOff = 0;
  let bestAbs = -1;
  let bestR = 0;
  for (let off = 0; off < nOff; off++) {
    const denom = winNorm[off];
    if (denom < 1e-12) continue;
    const r = sRe[off] / denom;
    const ar = Math.abs(r);
    if (ar > bestAbs) {
      bestAbs = ar;
      bestR = r;
      bestOff = off;
    }
  }
  return { bestOffset: bestOff, bestR };
}

function precomputeWindowNorms(stream: Float64Array, N: number, out: Float64Array): void {
  const L = stream.length;
  const nOff = L - N + 1;
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < N; i++) {
    const v = stream[i];
    s1 += v;
    s2 += v * v;
  }
  out[0] = Math.sqrt(Math.max(s2 - (s1 * s1) / N, 0));
  for (let off = 1; off < nOff; off++) {
    const oldV = stream[off - 1];
    const newV = stream[off + N - 1];
    s1 += newV - oldV;
    s2 += newV * newV - oldV * oldV;
    out[off] = Math.sqrt(Math.max(s2 - (s1 * s1) / N, 0));
  }
}

export function scanSeedShard(
  y: Float64Array,
  mask: Uint8Array,
  seeds: number[],
  generators: GeneratorId[],
  options: { fftArbitraryOffset: boolean; maxBlocks?: number }
): ScanShardResult {
  const n = y.length;
  if (n < 15 || seeds.length === 0 || generators.length === 0) {
    return { topHits: [], trialsEvaluated: 0 };
  }

  const detrend = computeDetrendResiduals(y, mask);
  if (detrend.isDegenerate) {
    return { topHits: [], trialsEvaluated: 0 };
  }

  // Build active normalized target residual vectors
  const targets: Array<{ kind: 'sg' | 'exp' | 'diff1'; unit: Float64Array; mask: Uint8Array }> = [];
  const sgN = normalizeMasked(detrend.sgResidual, mask);
  if (sgN.ok) targets.push({ kind: 'sg', unit: sgN.norm, mask });
  const expN = normalizeMasked(detrend.expResidual, mask);
  if (expN.ok) targets.push({ kind: 'exp', unit: expN.norm, mask });

  // Always include diff1 if autocorrelated (catches cumsum/random walk!)
  const scanSmoothed = detrend.ac1 > 0.35;
  if (scanSmoothed) {
    const dMask = new Uint8Array(mask);
    dMask[0] = 0;
    const d1N = normalizeMasked(detrend.diff1Residual, dMask);
    if (d1N.ok) targets.push({ kind: 'diff1', unit: d1N.norm, mask: dMask });
  }

  if (targets.length === 0) {
    return { topHits: [], trialsEvaluated: 0 };
  }

  const maxBlocks = options.maxBlocks ?? 6;
  const streamLen = options.fftArbitraryOffset
    ? Math.max(800, Math.min(2048, maxBlocks * n))
    : maxBlocks * n;

  // Prepare FFT scratch buffers if arbitrary-offset FFT mode is enabled
  let fftLen = 1;
  const targetFfts: Array<{ kind: 'sg' | 'exp' | 'diff1'; re: Float64Array; im: Float64Array; fullUnit: Float64Array }> = [];
  let sRe = new Float64Array(0);
  let sIm = new Float64Array(0);
  let winNorm = new Float64Array(0);

  if (options.fftArbitraryOffset) {
    while (fftLen < streamLen + n) fftLen <<= 1;
    sRe = new Float64Array(fftLen);
    sIm = new Float64Array(fftLen);
    winNorm = new Float64Array(streamLen - n + 1);
    const allOnes = new Uint8Array(n).fill(1);
    for (const tgt of targets) {
      const rawVec =
        tgt.kind === 'sg'
          ? detrend.sgResidual
          : tgt.kind === 'exp'
            ? detrend.expResidual
            : detrend.diff1Residual;
      const fullNorm = normalizeMasked(rawVec, allOnes);
      if (!fullNorm.ok) continue;
      const tRe = new Float64Array(fftLen);
      const tIm = new Float64Array(fftLen);
      tRe.set(fullNorm.norm);
      fftRadix2(tRe, tIm, false);
      targetFfts.push({ kind: tgt.kind, re: tRe, im: tIm, fullUnit: fullNorm.norm });
    }
  }

  const smoothFilters: NoiseFilterId[] = ['ma3', 'ma5', 'ma7', 'ma9', 'ema08', 'ema09', 'cumsum'];
  const smoothBlocks = Math.min(3, maxBlocks);

  // Keep top 12 hits (min threshold scales with N to avoid keeping garbage)
  const minKeepR = Math.max(0.32, Math.min(0.60, 4.0 / Math.sqrt(n)));
  const topHits: SeedCandidateHit[] = [];
  let trialsEvaluated = 0;

  const maybeAddHit = (hit: SeedCandidateHit) => {
    const absR = Math.abs(hit.r);
    if (!Number.isFinite(absR) || absR < minKeepR) return;
    // Deduplicate same (generator, seed, offset, filter) keeping highest |r|
    const existingIdx = topHits.findIndex(
      (h) =>
        h.generator === hit.generator &&
        h.seed === hit.seed &&
        h.offset === hit.offset &&
        h.filter === hit.filter
    );
    if (existingIdx >= 0) {
      if (absR > Math.abs(topHits[existingIdx].r)) {
        topHits[existingIdx] = hit;
        topHits.sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
      }
      return;
    }
    if (topHits.length < 12 || absR > Math.abs(topHits[topHits.length - 1].r)) {
      topHits.push(hit);
      topHits.sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
      if (topHits.length > 12) topHits.pop();
    }
  };

  for (const gen of generators) {
    for (const seed of seeds) {
      const stream = generateStream(gen, seed, streamLen);

      if (options.fftArbitraryOffset) {
        precomputeWindowNorms(stream, n, winNorm);
        const nOff = streamLen - n + 1;
        for (const tf of targetFfts) {
          trialsEvaluated += nOff;
          const { bestOffset, bestR } = bestOffsetViaFft(
            stream,
            tf.fullUnit,
            fftLen,
            tf.re,
            tf.im,
            sRe,
            sIm,
            winNorm
          );
          if (Math.abs(bestR) >= minKeepR) {
            // Re-evaluate exact masked Pearson r at bestOffset
            const matchedTarget = targets.find((t) => t.kind === tf.kind)!;
            const exactR = pearsonWithUnitTarget(matchedTarget.unit, matchedTarget.mask, stream, bestOffset);
            maybeAddHit({
              generator: gen,
              seed,
              offset: bestOffset,
              filter: 'raw',
              residualKind: tf.kind,
              r: exactR,
              sign: exactR >= 0 ? 1 : -1,
            });
          }
        }
      } else {
        // Fast block-offset scan: 0, N, 2N, ..., (maxBlocks-1)*N
        for (let b = 0; b < maxBlocks; b++) {
          const off = b * n;
          if (off + n > streamLen) break;
          for (const tgt of targets) {
            trialsEvaluated++;
            const r = pearsonWithUnitTarget(tgt.unit, tgt.mask, stream, off);
            if (Math.abs(r) >= minKeepR) {
              maybeAddHit({
                generator: gen,
                seed,
                offset: off,
                filter: 'raw',
                residualKind: tgt.kind,
                r,
                sign: r >= 0 ? 1 : -1,
              });
            }
          }
        }
      }

      // Smoothed/correlated noise pass when residual shows strong autocorrelation
      if (scanSmoothed && expN.ok) {
        for (let b = 0; b < smoothBlocks; b++) {
          const off = b * n;
          if (off + n > streamLen) break;
          const slice = stream.subarray(off, off + n);
          for (const filt of smoothFilters) {
            const filtered = applyNoiseFilter(slice, filt);
            trialsEvaluated++;
            const r = pearsonWithUnitTarget(expN.norm, mask, filtered, 0);
            if (Math.abs(r) >= minKeepR) {
              maybeAddHit({
                generator: gen,
                seed,
                offset: off,
                filter: filt,
                residualKind: 'exp',
                r,
                sign: r >= 0 ? 1 : -1,
              });
            }
          }
        }
      }
    }
  }

  return { topHits, trialsEvaluated };
}
