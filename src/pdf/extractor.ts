import {
  calibrateAxesFromText,
  collectAxisLines,
  detectAxisBoxForCurve,
  invertLog10Norm,
} from './axisDetector.ts';
import { resampleToUniformGrid } from './gridResampler.ts';
import type {
  ExtractedCurve,
  PdfExtractionResult,
  RawStrokedPath,
  TextToken,
} from './types.ts';

type Matrix6 = [number, number, number, number, number, number];

interface GraphicsState {
  ctm: Matrix6;
  strokeRgb: [number, number, number];
  strokeTransparent: boolean;
}

function mulMatrix(m1: Matrix6, m2: Matrix6): Matrix6 {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyMatrix(m: Matrix6, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function rgbToHex(rgb: [number, number, number]): string {
  const toByte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
  return (
    '#' +
    [toByte(rgb[0]), toByte(rgb[1]), toByte(rgb[2])]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
  );
}

function parseStrokeRgbArgs(args: unknown[]): [number, number, number] {
  if (args.length === 1 && typeof args[0] === 'string') {
    const hex = args[0].trim();
    if (hex.startsWith('#') && hex.length === 7) {
      return [
        parseInt(hex.slice(1, 3), 16) / 255,
        parseInt(hex.slice(3, 5), 16) / 255,
        parseInt(hex.slice(5, 7), 16) / 255,
      ];
    }
  }
  if (args.length >= 3 && typeof args[0] === 'number') {
    const r = Number(args[0]);
    const g = Number(args[1]);
    const b = Number(args[2]);
    // pdfjs sometimes uses 0..255 or 0..1
    const scale = r > 1 || g > 1 || b > 1 ? 1 / 255 : 1;
    return [r * scale, g * scale, b * scale];
  }
  return [0, 0, 0];
}

function parseCmykToRgb(args: unknown[]): [number, number, number] {
  const c = Number(args[0] ?? 0);
  const m = Number(args[1] ?? 0);
  const y = Number(args[2] ?? 0);
  const k = Number(args[3] ?? 0);
  return [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)];
}

/**
 * Decode pdfjs-dist v5 OPS.constructPath args ([paintOp, [Float32Array], minMax])
 * as well as legacy v3/v4 format ([opsArr, coordsArr]) into subpaths of transformed (x, y) points.
 */
function decodeConstructPath(
  args: unknown[],
  ctm: Matrix6,
  OPS: Record<string, number>
): { isStroked: boolean; subpaths: Array<Array<[number, number]>> } {
  const subpaths: Array<Array<[number, number]>> = [];
  let current: Array<[number, number]> = [];
  const flush = () => {
    if (current.length >= 2) subpaths.push(current);
    current = [];
  };

  // Detect pdfjs v5 packed format: args[0] is a numeric paintOp, args[1] is [Float32Array | null]
  if (typeof args[0] === 'number') {
    const paintOp = args[0];
    const isStroked =
      paintOp === OPS.stroke ||
      paintOp === OPS.closeStroke ||
      paintOp === OPS.fillStroke ||
      paintOp === OPS.eoFillStroke ||
      paintOp === OPS.closeFillStroke ||
      paintOp === OPS.closeEOFillStroke;
    if (!isStroked) return { isStroked: false, subpaths };

    const container = args[1] as Array<Float32Array | number[] | null> | undefined;
    const buf = container && container[0];
    if (!buf) return { isStroked: true, subpaths };

    // pdfjs v5 DrawOPS: 0=moveTo, 1=lineTo, 2=curveTo, 3=quadraticCurveTo, 4=closePath
    let i = 0;
    while (i < buf.length) {
      const cmd = buf[i++];
      if (cmd === 0) {
        if (i + 2 > buf.length) break;
        flush();
        const x = buf[i++];
        const y = buf[i++];
        const pt = applyMatrix(ctm, x, y);
        if (Number.isFinite(pt[0]) && Number.isFinite(pt[1])) current.push(pt);
      } else if (cmd === 1) {
        if (i + 2 > buf.length) break;
        const x = buf[i++];
        const y = buf[i++];
        const pt = applyMatrix(ctm, x, y);
        if (Number.isFinite(pt[0]) && Number.isFinite(pt[1])) current.push(pt);
      } else if (cmd === 2) {
        if (i + 6 > buf.length) break;
        i += 4; // skip control points, take endpoint
        const x3 = buf[i++];
        const y3 = buf[i++];
        const pt = applyMatrix(ctm, x3, y3);
        if (Number.isFinite(pt[0]) && Number.isFinite(pt[1])) current.push(pt);
      } else if (cmd === 3) {
        if (i + 4 > buf.length) break;
        i += 2;
        const x2 = buf[i++];
        const y2 = buf[i++];
        const pt = applyMatrix(ctm, x2, y2);
        if (Number.isFinite(pt[0]) && Number.isFinite(pt[1])) current.push(pt);
      } else if (cmd === 4) {
        if (current.length >= 2) {
          current.push(current[0]);
        }
        flush();
      } else {
        break;
      }
    }
    flush();
    return { isStroked: true, subpaths };
  }

  // Legacy format fallback: args = [ops[], coords[]]
  const ops = (args[0] as number[]) ?? [];
  const coords = (args[1] as number[]) ?? [];
  let ci = 0;
  for (const op of ops) {
    if (op === OPS.moveTo) {
      if (ci + 2 > coords.length) break;
      flush();
      const pt = applyMatrix(ctm, coords[ci++], coords[ci++]);
      if (Number.isFinite(pt[0]) && Number.isFinite(pt[1])) current.push(pt);
    } else if (op === OPS.lineTo) {
      if (ci + 2 > coords.length) break;
      const pt = applyMatrix(ctm, coords[ci++], coords[ci++]);
      if (Number.isFinite(pt[0]) && Number.isFinite(pt[1])) current.push(pt);
    } else if (op === OPS.curveTo) {
      if (ci + 6 > coords.length) break;
      ci += 4;
      const pt = applyMatrix(ctm, coords[ci++], coords[ci++]);
      if (Number.isFinite(pt[0]) && Number.isFinite(pt[1])) current.push(pt);
    } else if (op === OPS.rectangle) {
      if (ci + 4 > coords.length) break;
      flush();
      const rx = coords[ci++];
      const ry = coords[ci++];
      const rw = coords[ci++];
      const rh = coords[ci++];
      subpaths.push([
        applyMatrix(ctm, rx, ry),
        applyMatrix(ctm, rx + rw, ry),
        applyMatrix(ctm, rx + rw, ry + rh),
        applyMatrix(ctm, rx, ry + rh),
        applyMatrix(ctm, rx, ry),
      ]);
    } else if (op === OPS.closePath) {
      if (current.length >= 2) current.push(current[0]);
      flush();
    }
  }
  flush();
  return { isStroked: true, subpaths };
}

function computeBBox(pts: Array<[number, number]>) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return { x0, y0, x1, y1 };
}

