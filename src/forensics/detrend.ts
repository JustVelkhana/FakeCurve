/**
 * Model-free (Savitzky-Golay) and parametric (single-exponential) detrending
 * plus residual autocorrelation & degeneracy diagnostics.
 */

export interface DetrendBundle {
  sgResidual: Float64Array;
  expResidual: Float64Array;
  diff1Residual: Float64Array;
  ac1: number;
  sgStd: number;
  expStd: number;
  isDegenerate: boolean;
}

/** Solve small symmetric/general linear system A x = b via Gaussian elimination with partial pivoting. */
export function solveLinearSystem(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > maxVal) {
        maxVal = v;
        pivotRow = r;
      }
    }
    if (maxVal < 1e-15) return null;
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }
    const diag = M[col][col];
    for (let r = col + 1; r < n; r++) {
      const factor = M[r][col] / diag;
      for (let c = col; c <= n; c++) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let sum = M[r][n];
    for (let c = r + 1; c < n; c++) sum -= M[r][c] * x[c];
    x[r] = sum / M[r][r];
  }
  return x;
}

/**
 * Exact local polynomial Savitzky-Golay filter (handles boundaries without zero-padding distortion).
 */
export function savitzkyGolaySmooth(y: Float64Array, windowSize: number, polyOrder = 3): Float64Array {
  const n = y.length;
  const out = new Float64Array(n);
  if (n <= polyOrder + 1) {
    out.set(y);
    return out;
  }
  let win = Math.min(n, Math.max(polyOrder + 2, windowSize));
  if (win % 2 === 0) win = Math.max(polyOrder + 2, win - 1);
  if (win > n) win = n % 2 === 1 ? n : n - 1;
  const half = Math.floor(win / 2);
  const p = polyOrder + 1;

  for (let i = 0; i < n; i++) {
    let start = i - half;
    let end = i + half;
    if (start < 0) {
      end = Math.min(n - 1, end - start);
      start = 0;
    } else if (end >= n) {
      start = Math.max(0, start - (end - (n - 1)));
      end = n - 1;
    }
    // Fit polynomial in centered coord u = (k - i) / half
    const scale = Math.max(half, 1);
    const ata: number[][] = Array.from({ length: p }, () => new Array<number>(p).fill(0));
    const aty = new Array<number>(p).fill(0);
    for (let k = start; k <= end; k++) {
      const u = (k - i) / scale;
      const pows = new Array<number>(p);
      pows[0] = 1;
      for (let d = 1; d < p; d++) pows[d] = pows[d - 1] * u;
      for (let r = 0; r < p; r++) {
        aty[r] += pows[r] * y[k];
        for (let c = 0; c < p; c++) {
          ata[r][c] += pows[r] * pows[c];
        }
      }
    }
    const coef = solveLinearSystem(ata, aty);
    out[i] = coef ? coef[0] : y[i];
  }
  return out;
}

/**
 * Variable-projection global fit of y ~ c + a * exp(-b * t) over presentMask vertices.
 */
export function fitSingleExponential(
  y: Float64Array,
  mask: Uint8Array
): { c: number; a: number; b: number; fitted: Float64Array; sse: number } {
  const n = y.length;
  const evalB = (b: number): { c: number; a: number; sse: number } => {
    let s1 = 0;
    let se = 0;
    let see = 0;
    let sy = 0;
    let sey = 0;
    for (let t = 0; t < n; t++) {
      if (!mask[t]) continue;
      const e = Math.exp(-b * t);
      s1 += 1;
      se += e;
      see += e * e;
      sy += y[t];
      sey += e * y[t];
    }
    const det = s1 * see - se * se;
    let c = sy / Math.max(s1, 1);
    let a = 0;
    if (Math.abs(det) > 1e-18) {
      c = (see * sy - se * sey) / det;
      a = (s1 * sey - se * sy) / det;
    }
    let sse = 0;
    for (let t = 0; t < n; t++) {
      if (!mask[t]) continue;
      const err = y[t] - (c + a * Math.exp(-b * t));
      sse += err * err;
    }
    return { c, a, sse };
  };

  // Log-spaced coarse grid over b in [0.001, 0.5]
  const nGrid = 36;
  const logMin = Math.log(0.001);
  const logMax = Math.log(0.5);
  let bestB = 0.03;
  let best = evalB(bestB);
  let bestIdx = 0;
  const bGrid: number[] = [];
  for (let i = 0; i < nGrid; i++) {
    const b = Math.exp(logMin + (i / (nGrid - 1)) * (logMax - logMin));
    bGrid.push(b);
    const cur = evalB(b);
    if (cur.sse < best.sse) {
      best = cur;
      bestB = b;
      bestIdx = i;
    }
  }

  // Golden-section refinement around best coarse grid index
  let lo = bGrid[Math.max(0, bestIdx - 1)];
  let hi = bGrid[Math.min(nGrid - 1, bestIdx + 1)];
  const phi = 0.6180339887498949;
  for (let iter = 0; iter < 32; iter++) {
    const b1 = hi - phi * (hi - lo);
    const b2 = lo + phi * (hi - lo);
    const e1 = evalB(b1);
    const e2 = evalB(b2);
    if (e1.sse < e2.sse) {
      hi = b2;
      if (e1.sse < best.sse) {
        best = e1;
        bestB = b1;
      }
    } else {
      lo = b1;
      if (e2.sse < best.sse) {
        best = e2;
        bestB = b2;
      }
    }
  }

  const fitted = new Float64Array(n);
  for (let t = 0; t < n; t++) {
    fitted[t] = best.c + best.a * Math.exp(-bestB * t);
  }
  return { c: best.c, a: best.a, b: bestB, fitted, sse: best.sse };
}

