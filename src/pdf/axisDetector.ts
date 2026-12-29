import type { AxisBoxPt, CalibratedAxes, RawStrokedPath, TextToken } from './types.ts';

interface AxisLine {
  orientation: 'h' | 'v';
  coord: number; // y for 'h', x for 'v'
  start: number;
  end: number;
}

function isNearBlackOrDarkGray(rgb: [number, number, number]): boolean {
  const [r, g, b] = rgb;
  return r < 0.35 && g < 0.35 && b < 0.35 && Math.max(r, g, b) - Math.min(r, g, b) < 0.08;
}

/**
 * Extract candidate axis spine lines (straight horizontal/vertical dark segments >= 35 pt).
 */
export function collectAxisLines(allPaths: RawStrokedPath[]): AxisLine[] {
  const lines: AxisLine[] = [];
  for (const p of allPaths) {
    if (!isNearBlackOrDarkGray(p.strokeRgb)) continue;
    const pts = p.points;
    if (pts.length < 2 || pts.length > 8) continue;

    // Inspect each individual segment (handles both 2-point lines and 4-sided spine boxes)
    for (let i = 0; i < pts.length - 1; i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[i + 1];
      const dx = Math.abs(x2 - x1);
      const dy = Math.abs(y2 - y1);
      if (dx >= 35 && dy <= 1.5) {
        lines.push({ orientation: 'h', coord: 0.5 * (y1 + y2), start: Math.min(x1, x2), end: Math.max(x1, x2) });
      } else if (dy >= 30 && dx <= 1.5) {
        lines.push({ orientation: 'v', coord: 0.5 * (x1 + x2), start: Math.min(y1, y2), end: Math.max(y1, y2) });
      }
    }
  }
  return lines;
}

/**
 * Find the tightest enclosing black axis spine box for a candidate curve path.
 * Falls back to the curve's own bounding box if no axis frame is present.
 */
export function detectAxisBoxForCurve(
  curve: RawStrokedPath,
  axisLines: AxisLine[]
): AxisBoxPt {
  const cb = curve.bbox;
  const cx = 0.5 * (cb.x0 + cb.x1);
  const cy = 0.5 * (cb.y0 + cb.y1);
  const cw = cb.x1 - cb.x0;
  const ch = cb.y1 - cb.y0;

  // Vertical spines spanning the curve vertically and close horizontally
  const vCands = axisLines.filter(
    (l) =>
      l.orientation === 'v' &&
      l.end - l.start >= Math.max(30, ch * 0.85) &&
      l.start <= cb.y0 + 10 &&
      l.end >= cb.y1 - 10 &&
      l.coord >= cb.x0 - 30 &&
      l.coord <= cb.x1 + 30
  );

  // Horizontal spines spanning the curve horizontally and close vertically
  const hCands = axisLines.filter(
    (l) =>
      l.orientation === 'h' &&
      l.end - l.start >= Math.max(35, cw * 0.85) &&
      l.start <= cb.x0 + 10 &&
      l.end >= cb.x1 - 10 &&
      l.coord >= cb.y0 - 35 &&
      l.coord <= cb.y1 + 35
  );

  let x0 = cb.x0;
  let x1 = cb.x1;
  let y0 = cb.y0;
  let y1 = cb.y1;

  if (vCands.length >= 1) {
    // Use vertical spine extent for exact [y0, y1] (handles subplots missing top spine!)
    const leftV = vCands.filter((l) => l.coord <= cx).sort((a, b) => b.coord - a.coord);
    const rightV = vCands.filter((l) => l.coord >= cx).sort((a, b) => a.coord - b.coord);
    const chosenV = leftV[0] ?? rightV[0];
    y0 = chosenV.start;
    y1 = chosenV.end;
    if (leftV[0]) x0 = leftV[0].coord;
    if (rightV[0]) x1 = rightV[0].coord;
  } else if (hCands.length >= 2) {
    const botH = hCands.filter((l) => l.coord <= cy).sort((a, b) => b.coord - a.coord)[0];
    const topH = hCands.filter((l) => l.coord >= cy).sort((a, b) => a.coord - b.coord)[0];
    if (botH && topH && topH.coord - botH.coord >= 25) {
      y0 = botH.coord;
      y1 = topH.coord;
      x0 = Math.min(botH.start, topH.start);
      x1 = Math.max(botH.end, topH.end);
    }
  }

  return {
    x0,
    y0,
    x1,
    y1,
    widthPt: Math.max(x1 - x0, 1e-6),
    heightPt: Math.max(y1 - y0, 1e-6),
  };
}

const SUPERSCRIPT_MAP: Record<string, string> = {
  '\u2070': '0',
  '\u00b9': '1',
  '\u00b2': '2',
  '\u00b3': '3',
  '\u2074': '4',
  '\u2075': '5',
  '\u2076': '6',
  '\u2077': '7',
  '\u2078': '8',
  '\u2079': '9',
  '\u207b': '-',
  '\u207a': '+',
};