function isCandidateDataCurve(p: RawStrokedPath): boolean {
  const pts = p.points;
  if (pts.length < 15) return false;
  if (
    !Number.isFinite(p.bbox.x0) ||
    !Number.isFinite(p.bbox.x1) ||
    !Number.isFinite(p.bbox.y0) ||
    !Number.isFinite(p.bbox.y1)
  ) {
    return false;
  }
  const w = p.bbox.x1 - p.bbox.x0;
  const h = p.bbox.y1 - p.bbox.y0;
  if (w < 20 || h < 4) return false;

  // Check x is predominantly monotonic (data curve vs closed polygon/glyph/circle!)
  let inc = 0;
  let dec = 0;
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - pts[i - 1][0];
    if (dx > 1e-4) inc++;
    else if (dx < -1e-4) dec++;
  }
  const totalMoves = inc + dec;
  if (totalMoves < 14) return false;
  const monoRatio = Math.max(inc, dec) / totalMoves;
  if (monoRatio < 0.92) return false;

  // Exclude very light gray gridlines/axes (white/near-white)
  const [r, g, b] = p.strokeRgb;
  if (r > 0.92 && g > 0.92 && b > 0.92) return false;

  return true;
}

let cachedPdfjs: typeof import('pdfjs-dist') | null = null;