function stdMasked(arr: Float64Array, mask: Uint8Array): number {
  let sum = 0;
  let cnt = 0;
  for (let i = 0; i < arr.length; i++) {
    if (mask[i]) {
      sum += arr[i];
      cnt++;
    }
  }
  if (cnt < 2) return 0;
  const mean = sum / cnt;
  let s2 = 0;
  for (let i = 0; i < arr.length; i++) {
    if (mask[i]) {
      const d = arr[i] - mean;
      s2 += d * d;
    }
  }
  return Math.sqrt(s2 / cnt);
}

function lag1Autocorr(arr: Float64Array): number {
  const n = arr.length;
  if (n < 4) return 0;
  let m1 = 0;
  let m2 = 0;
  for (let i = 0; i < n - 1; i++) {
    m1 += arr[i];
    m2 += arr[i + 1];
  }
  m1 /= n - 1;
  m2 /= n - 1;
  let num = 0;
  let d1 = 0;
  let d2 = 0;
  for (let i = 0; i < n - 1; i++) {
    const a = arr[i] - m1;
    const b = arr[i + 1] - m2;
    num += a * b;
    d1 += a * a;
    d2 += b * b;
  }
  const denom = Math.sqrt(d1 * d2);
  return denom > 1e-18 ? num / denom : 0;
}

export function computeDetrendResiduals(y: Float64Array, mask: Uint8Array): DetrendBundle {
  const n = y.length;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(y[i])) {
      return {
        sgResidual: new Float64Array(n),
        expResidual: new Float64Array(n),
        diff1Residual: new Float64Array(n),
        ac1: 0,
        sgStd: 0,
        expStd: 0,
        isDegenerate: true,
      };
    }
  }
  const rawWin = Math.round(n / 4);
  const win = Math.min(25, Math.max(9, rawWin % 2 === 1 ? rawWin : rawWin + 1));

  const sgTrend = savitzkyGolaySmooth(y, win, 3);
  const sgResidual = new Float64Array(n);
  for (let i = 0; i < n; i++) sgResidual[i] = y[i] - sgTrend[i];

  const expFit = fitSingleExponential(y, mask);
  const expResidual = new Float64Array(n);
  for (let i = 0; i < n; i++) expResidual[i] = y[i] - expFit.fitted[i];

  const diff1Residual = new Float64Array(n);
  diff1Residual[0] = 0;
  for (let i = 1; i < n; i++) diff1Residual[i] = y[i] - y[i - 1];

  const sgStd = stdMasked(sgResidual, mask);
  const expStd = stdMasked(expResidual, mask);
  const yStd = stdMasked(y, mask);

  // Guard against flat, linear, non-finite, or pure noiseless analytic curves (SNR > 10^5)
  const isDegenerate =
    !Number.isFinite(yStd) ||
    !Number.isFinite(sgStd) ||
    !Number.isFinite(expStd) ||
    yStd < 1e-9 ||
    sgStd / yStd < 1e-5 ||
    expStd / yStd < 1e-5;
  const ac1 = isDegenerate ? 0 : lag1Autocorr(expResidual);

  return {
    sgResidual,
    expResidual,
    diff1Residual,
    ac1,
    sgStd,
    expStd,
    isDegenerate,
  };
}
