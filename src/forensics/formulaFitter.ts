import { generateStream } from '../prng/index.ts';
import { fitSingleExponential, savitzkyGolaySmooth, solveLinearSystem } from './detrend.ts';
import { applyNoiseFilter, type SeedCandidateHit } from './seedScanner.ts';

export type TrendModelKind = 'linear' | 'exp' | 'exp_damped_sin' | 'logistic' | 'stream_only';

export interface FittedFormula {
  kind: TrendModelKind;
  params: Record<string, number>;
  cleanParams: Record<string, number>;
  sigma: number;
  rmsNorm: number;
  maxNorm: number;
  rmsPt: number;
  maxPt: number;
  predicted: Float64Array;
  trendOnly: Float64Array;
  rExact: number;
  rDetrend: number;
}

function pearsonMasked(a: Float64Array, b: Float64Array, mask: Uint8Array): number {
  let sa = 0;
  let sb = 0;
  let cnt = 0;
  for (let i = 0; i < a.length; i++) {
    if (!mask[i]) continue;
    sa += a[i];
    sb += b[i];
    cnt++;
  }
  if (cnt < 3) return 0;
  const ma = sa / cnt;
  const mb = sb / cnt;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < a.length; i++) {
    if (!mask[i]) continue;
    const x = a[i] - ma;
    const y = b[i] - mb;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  const denom = Math.sqrt(da * db);
  return denom > 1e-15 ? num / denom : 0;
}

/** Masked OLS solve for Y ~ sum_j coef[j] * cols[j] returning coefficients and SSE. */
export function olsMasked(
  cols: Float64Array[],
  y: Float64Array,
  mask: Uint8Array
): { coef: number[]; pred: Float64Array; sse: number; nVerts: number } | null {
  const k = cols.length;
  const n = y.length;
  const ata: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const aty = new Array<number>(k).fill(0);
  let nVerts = 0;

  for (let i = 0; i < n; i++) {
    if (!mask[i]) continue;
    nVerts++;
    const yi = y[i];
    for (let r = 0; r < k; r++) {
      const cr = cols[r][i];
      aty[r] += cr * yi;
      for (let c = r; c < k; c++) {
        ata[r][c] += cr * cols[c][i];
      }
    }
  }
  for (let r = 0; r < k; r++) {
    for (let c = 0; c < r; c++) ata[r][c] = ata[c][r];
    ata[r][r] += 1e-15; // tiny ridge for numerical safety
  }
  const coef = solveLinearSystem(ata, aty);
  if (!coef) return null;

  const pred = new Float64Array(n);
  let sse = 0;
  for (let i = 0; i < n; i++) {
    let val = 0;
    for (let r = 0; r < k; r++) val += coef[r] * cols[r][i];
    pred[i] = val;
    if (mask[i]) {
      const err = y[i] - val;
      sse += err * err;
    }
  }
  return { coef, pred, sse, nVerts };
}

/** Build the PRNG noise vector corresponding to a candidate hit. */
export function buildHitNoise(hit: SeedCandidateHit, n: number): Float64Array {
  const full = generateStream(hit.generator, hit.seed, hit.offset + n);
  const raw = full.subarray(hit.offset, hit.offset + n);
  return applyNoiseFilter(raw, hit.filter);
}

/** Estimate noise scale sigma via 2nd-difference regression (immune to smooth trend). */
function estimateSigmaDiff2(y: Float64Array, z: Float64Array, mask: Uint8Array): number {
  const n = y.length;
  let num = 0;
  let den = 0;
  for (let i = 1; i < n - 1; i++) {
    if (!mask[i - 1] || !mask[i] || !mask[i + 1]) continue;
    const dy2 = y[i + 1] - 2 * y[i] + y[i - 1];
    const dz2 = z[i + 1] - 2 * z[i] + z[i - 1];
    num += dy2 * dz2;
    den += dz2 * dz2;
  }
  return den > 1e-15 ? num / den : 0;
}

