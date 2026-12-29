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

export interface BatchCurveInput {
  id: string;
  yNorm: Float64Array;
  presentMask: Uint8Array;
}

export interface BatchScanResult {
  hitsByCurve: Record<string, SeedCandidateHit[]>;
  trialsByCurve: Record<string, number>;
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
  if (!Number.isFinite(denom) || denom < 1e-12) return { norm: out, ok: false };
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

function pushHit(topHits: SeedCandidateHit[], hit: SeedCandidateHit, minKeepR: number, limit: number): void {
  const absR = Math.abs(hit.r);
  if (!Number.isFinite(absR) || absR < minKeepR) return;
  const idx = topHits.findIndex(
    (h) =>
      h.generator === hit.generator &&
      h.seed === hit.seed &&
      h.offset === hit.offset &&
      h.filter === hit.filter
  );
  if (idx >= 0) {
    if (absR > Math.abs(topHits[idx].r)) {
      topHits[idx] = hit;
      topHits.sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
    }
    return;
  }
  if (topHits.length < limit || absR > Math.abs(topHits[topHits.length - 1].r)) {
    topHits.push(hit);
    topHits.sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
    if (topHits.length > limit) topHits.pop();
  }
}

interface PreparedTarget {
  kind: 'sg' | 'exp' | 'diff1';
  unit: Float64Array;
  mask: Uint8Array;
  fftRe?: Float64Array;
  fftIm?: Float64Array;
}

interface PreparedCurve {
  id: string;
  n: number;
  mask: Uint8Array;
  targets: PreparedTarget[];
  expUnit?: Float64Array;
  scanSmoothed: boolean;
  minKeepR: number;
  topRawHits: SeedCandidateHit[];
  topSmoothHits: SeedCandidateHit[];
  trials: number;
  streamLen: number;
  fftLen: number;
}

/**
 * Single-source-of-truth multi-curve batched PRNG scanner.
 * Generates each (generator, seed) stream ONCE and tests every curve simultaneously.
 */
export function scanSeedShardBatch(
  curves: BatchCurveInput[],
  seeds: number[],
  generators: GeneratorId[],
  options: { fftArbitraryOffset: boolean; maxBlocks?: number; smoothBlocks?: number }
): BatchScanResult {
  const maxBlocks = options.maxBlocks ?? 6;
  const fftArbitraryOffset = options.fftArbitraryOffset;

  const hitsByCurve: Record<string, SeedCandidateHit[]> = {};
  const trialsByCurve: Record<string, number> = {};
  for (const c of curves) {
    hitsByCurve[c.id] = [];
    trialsByCurve[c.id] = 0;
  }
  if (curves.length === 0 || seeds.length === 0 || generators.length === 0) {
    return { hitsByCurve, trialsByCurve };
  }

  const prepared: PreparedCurve[] = [];
  let maxStreamLen = 0;
  let maxFftLen = 0;

  for (const c of curves) {
    const n = c.yNorm.length;
    if (n < 15) continue;
    const det = computeDetrendResiduals(c.yNorm, c.presentMask);
    if (det.isDegenerate) continue;

    const targets: PreparedTarget[] = [];
    const sgN = normalizeMasked(det.sgResidual, c.presentMask);
    if (sgN.ok) targets.push({ kind: 'sg', unit: sgN.norm, mask: c.presentMask });
    const expN = normalizeMasked(det.expResidual, c.presentMask);
    if (expN.ok) targets.push({ kind: 'exp', unit: expN.norm, mask: c.presentMask });

    const scanSmoothed = det.ac1 > 0.35;
    if (scanSmoothed) {
      const dMask = new Uint8Array(c.presentMask);
      dMask[0] = 0;
      const d1N = normalizeMasked(det.diff1Residual, dMask);
      if (d1N.ok) targets.push({ kind: 'diff1', unit: d1N.norm, mask: dMask });
    }
    if (targets.length === 0) continue;

    // Guarantee streamLen >= n even for very long curves (N > 2048) in FFT mode
    const streamLen = fftArbitraryOffset
      ? Math.max(n, Math.max(800, Math.min(2048, maxBlocks * n)))
      : maxBlocks * n;
    if (streamLen > maxStreamLen) maxStreamLen = streamLen;

    let fftLen = 1;
    if (fftArbitraryOffset) {
      while (fftLen < streamLen + n) fftLen <<= 1;
      if (fftLen > maxFftLen) maxFftLen = fftLen;
      const allOnes = new Uint8Array(n).fill(1);
      for (const tgt of targets) {
        const raw =
          tgt.kind === 'sg'
            ? det.sgResidual
            : tgt.kind === 'exp'
              ? det.expResidual
              : det.diff1Residual;
        const fn = normalizeMasked(raw, allOnes);
        if (fn.ok) {
          const tRe = new Float64Array(fftLen);
          const tIm = new Float64Array(fftLen);
          tRe.set(fn.norm);
          fftRadix2(tRe, tIm, false);
          tgt.fftRe = tRe;
          tgt.fftIm = tIm;
        }
      }
    }

    prepared.push({
      id: c.id,
      n,
      mask: c.presentMask,
      targets,
      expUnit: expN.ok ? expN.norm : undefined,
      scanSmoothed,
      minKeepR: Math.max(0.32, Math.min(0.60, 4.0 / Math.sqrt(n))),
      topRawHits: [],
      topSmoothHits: [],
      trials: 0,
      streamLen,
      fftLen,
    });
  }

  if (prepared.length === 0) {
    return { hitsByCurve, trialsByCurve };
  }

  // Note: cumsum random walks are detected cleanly in i.i.d. innovation space via tgt.kind === 'diff1'
  // (never scanned in level space where random walks spuriously correlate at |r| ~ 0.85).
  const smoothFilters: NoiseFilterId[] = ['ma3', 'ma5', 'ma7', 'ma9', 'ema08', 'ema09'];
  const smoothBlocks = Math.min(options.smoothBlocks ?? 3, maxBlocks);
  const sRe = fftArbitraryOffset ? new Float64Array(maxFftLen) : new Float64Array(0);
  const sIm = fftArbitraryOffset ? new Float64Array(maxFftLen) : new Float64Array(0);
  const winNorm = fftArbitraryOffset ? new Float64Array(maxStreamLen) : new Float64Array(0);

  for (const gen of generators) {
    for (const seed of seeds) {
      const stream = generateStream(gen, seed, maxStreamLen);

      for (const pc of prepared) {
        const n = pc.n;
        if (fftArbitraryOffset) {
          const L = pc.streamLen;
          const nOff = L - n + 1;
          let s1 = 0;
          let s2 = 0;
          for (let i = 0; i < n; i++) {
            s1 += stream[i];
            s2 += stream[i] * stream[i];
          }
          winNorm[0] = Math.sqrt(Math.max(s2 - (s1 * s1) / n, 0));
          for (let off = 1; off < nOff; off++) {
            const oldV = stream[off - 1];
            const newV = stream[off + n - 1];
            s1 += newV - oldV;
            s2 += newV * newV - oldV * oldV;
            winNorm[off] = Math.sqrt(Math.max(s2 - (s1 * s1) / n, 0));
          }

          const fl = pc.fftLen;
          const subRe = sRe.subarray(0, fl);
          const subIm = sIm.subarray(0, fl);
          for (const tgt of pc.targets) {
            if (!tgt.fftRe || !tgt.fftIm) continue;
            pc.trials += nOff;
            subRe.fill(0);
            subIm.fill(0);
            for (let i = 0; i < L; i++) subRe[i] = stream[i];
            fftRadix2(subRe, subIm, false);
            for (let i = 0; i < fl; i++) {
              const a = subRe[i];
              const b = subIm[i];
              const cc = tgt.fftRe[i];
              const dd = -tgt.fftIm[i];
              subRe[i] = a * cc - b * dd;
              subIm[i] = a * dd + b * cc;
            }
            fftRadix2(subRe, subIm, true);
            let bestOff = 0;
            let bestAbs = -1;
            for (let off = 0; off < nOff; off++) {
              const wn = winNorm[off];
              if (wn < 1e-12) continue;
              const r = subRe[off] / wn;
              if (Math.abs(r) > bestAbs) {
                bestAbs = Math.abs(r);
                bestOff = off;
              }
            }
            if (bestAbs >= pc.minKeepR) {
              const exactR = pearsonWithUnitTarget(tgt.unit, tgt.mask, stream, bestOff);
              pushHit(
                pc.topRawHits,
                {
                  generator: gen,
                  seed,
                  offset: bestOff,
                  // diff1 matching raw PRNG stream implies cumulative random walk (cumsum)!
                  filter: tgt.kind === 'diff1' ? 'cumsum' : 'raw',
                  residualKind: tgt.kind,
                  r: exactR,
                  sign: exactR >= 0 ? 1 : -1,
                },
                pc.minKeepR,
                8
              );
            }
          }
        } else {
          for (let b = 0; b < maxBlocks; b++) {
            const off = b * n;
            if (off + n > pc.streamLen) break;
            for (const tgt of pc.targets) {
              pc.trials++;
              const r = pearsonWithUnitTarget(tgt.unit, tgt.mask, stream, off);
              if (Math.abs(r) >= pc.minKeepR) {
                pushHit(
                  pc.topRawHits,
                  {
                    generator: gen,
                    seed,
                    offset: off,
                    // diff1 matching raw PRNG stream implies cumulative random walk (cumsum)!
                    filter: tgt.kind === 'diff1' ? 'cumsum' : 'raw',
                    residualKind: tgt.kind,
                    r,
                    sign: r >= 0 ? 1 : -1,
                  },
                  pc.minKeepR,
                  8
                );
              }
            }
          }
        }

        if (pc.scanSmoothed && pc.expUnit) {
          for (let b = 0; b < smoothBlocks; b++) {
            const off = b * n;
            if (off + n > pc.streamLen) break;
            const slice = stream.subarray(off, off + n);
            for (const filt of smoothFilters) {
              const filtered = applyNoiseFilter(slice, filt);
              pc.trials++;
              const r = pearsonWithUnitTarget(pc.expUnit, pc.mask, filtered, 0);
              if (Math.abs(r) >= pc.minKeepR) {
                pushHit(
                  pc.topSmoothHits,
                  {
                    generator: gen,
                    seed,
                    offset: off,
                    filter: filt,
                    residualKind: 'exp',
                    r,
                    sign: r >= 0 ? 1 : -1,
                  },
                  pc.minKeepR,
                  4
                );
              }
            }
          }
        }
      }
    }
  }

  for (const pc of prepared) {
    const combined = [...pc.topRawHits, ...pc.topSmoothHits].sort(
      (a, b) => Math.abs(b.r) - Math.abs(a.r)
    );
    hitsByCurve[pc.id] = combined;
    trialsByCurve[pc.id] = pc.trials;
  }
  return { hitsByCurve, trialsByCurve };
}

export function scanSeedShard(
  y: Float64Array,
  mask: Uint8Array,
  seeds: number[],
  generators: GeneratorId[],
  options: { fftArbitraryOffset: boolean; maxBlocks?: number; smoothBlocks?: number }
): ScanShardResult {
  const res = scanSeedShardBatch(
    [{ id: 'single', yNorm: y, presentMask: mask }],
    seeds,
    generators,
    options
  );
  return {
    topHits: res.hitsByCurve.single ?? [],
    trialsEvaluated: res.trialsByCurve.single ?? 0,
  };
}