async function loadPdfJs() {
  if (cachedPdfjs) return cachedPdfjs;
  // Always use pdfjs-dist's official legacy build (includes core-js polyfills for
  // Map.prototype.getOrInsertComputed, Promise.withResolvers, Uint8Array.toHex/toBase64, etc.)
  // so Safari and non-ES2026 browsers work reliably on both main thread and worker.
  const mod = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as typeof import('pdfjs-dist');
  if (
    typeof window !== 'undefined' &&
    typeof document !== 'undefined' &&
    !mod.GlobalWorkerOptions.workerSrc
  ) {
    mod.GlobalWorkerOptions.workerSrc = new URL(
      'pdfjs-dist/legacy/build/pdf.worker.min.mjs',
      import.meta.url
    ).toString();
  }
  cachedPdfjs = mod;
  return cachedPdfjs;
}

export async function extractPdfCurves(
  data: Uint8Array,
  options?: {
    pages?: number[];
    onPageProgress?: (done: number, total: number) => void;
    signal?: AbortSignal;
  }
): Promise<PdfExtractionResult> {
  if (!data || data.byteLength < 8) {
    throw new Error('Invalid PDF file: file is empty or too small.');
  }

  const pdfjs = await loadPdfJs();
  const OPS = pdfjs.OPS as unknown as Record<string, number>;

  const loadingTask = pdfjs.getDocument({
    data: data.slice(),
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0,
  });
  let doc;
  try {
    doc = await loadingTask.promise;
  } catch (err) {
    await loadingTask.destroy().catch(() => {});
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to open PDF document: ${msg}`);
  }

  const numPages = doc.numPages;
  const pageList =
    options?.pages && options.pages.length > 0
      ? options.pages.filter((p) => Number.isInteger(p) && p >= 1 && p <= numPages)
      : Array.from({ length: numPages }, (_, i) => i + 1);

  const curves: ExtractedCurve[] = [];
  const rasterOnlyPages: number[] = [];
  const rasterImagePages: Array<{ page: number; imageCount: number }> = [];
  const warnings: string[] = [];

  try {
    for (let pi = 0; pi < pageList.length; pi++) {
      if (options?.signal?.aborted) {
        throw new DOMException('Scan cancelled', 'AbortError');
      }
      const pageNo = pageList[pi];
      const page = await doc.getPage(pageNo);
      try {
        const opList = await page.getOperatorList();

        // Extract text tokens for opportunistic axis tick calibration
        const textTokens: TextToken[] = [];
        try {
          const tc = await page.getTextContent();
          for (const item of tc.items) {
            if ('str' in item && item.str.trim().length > 0) {
              const tr = item.transform;
              textTokens.push({
                str: item.str,
                x: tr[4],
                y: tr[5],
                width: item.width || 0,
                height: Math.hypot(tr[2], tr[3]) || item.height || 8,
              });
            }
          }
        } catch {
          // Text extraction is strictly opportunistic; ignore errors
        }

        const stack: GraphicsState[] = [];
        let state: GraphicsState = {
          ctm: [1, 0, 0, 1, 0, 0],
          strokeRgb: [0, 0, 0],
          strokeTransparent: false,
        };

        const allStroked: RawStrokedPath[] = [];
        let pendingSubpaths: Array<Array<[number, number]>> = [];
        let largeRasterCount = 0;

        const fnArr = opList.fnArray;
        const argsArr = opList.argsArray;

        for (let i = 0; i < fnArr.length; i++) {
          const fn = fnArr[i];
          const args = argsArr[i] ?? [];

          if (fn === OPS.save) {
            stack.push({
              ctm: [...state.ctm] as Matrix6,
              strokeRgb: [...state.strokeRgb] as [number, number, number],
              strokeTransparent: state.strokeTransparent,
            });
          } else if (fn === OPS.restore) {
            const prev = stack.pop();
            if (prev) state = prev;
          } else if (fn === OPS.transform) {
            const m = args as unknown as Matrix6;
            state.ctm = mulMatrix(state.ctm, m);
          } else if (fn === OPS.paintFormXObjectBegin) {
            stack.push({
              ctm: [...state.ctm] as Matrix6,
              strokeRgb: [...state.strokeRgb] as [number, number, number],
              strokeTransparent: state.strokeTransparent,
            });
            const mat = args[0] as Matrix6 | null | undefined;
            if (mat && mat.length === 6) {
              state.ctm = mulMatrix(state.ctm, mat);
            }
          } else if (fn === OPS.paintFormXObjectEnd) {
            const prev = stack.pop();
            if (prev) state = prev;
          } else if (OPS.setStrokeTransparent !== undefined && fn === OPS.setStrokeTransparent) {
            state.strokeTransparent = true;
          } else if (fn === OPS.setStrokeRGBColor) {
            state.strokeTransparent = false;
            state.strokeRgb = parseStrokeRgbArgs(args);
          } else if (fn === OPS.setStrokeGray) {
            state.strokeTransparent = false;
            const g = Number(args[0] ?? 0);
            state.strokeRgb = [g, g, g];
          } else if (fn === OPS.setStrokeCMYKColor) {
            state.strokeTransparent = false;
            state.strokeRgb = parseCmykToRgb(args);
          } else if (fn === OPS.setStrokeColor || fn === OPS.setStrokeColorN) {
            state.strokeTransparent = false;
            if (args.length >= 3 && typeof args[0] === 'number') {
              state.strokeRgb = parseStrokeRgbArgs(args);
            } else if (args.length === 1 && typeof args[0] === 'number') {
              const g = Number(args[0]);
              state.strokeRgb = [g, g, g];
            }
          } else if (fn === OPS.constructPath) {
            const decoded = decodeConstructPath(args, state.ctm, OPS);
            if (typeof args[0] === 'number') {
              // pdfjs v5: constructPath already includes the paintOp!
              if (decoded.isStroked && !state.strokeTransparent) {
                const hex = rgbToHex(state.strokeRgb);
                for (const sp of decoded.subpaths) {
                  allStroked.push({
                    points: sp,
                    strokeRgb: [...state.strokeRgb] as [number, number, number],
                    strokeHex: hex,
                    bbox: computeBBox(sp),
                  });
                }
              }
            } else {
              pendingSubpaths.push(...decoded.subpaths);
            }
          } else if (
            fn === OPS.stroke ||
            fn === OPS.closeStroke ||
            fn === OPS.fillStroke ||
            fn === OPS.eoFillStroke ||
            fn === OPS.closeFillStroke ||
            fn === OPS.closeEOFillStroke
          ) {
            if (pendingSubpaths.length > 0 && !state.strokeTransparent) {
              const hex = rgbToHex(state.strokeRgb);
              for (const sp of pendingSubpaths) {
                allStroked.push({
                  points: sp,
                  strokeRgb: [...state.strokeRgb] as [number, number, number],
                  strokeHex: hex,
                  bbox: computeBBox(sp),
                });
              }
            }
            pendingSubpaths = [];
          } else if (fn === OPS.fill || fn === OPS.eoFill || fn === OPS.endPath) {
            pendingSubpaths = [];
          } else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
            // Estimate rendered size via CTM (ignore tiny icons < 32pt)
            const sx = Math.hypot(state.ctm[0], state.ctm[1]);
            const sy = Math.hypot(state.ctm[2], state.ctm[3]);
            if (sx >= 32 && sy >= 32) {
              largeRasterCount++;
            }
          }
        }

        const axisLines = collectAxisLines(allStroked);
        const candidates = allStroked.filter(isCandidateDataCurve);

        // Sort curves in natural reading order: top-to-bottom (higher PDF y first), left-to-right
        candidates.sort((a, b) => {
          const ay = 0.5 * (a.bbox.y0 + a.bbox.y1);
          const by = 0.5 * (b.bbox.y0 + b.bbox.y1);
          if (Math.abs(ay - by) > 45) return by - ay;
          return a.bbox.x0 - b.bbox.x0;
        });

        // Deduplicate identical overlapped strokes (e.g., double-drawn vector paths)
        const deduped: RawStrokedPath[] = [];
        for (const c of candidates) {
          const isDup = deduped.some(
            (d) =>
              d.points.length === c.points.length &&
              Math.abs(d.bbox.x0 - c.bbox.x0) < 0.2 &&
              Math.abs(d.bbox.y0 - c.bbox.y0) < 0.2 &&
              Math.abs(d.bbox.x1 - c.bbox.x1) < 0.2 &&
              Math.abs(d.bbox.y1 - c.bbox.y1) < 0.2
          );
          if (!isDup) deduped.push(c);
        }

        for (let idx = 0; idx < deduped.length; idx++) {
          const raw = deduped[idx];
          const axisBox = detectAxisBoxForCurve(raw, axisLines);
          const resampled = resampleToUniformGrid(raw.points, axisBox.y0, axisBox.y1);
          const calibrated = calibrateAxesFromText(axisBox, textTokens);
          let yNorm = resampled.yNorm;
          let yScale: 'linear' | 'log10' = 'linear';
          let logDecades: number | undefined;
          if (
            calibrated?.yScale === 'log10' &&
            calibrated.yLogMin !== undefined &&
            calibrated.yLogMax !== undefined &&
            calibrated.yLogMax > calibrated.yLogMin
          ) {
            yNorm = invertLog10Norm(resampled.yNorm, calibrated.yLogMin, calibrated.yLogMax);
            yScale = 'log10';
            logDecades = calibrated.yLogMax - calibrated.yLogMin;
          }
          curves.push({
            id: `p${pageNo}_c${idx + 1}`,
            page: pageNo,
            subplotIndex: idx + 1,
            label: `Page ${pageNo} #${idx + 1}`,
            strokeRgb: raw.strokeRgb,
            strokeHex: raw.strokeHex,
            rawPoints: raw.points,
            nVerts: raw.points.length,
            gridLength: resampled.gridLength,
            gridError: resampled.gridError,
            yNorm,
            presentMask: resampled.presentMask,
            axisBoxPt: axisBox,
            calibratedAxes: calibrated,
            yScale,
            logDecades,
          });
        }

        if (largeRasterCount > 0) {
          rasterImagePages.push({ page: pageNo, imageCount: largeRasterCount });
          if (deduped.length === 0) {
            rasterOnlyPages.push(pageNo);
          }
        }
      } finally {
        page.cleanup();
      }
      options?.onPageProgress?.(pi + 1, pageList.length);
    }
  } finally {
    await doc.destroy().catch(() => {});
  }

  if (rasterOnlyPages.length > 0) {
    warnings.push(
      `Pages [${rasterOnlyPages.join(', ')}] contain raster images (PNG/JPEG) with no vector curves; bitmap tracing is not covered in v1.`
    );
  }
  const mixedRasterPages = rasterImagePages
    .map((r) => r.page)
    .filter((p) => !rasterOnlyPages.includes(p));
  if (mixedRasterPages.length > 0) {
    warnings.push(
      `Pages [${mixedRasterPages.join(', ')}] contain embedded raster images alongside vector curves; any bitmap-only plots on these pages are not covered in v1.`
    );
  }

  return {
    numPages,
    scannedPages: pageList,
    curves,
    rasterOnlyPages,
    rasterImagePages,
    warnings,
  };
}