/** Simple Nelder-Mead simplex optimizer for 2–3 nonlinear variable-projection parameters. */
function nelderMead(
  fn: (p: number[]) => number,
  init: number[],
  steps: number[],
  maxIter = 120
): { params: number[]; value: number } {
  const d = init.length;
  const simplex: Array<{ p: number[]; v: number }> = [{ p: [...init], v: fn(init) }];
  for (let i = 0; i < d; i++) {
    const pt = [...init];
    pt[i] += steps[i];
    simplex.push({ p: pt, v: fn(pt) });
  }

  for (let iter = 0; iter < maxIter; iter++) {
    simplex.sort((a, b) => a.v - b.v);
    if (simplex[d].v - simplex[0].v < 1e-16) break;

    const centroid = new Array<number>(d).fill(0);
    for (let i = 0; i < d; i++) {
      for (let j = 0; j < d; j++) centroid[j] += simplex[i].p[j] / d;
    }

    const worst = simplex[d];
    const xr = centroid.map((c, j) => c + (c - worst.p[j]));
    const vr = fn(xr);

    if (vr < simplex[0].v) {
      const xe = centroid.map((c, j) => c + 2 * (xr[j] - c));
      const ve = fn(xe);
      simplex[d] = ve < vr ? { p: xe, v: ve } : { p: xr, v: vr };
    } else if (vr < simplex[d - 1].v) {
      simplex[d] = { p: xr, v: vr };
    } else {
      const xc = centroid.map((c, j) => c + 0.5 * (worst.p[j] - c));
      const vc = fn(xc);
      if (vc < worst.v) {
        simplex[d] = { p: xc, v: vc };
      } else {
        for (let i = 1; i <= d; i++) {
          const pNew = simplex[i].p.map((x, j) => simplex[0].p[j] + 0.5 * (x - simplex[0].p[j]));
          simplex[i] = { p: pNew, v: fn(pNew) };
        }
      }
    }
  }
  simplex.sort((a, b) => a.v - b.v);
  return { params: simplex[0].p, value: simplex[0].v };
}

interface ModelCandidate {
  kind: TrendModelKind;
  kParams: number;
  params: Record<string, number>;
  sigma: number;
  sse: number;
  pred: Float64Array;
  trendJoint: Float64Array;
  trendOnly: Float64Array;
  buildBasis: (n: number) => Float64Array[];
}

function makeOnes(n: number): Float64Array {
  return new Float64Array(n).fill(1);
}

function makeT(n: number): Float64Array {
  const arr = new Float64Array(n);
  for (let i = 0; i < n; i++) arr[i] = i;
  return arr;
}

function makeExp(n: number, b: number): Float64Array {
  const arr = new Float64Array(n);
  for (let i = 0; i < n; i++) arr[i] = Math.exp(-b * i);
  return arr;
}

function makeDampedSinCos(n: number, e: number, w: number): [Float64Array, Float64Array] {
  const s = new Float64Array(n);
  const c = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const env = Math.exp(-e * i);
    s[i] = env * Math.sin(w * i);
    c[i] = env * Math.cos(w * i);
  }
  return [s, c];
}

function makeLogistic(n: number, t0: number, k: number): Float64Array {
  const arr = new Float64Array(n);
  const safeK = Math.abs(k) < 1e-4 ? (k >= 0 ? 1e-4 : -1e-4) : k;
  for (let i = 0; i < n; i++) {
    const arg = -(i - t0) / safeK;
    arr[i] = arg > 50 ? 0 : arg < -50 ? 1 : 1 / (1 + Math.exp(arg));
  }
  return arr;
}

function evalTrendOnly(basis: Float64Array[], y: Float64Array, mask: Uint8Array): Float64Array {
  const fit = olsMasked(basis, y, mask);
  if (!fit) return new Float64Array(y);
  return fit.pred;
}

