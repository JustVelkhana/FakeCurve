/**
 * Infers uniform horizontal grid length N for a vector curve (handling Matplotlib
 * path.simplify collinear vertex omissions) and normalizes y-values to [0, 1].
 */

const CANONICAL_GRIDS = [
  20, 25, 30, 40, 50, 60, 75, 80, 100, 101, 120, 125, 150, 151, 200, 201,
  240, 250, 251, 300, 301, 400, 401, 500, 501, 600, 800, 1000,
];

export interface GridResampleResult {
  gridLength: number;
  gridError: number;
  yNorm: Float64Array;
  presentMask: Uint8Array;
}

/**
 * Given polyline points in PDF page coordinates (y increasing upward) and axis vertical bounds
 * [yBotPt, yTopPt] (where yBotPt < yTopPt in standard PDF bottom-up coords, or either order),
 * infers the best uniform grid length N and maps vertices onto t = 0..N-1.
 */
export function resampleToUniformGrid(
  points: Array<[number, number]>,
  yBotPt: number,
  yTopPt: number
): GridResampleResult {
  // Ensure points are ordered left-to-right in x
  const ordered = points[0][0] <= points[points.length - 1][0] ? points : [...points].reverse();

  // Deduplicate exact repeated x vertices (keep first)
  const pts: Array<[number, number]> = [];
  for (const p of ordered) {
    if (pts.length === 0 || Math.abs(p[0] - pts[pts.length - 1][0]) > 1e-6) {
      pts.push(p);
    }
  }

  const nVerts = pts.length;
  const xStart = pts[0][0];
  const xEnd = pts[nVerts - 1][0];
  const xSpan = Math.max(xEnd - xStart, 1e-9);
  const ySpan = yTopPt - yBotPt;
  const safeYSpan = Math.abs(ySpan) > 1e-9 ? ySpan : 1.0;

  const fracs = new Float64Array(nVerts);
  const yVerts = new Float64Array(nVerts);
  for (let i = 0; i < nVerts; i++) {
    fracs[i] = (pts[i][0] - xStart) / xSpan;
    yVerts[i] = (pts[i][1] - yBotPt) / safeYSpan;
  }

  // Build candidate N values: nVerts..min(nVerts+35, 1000) + canonical grids >= nVerts
  const candidates = new Set<number>();
  const maxLocal = Math.min(nVerts + 35, 1000);
  for (let n = nVerts; n <= maxLocal; n++) {
    candidates.add(n);
  }
  for (const n of CANONICAL_GRIDS) {
    if (n >= nVerts && n <= Math.max(nVerts * 2, 1000)) {
      candidates.add(n);
    }
  }

  let bestN = nVerts;
  let bestErr = Infinity;
  let bestUniqueCount = 0;

  // Prefer smallest N that achieves clean grid alignment (avoids multiples like 2*N beating N)
  const sortedCandidates = Array.from(candidates).sort((a, b) => a - b);
  for (const candN of sortedCandidates) {
    if (candN < 2) continue;
    let maxErr = 0;
    const seen = new Set<number>();
    let collision = false;
    for (let i = 0; i < nVerts; i++) {
      const scaled = fracs[i] * (candN - 1);
      const rounded = Math.round(scaled);
      const err = Math.abs(scaled - rounded);
      if (err > maxErr) maxErr = err;
      if (seen.has(rounded)) {
        collision = true;
      } else {
        seen.add(rounded);
      }
    }
    if (collision && bestUniqueCount === nVerts) continue;

    // Slight preference for exact nVerts or smaller N when error is already tiny (< 0.02)
    if (maxErr < bestErr - 0.002 || (!collision && bestUniqueCount < nVerts)) {
      bestErr = maxErr;
      bestN = candN;
      bestUniqueCount = seen.size;
      if (!collision && maxErr < 0.015) {
        break;
      }
    }
  }

  // If no clean uniform grid fits (e.g., genuinely irregular x-spacing), fall back to nVerts
  if (bestErr > 0.08) {
    bestN = nVerts;
    const yNorm = new Float64Array(nVerts);
    const presentMask = new Uint8Array(nVerts);
    for (let i = 0; i < nVerts; i++) {
      yNorm[i] = yVerts[i];
      presentMask[i] = 1;
    }
    return { gridLength: nVerts, gridError: bestErr, yNorm, presentMask };
  }

  // Snap vertices to integer slots 0..bestN-1 and linearly interpolate missing collinear slots
  const yNorm = new Float64Array(bestN);
  const presentMask = new Uint8Array(bestN);
  const slotSum = new Float64Array(bestN);
  const slotCnt = new Uint16Array(bestN);

  for (let i = 0; i < nVerts; i++) {
    const k = Math.max(0, Math.min(bestN - 1, Math.round(fracs[i] * (bestN - 1))));
    slotSum[k] += yVerts[i];
    slotCnt[k] += 1;
  }

  const presentIdx: number[] = [];
  for (let k = 0; k < bestN; k++) {
    if (slotCnt[k] > 0) {
      yNorm[k] = slotSum[k] / slotCnt[k];
      presentMask[k] = 1;
      presentIdx.push(k);
    }
  }

  // Linear interpolation across omitted collinear points
  if (presentIdx.length >= 2) {
    // Leading edge fill
    for (let k = 0; k < presentIdx[0]; k++) {
      yNorm[k] = yNorm[presentIdx[0]];
    }
    // Interior gaps
    for (let p = 0; p < presentIdx.length - 1; p++) {
      const k0 = presentIdx[p];
      const k1 = presentIdx[p + 1];
      if (k1 - k0 > 1) {
        const y0 = yNorm[k0];
        const y1 = yNorm[k1];
        for (let k = k0 + 1; k < k1; k++) {
          const w = (k - k0) / (k1 - k0);
          yNorm[k] = y0 + w * (y1 - y0);
        }
      }
    }
    // Trailing edge fill
    const last = presentIdx[presentIdx.length - 1];
    for (let k = last + 1; k < bestN; k++) {
      yNorm[k] = yNorm[last];
    }
  }

  return { gridLength: bestN, gridError: bestErr, yNorm, presentMask };
}