function parseNumericTick(str: string): number | null {
  const cleaned = str.trim().replace(/\u2212/g, '-'); // Unicode minus
  // Power-of-10 caret or Unicode superscript notation: 10^-3, 10^{-3}, 10⁻³
  const caretMatch = /^10\^\{?([+-]?\d+)\}?$/.exec(cleaned);
  if (caretMatch) {
    const exp = Number(caretMatch[1]);
    return Number.isFinite(exp) && Math.abs(exp) <= 30 ? 10 ** exp : null;
  }
  if (cleaned.startsWith('10') && cleaned.length > 2) {
    const rest = cleaned.slice(2);
    let mapped = '';
    let allSup = true;
    for (const ch of rest) {
      if (ch in SUPERSCRIPT_MAP) mapped += SUPERSCRIPT_MAP[ch];
      else { allSup = false; break; }
    }
    if (allSup && /^[+-]?\d+$/.test(mapped)) {
      const exp = Number(mapped);
      return Number.isFinite(exp) && Math.abs(exp) <= 30 ? 10 ** exp : null;
    }
  }
  if (!/^[+-]?(\d+(\.\d+)?|\.\d+)([eE][+-]?\d+)?$/.test(cleaned)) return null;
  const val = Number(cleaned);
  return Number.isFinite(val) ? val : null;
}

/**
 * Merge Matplotlib / LaTeX split power-of-10 tick labels where "10" and its elevated
 * superscript exponent (e.g. "-3" or "−2") appear as separate adjacent TextTokens.
 */
function mergePowerOfTenTokens(tokens: TextToken[]): TextToken[] {
  const consumed = new Set<number>();
  const out: TextToken[] = [];

  for (let i = 0; i < tokens.length; i++) {
    if (consumed.has(i)) continue;
    const base = tokens[i];
    if (base.str.trim() === '10') {
      // Look for an adjacent smaller/elevated integer exponent token immediately to the right
      let bestJ = -1;
      let bestDist = Infinity;
      const baseRight = base.x + base.width;
      for (let j = 0; j < tokens.length; j++) {
        if (j === i || consumed.has(j)) continue;
        const cand = tokens[j];
        const cleanedExp = cand.str.trim().replace(/\u2212/g, '-');
        if (!/^[+-]?\d{1,2}$/.test(cleanedExp)) continue;
        const dx = cand.x - baseRight;
        const dy = cand.y - base.y;
        if (
          dx >= -2.5 &&
          dx <= Math.max(10, base.height * 1.4) &&
          dy >= base.height * 0.12 &&
          dy <= base.height * 1.15 &&
          cand.height <= base.height * 0.95
        ) {
          const dist = Math.hypot(dx, dy);
          if (dist < bestDist) {
            bestDist = dist;
            bestJ = j;
          }
        }
      }
      if (bestJ >= 0) {
        const expTok = tokens[bestJ];
        const expStr = expTok.str.trim().replace(/\u2212/g, '-');
        consumed.add(i);
        consumed.add(bestJ);
        out.push({
          str: `10^${expStr}`,
          x: base.x,
          y: base.y,
          width: expTok.x + expTok.width - base.x,
          height: base.height,
        });
        continue;
      }
    }
    out.push(base);
  }
  return out;
}

/**
 * Invert a log10-axis normalized curve yLogNorm in [0, 1] back into linear data space
 * normalized to [0, 1] (preserving exact affine proportionality to true linear data).
 */
export function invertLog10Norm(
  yLogNorm: Float64Array,
  yLogMin: number,
  yLogMax: number
): Float64Array {
  const n = yLogNorm.length;
  const span = yLogMax - yLogMin;
  const raw = new Float64Array(n);
  let vMin = Infinity;
  let vMax = -Infinity;
  for (let i = 0; i < n; i++) {
    const exp = Math.max(-30, Math.min(30, yLogMin + yLogNorm[i] * span));
    const v = 10 ** exp;
    raw[i] = v;
    if (v < vMin) vMin = v;
    if (v > vMax) vMax = v;
  }
  const range = vMax - vMin;
  if (!Number.isFinite(range) || range < 1e-30) {
    return new Float64Array(yLogNorm);
  }
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = (raw[i] - vMin) / range;
  }
  return out;
}