/** Find dominant angular frequency in leftover denoised residual via DFT peak scan. */
function findDominantOmega(residual: Float64Array): number {
  const n = residual.length;
  let bestOmega = 0.3;
  let bestMag = -1;
  // Scan angular frequencies w in [0.05, 1.2]
  for (let m = 0; m <= 115; m++) {
    const w = 0.05 + m * 0.01;
    let re = 0;
    let im = 0;
    for (let t = 0; t < n; t++) {
      re += residual[t] * Math.cos(w * t);
      im += residual[t] * Math.sin(w * t);
    }
    const mag = re * re + im * im;
    if (mag > bestMag) {
      bestMag = mag;
      bestOmega = w;
    }
  }
  return bestOmega;
}

function snapNearClean(val: number, tolRel = 0.015): number {
  if (!Number.isFinite(val)) return val;
  const absV = Math.abs(val);
  if (absV === 0) return 0;
  // Near integer (e.g. tau = 29.998 -> 30, tau_s = 50.02 -> 50)
  if (absV >= 2) {
    const nearestInt = Math.round(val);
    if (Math.abs(val - nearestInt) / absV < tolRel) return nearestInt;
  }
  // Near 1, 2, or 3 decimal round number
  for (const dec of [1, 2, 3, 4]) {
    const factor = 10 ** dec;
    const r = Math.round(val * factor) / factor;
    if (Math.abs(val - r) / absV < tolRel) return r;
  }
  return Number(val.toPrecision(4));
}

export function buildTrendBasisForFit(fit: FittedFormula, n: number): Float64Array[] {
  const ones = makeOnes(n);
  if (fit.kind === 'linear') {
    return [ones, makeT(n)];
  }
  if (fit.kind === 'exp') {
    const tau = fit.params.tau || 30;
    return [ones, makeExp(n, 1 / tau)];
  }
  if (fit.kind === 'exp_damped_sin') {
    const tau = fit.params.tau || 30;
    const tauS = fit.params.tau_s || 50;
    const w = fit.params.w || 0.3;
    const [s, c] = makeDampedSinCos(n, 1 / tauS, w);
    return [ones, makeExp(n, 1 / tau), s, c];
  }
  if (fit.kind === 'logistic') {
    return [ones, makeLogistic(n, fit.params.t0 ?? n * 0.4, fit.params.k ?? n * 0.1)];
  }
  return [ones];
}

