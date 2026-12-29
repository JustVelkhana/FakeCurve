import { generateStream } from '../prng/index.ts';
import { applyNoiseFilter, type SeedCandidateHit } from './seedScanner.ts';
import { buildTrendBasisForFit, olsMasked, type FittedFormula } from './formulaFitter.ts';

export type VerdictLevel = 'confirmed_synthetic' | 'suspicious_stream' | 'no_hit';

export interface ControlVerification {
  verdict: VerdictLevel;
  pRaw: number;
  pAdj: number;
  trialsEvaluated: number;
  controlSeedCount: number;
  controlCorrelations: number[];
  maxControlR: number;
  bestControlSeed: number;
  nextSeedRmsNorm: number;
  nextSeedMseRatio: number;
}

/** Lanczos approximation of ln(Gamma(z)) accurate to ~15 digits for z > 0. */
function logGamma(z: number): number {
  const g = 7;
  const p = [
    0.99999999999980993,
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.13857109526572012,
    9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  const zm = z - 1;
  let x = p[0];
  for (let i = 1; i < g + 2; i++) {
    x += p[i] / (zm + i);
  }
  const t = zm + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (zm + 0.5) * Math.log(t) - t + Math.log(x);
}

/** Continued fraction for regularized incomplete beta I_x(a, b) (Numerical Recipes betacf). */
function betaCf(a: number, b: number, x: number): number {
  const MAXIT = 200;
  const EPS = 3e-14;
  const FPMIN = 1e-300;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAXIT; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

/**
 * Exact two-sided p-value for Pearson correlation r on n samples (df = n - 2).
 * Safe in log-space for extreme correlations (r -> 1, p -> 0).
 */
export function pearsonPValue(r: number, n: number): number {
  const df = n - 2;
  if (df <= 0 || !Number.isFinite(r)) return 1.0;
  const ar = Math.min(Math.abs(r), 1.0);
  if (ar === 0) return 1.0;
  if (ar >= 1.0 - 1e-15) return 0.0;

  const x = 1.0 - ar * ar; // = df / (df + t^2)
  const a = 0.5 * df;
  const b = 0.5;
  const logBt = logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1.0 - x);
  if (logBt < -700) return 0.0; // underflow safe (< 1e-304)

  const bt = Math.exp(logBt);
  if (x < (a + 1) / (a + b + 2)) {
    const val = (bt * betaCf(a, b, x)) / a;
    return Math.max(0, Math.min(1, val));
  }
  const val = 1.0 - (bt * betaCf(b, a, 1.0 - x)) / b;
  return Math.max(0, Math.min(1, val));
}

function pearsonUnitMasked(targetUnit: Float64Array, cand: Float64Array, mask: Uint8Array): number {
  const n = targetUnit.length;
  let sum = 0;
  let cnt = 0;
  for (let i = 0; i < n; i++) {
    if (mask[i]) {
      sum += cand[i];
      cnt++;
    }
  }
  const mean = sum / Math.max(cnt, 1);
  let dot = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    if (mask[i]) {
      const d = cand[i] - mean;
      dot += targetUnit[i] * d;
      s2 += d * d;
    }
  }
  const denom = Math.sqrt(s2);
  return denom > 1e-15 ? dot / denom : 0;
}

