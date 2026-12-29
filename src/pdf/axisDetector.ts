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

function parseNumericTick(str: string): number | null {
  const cleaned = str.trim().replace(/\u2212/g, '-'); // Unicode minus
  if (!/^[+-]?(\d+(\.\d+)?|\.\d+)([eE][+-]?\d+)?$/.test(cleaned)) return null;
  const val = Number(cleaned);
  return Number.isFinite(val) ? val : null;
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

/**
 * Opportunistic linear tick-label calibration from PDF.js text tokens near the axis box.
 * Returns calibrated (xMin, xMax, yMin, yMax) only when a crisp linear fit (R^2 > 0.999) is found.
 */
export function calibrateAxesFromText(
  box: AxisBoxPt,
  tokens: TextToken[]
): CalibratedAxes | undefined {
  if (tokens.length === 0) return undefined;

  const yLeftPairs: Array<{ coord: number; val: number }> = [];
  const yRightPairs: Array<{ coord: number; val: number }> = [];
  const xBotPairs: Array<{ coord: number; val: number }> = [];

  for (const tk of tokens) {
    const val = parseNumericTick(tk.str);
    if (val === null) continue;
    const tcx = tk.x + tk.width * 0.5;
    const tcy = tk.y + tk.height * 0.36;

    // Left y-ticks (strictly to the left of the left spine, aligned with [y0, y1])
    if (tcx >= box.x0 - 28 && tcx <= box.x0 - 1.5 && tcy >= box.y0 - 3 && tcy <= box.y1 + 3) {
      yLeftPairs.push({ coord: tcy, val });
    }
    // Right y-ticks (strictly to the right of the right spine)
    if (tcx >= box.x1 + 1.5 && tcx <= box.x1 + 28 && tcy >= box.y0 - 3 && tcy <= box.y1 + 3) {
      yRightPairs.push({ coord: tcy, val });
    }
    // Bottom x-ticks (below the bottom spine)
    if (tcy >= box.y0 - 18 && tcy <= box.y0 - 1.5 && tcx >= box.x0 - 10 && tcx <= box.x1 + 10) {
      xBotPairs.push({ coord: tcx, val });
    }
  }

  const yFitLeft = fitLinearTicks(yLeftPairs);
  const yFitRight = fitLinearTicks(yRightPairs);
  // Prefer right-axis fit if available (dual-axis plots often put metric on right) or higher R^2
  const yFit =
    yFitRight && yFitRight.r2 > 0.999 && yFitRight.slope > 0
      ? yFitRight
      : yFitLeft && yFitLeft.r2 > 0.999 && yFitLeft.slope > 0
        ? yFitLeft
        : null;

  if (!yFit) return undefined;

  const yMin = yFit.slope * box.y0 + yFit.intercept;
  const yMax = yFit.slope * box.y1 + yFit.intercept;

  const xFit = fitLinearTicks(xBotPairs);
  const xMin = xFit && xFit.r2 > 0.998 && xFit.slope > 0 ? xFit.slope * box.x0 + xFit.intercept : 0;
  const xMax = xFit && xFit.r2 > 0.998 && xFit.slope > 0 ? xFit.slope * box.x1 + xFit.intercept : 1;

  return { xMin, xMax, yMin, yMax };
}