export function fitFormulaForHit(
  y: Float64Array,
  mask: Uint8Array,
  hit: SeedCandidateHit,
  heightPt: number
): FittedFormula {
  const n = y.length;
  const z = buildHitNoise(hit, n);
  const ones = makeOnes(n);
  const tArr = makeT(n);

  let nVerts = 0;
  for (let i = 0; i < n; i++) if (mask[i]) nVerts++;

  // Denoised trend estimate for smart initialization of nonlinear models
  const sigmaInit = estimateSigmaDiff2(y, z, mask);
  const yClean = new Float64Array(n);
  for (let i = 0; i < n; i++) yClean[i] = y[i] - sigmaInit * z[i];

  const candidates: ModelCandidate[] = [];

  // 1. Linear: c + a*t + sigma*z (k = 3)
  {
    const basis = [ones, tArr];
    const ols = olsMasked([...basis, z], y, mask);
    if (ols) {
      const [c, a, sigma] = ols.coef;
      const trendJoint = new Float64Array(n);
      for (let i = 0; i < n; i++) trendJoint[i] = c + a * i;
      candidates.push({
        kind: 'linear',
        kParams: 3,
        params: { c, a },
        sigma,
        sse: ols.sse,
        pred: ols.pred,
        trendJoint,
        trendOnly: evalTrendOnly(basis, y, mask),
        buildBasis: (len) => [makeOnes(len), makeT(len)],
      });
    }
  }

  // 2. Exponential: c + a*exp(-b*t) + sigma*z (k = 4)
  let bestExpB = 1 / 30;
  {
    const initExp = fitSingleExponential(yClean, mask);
    const evalB = (b: number): number => {
      if (b <= 1e-5 || b > 2.0) return 1e18;
      const r = olsMasked([ones, makeExp(n, b), z], y, mask);
      return r ? r.sse : 1e18;
    };
    const opt = nelderMead((p) => evalB(p[0]), [initExp.b], [initExp.b * 0.25], 80);
    bestExpB = Math.max(1e-5, opt.params[0]);
    const expCol = makeExp(n, bestExpB);
    const ols = olsMasked([ones, expCol, z], y, mask);
    if (ols) {
      const [c, a, sigma] = ols.coef;
      const trendJoint = new Float64Array(n);
      for (let i = 0; i < n; i++) trendJoint[i] = c + a * expCol[i];
      // Zero-leakage trend fit on y WITHOUT z!
      const pureExp = fitSingleExponential(y, mask);
      candidates.push({
        kind: 'exp',
        kParams: 4,
        params: { c, a, tau: 1 / bestExpB },
        sigma,
        sse: ols.sse,
        pred: ols.pred,
        trendJoint,
        trendOnly: pureExp.fitted,
        buildBasis: (len) => [makeOnes(len), makeExp(len, bestExpB)],
      });
    }
  }

  // 3. Exponential + damped sine: c + a*exp(-b*t) + d*exp(-e*t)*sin(w*t + phi) + sigma*z (k = 8)
  {
    const expCol0 = makeExp(n, bestExpB);
    const baseExpClean = olsMasked([ones, expCol0], yClean, mask);
    const leftover = new Float64Array(n);
    if (baseExpClean) {
      for (let i = 0; i < n; i++) leftover[i] = yClean[i] - baseExpClean.pred[i];
    }
    const wDom = findDominantOmega(leftover);

    const evalEDS = (p: number[]): number => {
      const [b, e, w] = p;
      if (b <= 1e-5 || b > 2.0 || e < 0 || e > 1.0 || w <= 0.02 || w > 2.5) return 1e18;
      const [s, c] = makeDampedSinCos(n, e, w);
      const r = olsMasked([ones, makeExp(n, b), s, c, z], y, mask);
      return r ? r.sse : 1e18;
    };

    // Try both DFT peak frequency and canonical 0.3 rad/epoch
    const starts: number[][] = [
      [bestExpB, 0.02, wDom],
      [bestExpB, 0.02, 0.3],
    ];
    let bestEDS = { params: starts[0], value: Infinity };
    for (const st of starts) {
      const res = nelderMead(evalEDS, st, [st[0] * 0.2, 0.01, 0.05], 160);
      if (res.value < bestEDS.value) bestEDS = res;
    }

    const [bOpt, eOpt, wOpt] = bestEDS.params;
    const expCol = makeExp(n, bOpt);
    const [sinCol, cosCol] = makeDampedSinCos(n, eOpt, wOpt);
    const ols = olsMasked([ones, expCol, sinCol, cosCol, z], y, mask);
    if (ols) {
      const [c, a, d1, d2, sigma] = ols.coef;
      const dAmp = Math.hypot(d1, d2);
      let phi = Math.atan2(d2, d1);
      // Normalize sign so d >= 0
      const trendJoint = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        trendJoint[i] = c + a * expCol[i] + d1 * sinCol[i] + d2 * cosCol[i];
      }
      // Zero-leakage trend fit on y ALONE (never uses z or z-optimized nonlinear params!)
      const pureExpBase = fitSingleExponential(y, mask);
      const pureLeftover = new Float64Array(n);
      for (let i = 0; i < n; i++) pureLeftover[i] = y[i] - pureExpBase.fitted[i];
      const wPure = findDominantOmega(pureLeftover);
      const evalPureEDS = (p: number[]): number => {
        const [bp, ep, wp] = p;
        if (bp <= 1e-5 || bp > 2.0 || ep < 0 || ep > 1.0 || wp <= 0.02 || wp > 2.5) return 1e18;
        const [sp, cp] = makeDampedSinCos(n, ep, wp);
        const r = olsMasked([ones, makeExp(n, bp), sp, cp], y, mask);
        return r ? r.sse : 1e18;
      };
      const optPureEDS = nelderMead(evalPureEDS, [pureExpBase.b, 0.02, wPure], [pureExpBase.b * 0.2, 0.01, 0.05], 80);
      const [bpOpt, epOpt, wpOpt] = optPureEDS.params;
      const [spPure, cpPure] = makeDampedSinCos(n, epOpt, wpOpt);
      const pureEDSols = olsMasked([ones, makeExp(n, bpOpt), spPure, cpPure], y, mask);
      // Only use damped-sine pure trend if it genuinely improves BIC on y alone; else pureExpBase!
      const bicPureExp = nVerts * Math.log(Math.max(pureExpBase.sse / Math.max(nVerts, 1), 1e-24)) + 3 * Math.log(Math.max(nVerts, 2));
      const bicPureEDS = pureEDSols
        ? nVerts * Math.log(Math.max(pureEDSols.sse / Math.max(nVerts, 1), 1e-24)) + 7 * Math.log(Math.max(nVerts, 2))
        : Infinity;
      const trendOnly = pureEDSols && bicPureEDS < bicPureExp ? pureEDSols.pred : pureExpBase.fitted;
      if (Math.abs(phi) < 0.02) phi = 0;
      candidates.push({
        kind: 'exp_damped_sin',
        kParams: 8,
        params: {
          c,
          a,
          tau: 1 / bOpt,
          d: dAmp,
          tau_s: eOpt > 1e-6 ? 1 / eOpt : 1e6,
          w: wOpt,
          phi,
        },
        sigma,
        sse: ols.sse,
        pred: ols.pred,
        trendJoint,
        trendOnly,
        buildBasis: (len) => {
          const [sc, cc] = makeDampedSinCos(len, eOpt, wOpt);
          return [makeOnes(len), makeExp(len, bOpt), sc, cc];
        },
      });
    }
  }

  // 4. Logistic: c + a / (1 + exp(-(t - t0)/k)) + sigma*z (k = 5)
  {
    const evalLog = (p: number[]): number => {
      const [t0, k] = p;
      if (t0 < -0.5 * n || t0 > 1.5 * n || Math.abs(k) < 0.5 || Math.abs(k) > n * 2) return 1e18;
      const r = olsMasked([ones, makeLogistic(n, t0, k), z], y, mask);
      return r ? r.sse : 1e18;
    };

    let bestInit = [n * 0.4, n * 0.1];
    let bestVal = Infinity;
    for (const ft of [0.15, 0.35, 0.5, 0.65, 0.85]) {
      for (const fk of [0.05, 0.1, 0.2, 0.35]) {
        const p = [n * ft, n * fk];
        const v = evalLog(p);
        if (v < bestVal) {
          bestVal = v;
          bestInit = p;
        }
      }
    }
    const opt = nelderMead(evalLog, bestInit, [n * 0.1, n * 0.05], 120);
    const [t0Opt, kOpt] = opt.params;
    const logCol = makeLogistic(n, t0Opt, kOpt);
    const ols = olsMasked([ones, logCol, z], y, mask);
    if (ols) {
      const [c, a, sigma] = ols.coef;
      const trendJoint = new Float64Array(n);
      for (let i = 0; i < n; i++) trendJoint[i] = c + a * logCol[i];
      // Zero-leakage logistic fit on y ALONE (never uses z!)
      const evalPureLog = (p: number[]): number => {
        const [t0p, kp] = p;
        if (t0p < -0.5 * n || t0p > 1.5 * n || Math.abs(kp) < 0.5 || Math.abs(kp) > n * 2) return 1e18;
        const r = olsMasked([ones, makeLogistic(n, t0p, kp)], y, mask);
        return r ? r.sse : 1e18;
      };
      let bestPureInit = [n * 0.4, n * 0.1];
      let bestPureVal = Infinity;
      for (const ft of [0.2, 0.4, 0.6, 0.8]) {
        for (const fk of [0.06, 0.15, 0.3]) {
          const p = [n * ft, n * fk];
          const v = evalPureLog(p);
          if (v < bestPureVal) {
            bestPureVal = v;
            bestPureInit = p;
          }
        }
      }
      const optPureLog = nelderMead(evalPureLog, bestPureInit, [n * 0.1, n * 0.05], 80);
      const trendOnly = evalTrendOnly([ones, makeLogistic(n, optPureLog.params[0], optPureLog.params[1])], y, mask);
      candidates.push({
        kind: 'logistic',
        kParams: 5,
        params: { c, a, t0: t0Opt, k: kOpt },
        sigma,
        sse: ols.sse,
        pred: ols.pred,
        trendJoint,
        trendOnly,
        buildBasis: (len) => [makeOnes(len), makeLogistic(len, t0Opt, kOpt)],
      });
    }
  }

  // 5. Fallback: stream_only (Savitzky-Golay trend + sigma*z)
  {
    const win = Math.min(25, Math.max(9, Math.round(n / 4) | 1));
    const sg = savitzkyGolaySmooth(yClean, win, 3);
    const sgRaw = savitzkyGolaySmooth(y, win, 3);
    const diff = new Float64Array(n);
    for (let i = 0; i < n; i++) diff[i] = y[i] - sg[i];
    const ols = olsMasked([ones, z], diff, mask);
    const sigma = ols ? ols.coef[1] : sigmaInit;
    const offset = ols ? ols.coef[0] : 0;
    const pred = new Float64Array(n);
    const trendJoint = new Float64Array(n);
    let sse = 0;
    for (let i = 0; i < n; i++) {
      trendJoint[i] = sg[i] + offset;
      pred[i] = trendJoint[i] + sigma * z[i];
      if (mask[i]) {
        const err = y[i] - pred[i];
        sse += err * err;
      }
    }
    candidates.push({
      kind: 'stream_only',
      kParams: Math.max(12, Math.round(n / 6)),
      params: {},
      sigma,
      sse,
      pred,
      trendJoint,
      trendOnly: sgRaw,
      buildBasis: (len) => [makeOnes(len)],
    });
  }

  // Select best candidate by BIC (floor mse at 1e-18 so floating-point machine epsilon
  // cannot let an 8-parameter model beat an exact 4-parameter model)
  let best = candidates[0];
  let bestBic = Infinity;
  for (const cand of candidates) {
    const mse = Math.max(cand.sse / Math.max(nVerts, 1), 1e-18);
    const bic = nVerts * Math.log(mse) + cand.kParams * Math.log(Math.max(nVerts, 2));
    if (bic < bestBic) {
      bestBic = bic;
      best = cand;
    }
  }

  // Compute exact metrics on presentMask vertices
  let maxNorm = 0;
  const noiseJoint = new Float64Array(n);
  const resPure = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    noiseJoint[i] = y[i] - best.trendJoint[i];
    resPure[i] = y[i] - best.trendOnly[i];
    if (mask[i]) {
      const ae = Math.abs(y[i] - best.pred[i]);
      if (ae > maxNorm) maxNorm = ae;
    }
  }
  const rmsNorm = Math.sqrt(best.sse / Math.max(nVerts, 1));
  const rExact = pearsonMasked(noiseJoint, z, mask);
  const rDetrend = pearsonMasked(resPure, z, mask);

  // Produce RMS-guarded cleanParams for human-readable reproduction code:
  // only accept a snapped value if RMS increase is < 5e-5 and <= 20% (with 5e-6 floor for ultra-exact fits).
  const evalSnappedRms = (candParams: Record<string, number>): number => {
    if (best.kind === 'stream_only') return rmsNorm;
    const fakeFit: FittedFormula = {
      kind: best.kind,
      params: candParams,
      cleanParams: candParams,
      sigma: best.sigma,
      rmsNorm,
      maxNorm,
      rmsPt: rmsNorm * heightPt,
      maxPt: maxNorm * heightPt,
      predicted: best.pred,
      trendOnly: best.trendOnly,
      rExact,
      rDetrend,
    };
    const basis = buildTrendBasisForFit(fakeFit, n);
    const ols = olsMasked([...basis, z], y, mask);
    if (!ols) return Infinity;
    // Also check direct evaluation with candidate linear params (c, a, d, phi) when snapping them
    if (best.kind === 'linear') {
      let sse = 0;
      for (let i = 0; i < n; i++) {
        if (!mask[i]) continue;
        const p = (candParams.c ?? 0) + (candParams.a ?? 0) * i + best.sigma * z[i];
        const e = y[i] - p;
        sse += e * e;
      }
      return Math.sqrt(sse / Math.max(nVerts, 1));
    }
    if (best.kind === 'exp') {
      const tau = candParams.tau || 30;
      let sse = 0;
      for (let i = 0; i < n; i++) {
        if (!mask[i]) continue;
        const p = (candParams.c ?? 0) + (candParams.a ?? 0) * Math.exp(-i / tau) + best.sigma * z[i];
        const e = y[i] - p;
        sse += e * e;
      }
      return Math.sqrt(sse / Math.max(nVerts, 1));
    }
    if (best.kind === 'exp_damped_sin') {
      const tau = candParams.tau || 30;
      const tauS = candParams.tau_s || 50;
      const w = candParams.w || 0.3;
      const phi = candParams.phi ?? 0;
      let sse = 0;
      for (let i = 0; i < n; i++) {
        if (!mask[i]) continue;
        const p =
          (candParams.c ?? 0) +
          (candParams.a ?? 0) * Math.exp(-i / tau) +
          (candParams.d ?? 0) * Math.exp(-i / tauS) * Math.sin(w * i + phi) +
          best.sigma * z[i];
        const e = y[i] - p;
        sse += e * e;
      }
      return Math.sqrt(sse / Math.max(nVerts, 1));
    }
    if (best.kind === 'logistic') {
      const t0 = candParams.t0 ?? n * 0.4;
      const k = candParams.k ?? n * 0.1;
      const safeK = Math.abs(k) < 1e-4 ? (k >= 0 ? 1e-4 : -1e-4) : k;
      let sse = 0;
      for (let i = 0; i < n; i++) {
        if (!mask[i]) continue;
        const arg = -(i - t0) / safeK;
        const sig = arg > 50 ? 0 : arg < -50 ? 1 : 1 / (1 + Math.exp(arg));
        const p = (candParams.c ?? 0) + (candParams.a ?? 0) * sig + best.sigma * z[i];
        const e = y[i] - p;
        sse += e * e;
      }
      return Math.sqrt(sse / Math.max(nVerts, 1));
    }
    return Math.sqrt(ols.sse / Math.max(nVerts, 1));
  };

  const cleanParams: Record<string, number> = { ...best.params };
  const maxAllowedRms = Math.min(rmsNorm + 5e-5, Math.max(rmsNorm * 1.2, 5e-6));
  for (const [k, v] of Object.entries(best.params)) {
    const snapped = k === 'phi' && Math.abs(v) < 0.05 ? 0 : snapNearClean(v);
    if (snapped === v) continue;
    const trial = { ...cleanParams, [k]: snapped };
    const snappedRms = evalSnappedRms(trial);
    if (snappedRms <= maxAllowedRms && snappedRms - rmsNorm < 5e-5) {
      cleanParams[k] = snapped;
    }
  }

  return {
    kind: best.kind,
    params: best.params,
    cleanParams,
    sigma: best.sigma,
    rmsNorm,
    maxNorm,
    rmsPt: rmsNorm * heightPt,
    maxPt: maxNorm * heightPt,
    predicted: best.pred,
    trendOnly: best.trendOnly,
    rExact,
    rDetrend,
  };
}