export function verifyHitWithControls(
  y: Float64Array,
  mask: Uint8Array,
  hit: SeedCandidateHit,
  fit: FittedFormula,
  trialsEvaluated: number,
  controlCount: number
): ControlVerification {
  const n = y.length;
  let nVerts = 0;
  for (let i = 0; i < n; i++) if (mask[i]) nVerts++;

  // Zero-leakage pure-trend residual (fit.trendOnly never used hit.seed)
  const resPure = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    resPure[i] = y[i] - fit.trendOnly[i];
  }

  // Exact zero-leakage pre-whitening for filtered/correlated noise families:
  // - cumsum: diff1(resPure) vs raw z (exact i.i.d. innovations, nEff = testVerts)
  // - ema08/ema09: resPure[i] - alpha*resPure[i-1] vs raw z (exact i.i.d. AR(1) innovations, nEff = testVerts)
  // - ma3/ma5/ma7/ma9: diff1(resPure) vs diff1(MA_w(z)) (lag-1 autocorr = 0, exact Bartlett factor 1 + 2*(-0.5)^2 = 1.5)
  const isCumsum = hit.filter === 'cumsum';
  const isEma = hit.filter === 'ema08' || hit.filter === 'ema09';
  const isMa = hit.filter.startsWith('ma');
  const emaAlpha = hit.filter === 'ema08' ? 0.8 : 0.9;

  const testVec = new Float64Array(n);
  const testMask = new Uint8Array(n);
  let testVerts = 0;
  if (isCumsum || isMa) {
    for (let i = 1; i < n; i++) {
      if (mask[i] && mask[i - 1]) {
        testVec[i] = resPure[i] - resPure[i - 1];
        testMask[i] = 1;
        testVerts++;
      }
    }
  } else if (isEma) {
    for (let i = 1; i < n; i++) {
      if (mask[i] && mask[i - 1]) {
        testVec[i] = resPure[i] - emaAlpha * resPure[i - 1];
        testMask[i] = 1;
        testVerts++;
      }
    }
  } else {
    for (let i = 0; i < n; i++) {
      if (mask[i]) {
        testVec[i] = resPure[i];
        testMask[i] = 1;
        testVerts++;
      }
    }
  }

  let meanTest = 0;
  for (let i = 0; i < n; i++) {
    if (testMask[i]) meanTest += testVec[i];
  }
  meanTest /= Math.max(testVerts, 1);
  let norm2 = 0;
  const targetUnit = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    if (testMask[i]) {
      const d = testVec[i] - meanTest;
      targetUnit[i] = d;
      norm2 += d * d;
    }
  }
  const norm = Math.sqrt(norm2);
  if (norm > 1e-15) {
    for (let i = 0; i < n; i++) if (testMask[i]) targetUnit[i] /= norm;
  }

  const buildWhitenedCand = (rawSlice: Float64Array): Float64Array => {
    if (isCumsum || isEma || hit.filter === 'raw') return rawSlice;
    const filtered = applyNoiseFilter(rawSlice, hit.filter);
    const diff = new Float64Array(n);
    for (let i = 1; i < n; i++) diff[i] = filtered[i] - filtered[i - 1];
    return diff;
  };

  // Evaluate controlCount distinct control seeds in the EXACT same pre-whitened space
  const controlCorrelations: number[] = [];
  let maxControlR = 0;
  let bestControlSeed = 0;
  let s = 0;
  const needLen = hit.offset + n;
  while (controlCorrelations.length < controlCount) {
    if (s !== hit.seed) {
      const stream = generateStream(hit.generator, s, needLen);
      const cand = buildWhitenedCand(stream.subarray(hit.offset, needLen));
      const r = pearsonUnitMasked(targetUnit, cand, testMask);
      controlCorrelations.push(r);
      if (Math.abs(r) > maxControlR) {
        maxControlR = Math.abs(r);
        bestControlSeed = s;
      }
    }
    s++;
  }

  // Compute seed + 1 refitted RMS & MSE degradation ratio
  const nextSeed = hit.seed + 1;
  const zNextFull = generateStream(hit.generator, nextSeed, needLen);
  const zNext = applyNoiseFilter(zNextFull.subarray(hit.offset, needLen), hit.filter);
  let nextSeedRmsNorm = fit.rmsNorm;

  if (fit.kind === 'stream_only') {
    const olsNext = olsMasked([new Float64Array(n).fill(1), zNext], resPure, mask);
    nextSeedRmsNorm = olsNext ? Math.sqrt(olsNext.sse / Math.max(nVerts, 1)) : fit.rmsNorm;
  } else {
    const basis = buildTrendBasisForFit(fit, n);
    const olsNext = olsMasked([...basis, zNext], y, mask);
    nextSeedRmsNorm = olsNext ? Math.sqrt(olsNext.sse / Math.max(nVerts, 1)) : fit.rmsNorm;
  }

  const nextSeedMseRatio =
    fit.rmsNorm > 1e-12
      ? Math.min(1e12, (nextSeedRmsNorm / fit.rmsNorm) ** 2)
      : nextSeedRmsNorm > 1e-9
        ? 1e12
        : 1.0;

  let nEff = testVerts;
  let rTestAbs = Math.abs(fit.rDetrend);
  if (isCumsum || isEma || isMa) {
    const zTrueRaw = generateStream(hit.generator, hit.seed, needLen).subarray(hit.offset, needLen);
    const zTrueCand = buildWhitenedCand(zTrueRaw);
    rTestAbs = Math.abs(pearsonUnitMasked(targetUnit, zTrueCand, testMask));
    if (isMa) {
      // Exact Bartlett variance inflation for diff1(MA_w): only lag ±w is non-zero with rho_w = -0.5 => factor 1 + 2*(-0.5)^2 = 1.5
      nEff = Math.max(4, Math.round(testVerts / 1.5));
    }
  }

  // Bonferroni multiple-testing corrected p-value based on zero-leakage detrended/innovation r
  const rExAbs = Math.abs(fit.rExact);
  const pRaw = pearsonPValue(rTestAbs, nEff);
  const safeTrials = Math.max(1, trialsEvaluated);
  const pAdj = Math.min(1.0, pRaw * safeTrials);

  // Apply spec's strict verdict rules verbatim (hard N_verts >= 25 floor)
  let verdict: VerdictLevel = 'no_hit';
  if (nVerts >= 25) {
    if (
      pAdj < 1e-12 &&
      (rExAbs >= 0.95 || rTestAbs >= 0.85) &&
      nextSeedMseRatio >= 25 &&
      rTestAbs > maxControlR + 0.25
    ) {
      verdict = 'confirmed_synthetic';
    } else if (pAdj < 1e-4 && rTestAbs > maxControlR + 0.15) {
      verdict = 'suspicious_stream';
    }
  }

  return {
    verdict,
    pRaw,
    pAdj,
    trialsEvaluated: safeTrials,
    controlSeedCount: controlCorrelations.length,
    controlCorrelations,
    maxControlR,
    bestControlSeed,
    nextSeedRmsNorm,
    nextSeedMseRatio,
  };
}
