import type { ExtractedCurve } from '../pdf/types.ts';
import type { CrossCurveMatch } from './types.ts';

function secondDiff(y: Float64Array): Float64Array {
  const n = y.length;
  const out = new Float64Array(Math.max(0, n - 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = y[i + 2] - 2 * y[i + 1] + y[i];
  }
  return out;
}

function pearson(a: Float64Array, b: Float64Array): { r: number; stdA: number; stdB: number } {
  const n = a.length;
  if (n < 5) return { r: 0, stdA: 0, stdB: 0 };
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const xa = a[i] - ma;
    const xb = b[i] - mb;
    num += xa * xb;
    da += xa * xa;
    db += xb * xb;
  }
  const stdA = Math.sqrt(da / n);
  const stdB = Math.sqrt(db / n);
  const denom = Math.sqrt(da * db);
  return { r: denom > 1e-18 ? num / denom : 0, stdA, stdB };
}

function sameSubplotBox(a: ExtractedCurve, b: ExtractedCurve): boolean {
  if (a.page !== b.page) return false;
  const ba = a.axisBoxPt;
  const bb = b.axisBoxPt;
  return (
    Math.abs(ba.x0 - bb.x0) < 5 &&
    Math.abs(ba.y0 - bb.y0) < 5 &&
    Math.abs(ba.x1 - bb.x1) < 5 &&
    Math.abs(ba.y1 - bb.y1) < 5
  );
}

/**
 * Detect identical copies, constant vertical shifts, and affine rescalings
 * across all distinct subplots/pages in the extracted PDF curves.
 */
export function detectCrossCurveReuse(curves: ExtractedCurve[]): CrossCurveMatch[] {
  const matches: CrossCurveMatch[] = [];
  const diff2Cache = curves.map((c) => secondDiff(c.yNorm));

  for (let i = 0; i < curves.length; i++) {
    const a = curves[i];
    if (a.nVerts < 25) continue;

    for (let j = i + 1; j < curves.length; j++) {
      const b = curves[j];
      if (b.nVerts < 25) continue;
      if (a.gridLength !== b.gridLength) continue;
      // Ignore multiple curves intentionally plotted inside the exact same subplot box
      if (sameSubplotBox(a, b)) continue;

      const { r: diff2Corr, stdA, stdB } = pearson(diff2Cache[i], diff2Cache[j]);
      // Require actual high-frequency wiggle texture (prevents matching two noiseless straight/analytic curves)
      if (stdA < 1e-5 || stdB < 1e-5) continue;
      if (diff2Corr < 0.95) continue;

      // Fit affine model: yB ~ scale * yA + shift
      const n = a.gridLength;
      let ma = 0;
      let mb = 0;
      for (let k = 0; k < n; k++) {
        ma += a.yNorm[k];
        mb += b.yNorm[k];
      }
      ma /= n;
      mb /= n;
      let sxx = 0;
      let sxy = 0;
      for (let k = 0; k < n; k++) {
        const da = a.yNorm[k] - ma;
        sxx += da * da;
        sxy += da * (b.yNorm[k] - mb);
      }
      if (sxx < 1e-12) continue;
      const scale = sxy / sxx;
      if (scale <= 0.1 || scale >= 10.0) continue;
      const shift = mb - scale * ma;

      // Also check pure constant shift (scale = 1)
      const pureShift = mb - ma;
      let sseAffine = 0;
      let maxAffine = 0;
      let sseConst = 0;
      let maxConst = 0;
      for (let k = 0; k < n; k++) {
        const ea = Math.abs(b.yNorm[k] - (scale * a.yNorm[k] + shift));
        sseAffine += ea * ea;
        if (ea > maxAffine) maxAffine = ea;

        const ec = Math.abs(b.yNorm[k] - (a.yNorm[k] + pureShift));
        sseConst += ec * ec;
        if (ec > maxConst) maxConst = ec;
      }
      const rmsAffine = Math.sqrt(sseAffine / n);
      const rmsConst = Math.sqrt(sseConst / n);

      if (rmsAffine >= 0.005) continue;

      const useConst = Math.abs(scale - 1.0) < 0.005 && rmsConst < 0.005;
      const finalScale = useConst ? 1.0 : scale;
      const finalShift = useConst ? pureShift : shift;
      const finalRms = useConst ? rmsConst : rmsAffine;
      const finalMax = useConst ? maxConst : maxAffine;

      let relation: CrossCurveMatch['relation'];
      if (useConst && Math.abs(finalShift) < 0.001) {
        relation = 'identical';
      } else if (useConst) {
        relation = 'vertical_shift';
      } else {
        relation = 'affine_rescale';
      }

      matches.push({
        curveAId: a.id,
        curveBId: b.id,
        pageA: a.page,
        pageB: b.page,
        labelA: a.label,
        labelB: b.label,
        relation,
        shift: finalShift,
        scale: finalScale,
        maxDiffAfterTransform: finalMax,
        rmsAfterTransform: finalRms,
        diff2Corr,
      });
    }
  }

  matches.sort((x, y) => y.diff2Corr - x.diff2Corr);
  return matches;
}