function fitLinearTicks(
  pairs: Array<{ coord: number; val: number }>
): { slope: number; intercept: number; r2: number } | null {
  if (pairs.length < 3) return null;
  // Deduplicate by val
  const uniq = new Map<number, number[]>();
  for (const p of pairs) {
    const arr = uniq.get(p.val) ?? [];
    arr.push(p.coord);
    uniq.set(p.val, arr);
  }
  if (uniq.size < 3) return null;

  const xs: number[] = [];
  const ys: number[] = [];
  for (const [val, coords] of uniq) {
    const meanCoord = coords.reduce((a, b) => a + b, 0) / coords.length;
    xs.push(meanCoord);
    ys.push(val);
  }

  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  if (sxx < 1e-9 || syy < 1e-12) return null;
  const slope = sxy / sxx;
  const intercept = my - slope * mx;
  let ssRes = 0;
  for (let i = 0; i < n; i++) {
    const err = ys[i] - (slope * xs[i] + intercept);
    ssRes += err * err;
  }
  const r2 = 1 - ssRes / syy;
  return { slope, intercept, r2 };
}

interface YAxisFit {
  scale: 'linear' | 'log10';
  slope: number;
  intercept: number;
  r2: number;
}

function fitYAxisScale(pairs: Array<{ coord: number; val: number }>): YAxisFit | null {
  const lin = fitLinearTicks(pairs);
  const posPairs = pairs.filter((p) => p.val > 0);
  if (posPairs.length >= 3) {
    const logPairs = posPairs.map((p) => ({ coord: p.coord, val: Math.log10(p.val) }));
    const logVals = logPairs.map((p) => p.val);
    const decadeSpan = Math.max(...logVals) - Math.min(...logVals);
    const logFit = fitLinearTicks(logPairs);
    if (
      logFit &&
      logFit.r2 > 0.999 &&
      logFit.slope > 0 &&
      decadeSpan >= 1.5 &&
      (!lin || lin.r2 < 0.99)
    ) {
      return { scale: 'log10', slope: logFit.slope, intercept: logFit.intercept, r2: logFit.r2 };
    }
  }
  if (lin && lin.r2 > 0.999 && lin.slope > 0) {
    return { scale: 'linear', slope: lin.slope, intercept: lin.intercept, r2: lin.r2 };
  }
  return null;
}

/**
 * Opportunistic linear or log10 tick-label calibration from PDF.js text tokens near the axis box.
 * Automatically merges split Matplotlib/LaTeX power-of-10 superscript tokens (e.g. "10" + "-3").
 */
export function calibrateAxesFromText(
  box: AxisBoxPt,
  tokens: TextToken[]
): CalibratedAxes | undefined {
  if (tokens.length === 0) return undefined;

  const mergedTokens = mergePowerOfTenTokens(tokens);
  const yLeftPairs: Array<{ coord: number; val: number }> = [];
  const yRightPairs: Array<{ coord: number; val: number }> = [];
  const xBotPairs: Array<{ coord: number; val: number }> = [];

  for (const tk of mergedTokens) {
    const val = parseNumericTick(tk.str);
    if (val === null) continue;
    const tcx = tk.x + tk.width * 0.5;
    const tcy = tk.y + tk.height * 0.36;

    // Left y-ticks (strictly to the left of the left spine, widened to 42pt for 1e-04 / 10^-3)
    if (tcx >= box.x0 - 42 && tcx <= box.x0 - 1.5 && tcy >= box.y0 - 4 && tcy <= box.y1 + 4) {
      yLeftPairs.push({ coord: tcy, val });
    }
    // Right y-ticks (strictly to the right of the right spine)
    if (tcx >= box.x1 + 1.5 && tcx <= box.x1 + 42 && tcy >= box.y0 - 4 && tcy <= box.y1 + 4) {
      yRightPairs.push({ coord: tcy, val });
    }
    // Bottom x-ticks (below the bottom spine)
    if (tcy >= box.y0 - 18 && tcy <= box.y0 - 1.5 && tcx >= box.x0 - 10 && tcx <= box.x1 + 10) {
      xBotPairs.push({ coord: tcx, val });
    }
  }

  const yFitLeft = fitYAxisScale(yLeftPairs);
  const yFitRight = fitYAxisScale(yRightPairs);
  const yFit = yFitRight ?? yFitLeft;
  if (!yFit) return undefined;

  const xFit = fitLinearTicks(xBotPairs);
  const xMin = xFit && xFit.r2 > 0.998 && xFit.slope > 0 ? xFit.slope * box.x0 + xFit.intercept : 0;
  const xMax = xFit && xFit.r2 > 0.998 && xFit.slope > 0 ? xFit.slope * box.x1 + xFit.intercept : 1;

  if (yFit.scale === 'log10') {
    const yLogMin = yFit.slope * box.y0 + yFit.intercept;
    const yLogMax = yFit.slope * box.y1 + yFit.intercept;
    return {
      xMin,
      xMax,
      yMin: 10 ** Math.max(-30, Math.min(30, yLogMin)),
      yMax: 10 ** Math.max(-30, Math.min(30, yLogMax)),
      yScale: 'log10',
      yLogMin,
      yLogMax,
    };
  }

  const yMin = yFit.slope * box.y0 + yFit.intercept;
  const yMax = yFit.slope * box.y1 + yFit.intercept;
  return { xMin, xMax, yMin, yMax, yScale: 'linear' };
}
