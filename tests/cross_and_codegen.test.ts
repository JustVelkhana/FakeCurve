import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateStream } from '../src/prng/index.ts';
import type { ExtractedCurve } from '../src/pdf/types.ts';
import { detectCrossCurveReuse } from '../src/forensics/crossCurve.ts';
import { generateMarkdownReport, generateMinimalPythonCode } from '../src/forensics/codegen.ts';
import type { AnalyzedCurve, FullScanReport } from '../src/forensics/types.ts';

function makeCurve(
  id: string,
  page: number,
  xOffset: number,
  yNorm: Float64Array,
  strokeHex = '#f16c23'
): ExtractedCurve {
  const n = yNorm.length;
  return {
    id,
    page,
    subplotIndex: 1,
    label: `Page ${page} ${id}`,
    strokeRgb: [0.945, 0.424, 0.137],
    strokeHex,
    rawPoints: Array.from(yNorm, (y, i) => [xOffset + i * 0.4, 200 + y * 68]),
    nVerts: n,
    gridLength: n,
    gridError: 0.001,
    yNorm,
    presentMask: new Uint8Array(n).fill(1),
    axisBoxPt: { x0: xOffset, y0: 200, x1: xOffset + 80, y1: 268, widthPt: 80, heightPt: 68 },
  };
}

describe('Cross-curve reuse detector & minimal Python/Markdown generator', () => {
  it('detects identical cross-page copy, +0.00634 vertical shift, and 13/11 affine rescale', () => {
    const n = 200;
    const z = generateStream('mt19937_randn', 47, n);
    const yBase = new Float64Array(n);
    const yShift = new Float64Array(n);
    const yScale = new Float64Array(n);
    const yCopy = new Float64Array(n);

    for (let t = 0; t < n; t++) {
      const v = 0.06 + 0.53 * Math.exp(-t / 38) + 0.003 * z[t];
      yBase[t] = v;
      yCopy[t] = v + 1e-6;
      yShift[t] = v - 0.00634;
      yScale[t] = v * (13 / 11);
    }

    const curves = [
      makeCurve('a', 21, 50, yBase),
      makeCurve('b', 22, 50, yCopy),
      makeCurve('c', 21, 200, yShift),
      makeCurve('d', 22, 200, yScale),
    ];

    const matches = detectCrossCurveReuse(curves);
    const byPair = (x: string, y: string) =>
      matches.find((m) => (m.curveAId === x && m.curveBId === y) || (m.curveAId === y && m.curveBId === x));

    const mCopy = byPair('a', 'b');
    expect(mCopy).toBeDefined();
    expect(mCopy!.relation).toBe('identical');
    expect(mCopy!.diff2Corr).toBeGreaterThan(0.999);

    const mShift = byPair('a', 'c');
    expect(mShift).toBeDefined();
    expect(mShift!.relation).toBe('vertical_shift');
    expect(Math.abs(Math.abs(mShift!.shift) - 0.00634)).toBeLessThan(1e-4);

    const mScale = byPair('a', 'd');
    expect(mScale).toBeDefined();
    expect(mScale!.relation).toBe('affine_rescale');
    expect(Math.abs(mScale!.scale - 13 / 11) < 0.01 || Math.abs(mScale!.scale - 11 / 13) < 0.01).toBe(true);
  });

  it('ignores distinct curves sharing only the same smooth exponential trend with independent noise', () => {
    const n = 200;
    const z1 = generateStream('mt19937_randn', 1, n);
    const z2 = generateStream('mt19937_randn', 2, n);
    const y1 = new Float64Array(n);
    const y2 = new Float64Array(n);
    for (let t = 0; t < n; t++) {
      y1[t] = 0.05 + 0.5 * Math.exp(-t / 30) + 0.005 * z1[t];
      y2[t] = 0.05 + 0.5 * Math.exp(-t / 30) + 0.005 * z2[t];
    }
    const matches = detectCrossCurveReuse([makeCurve('c1', 1, 50, y1), makeCurve('c2', 1, 200, y2)]);
    expect(matches.length).toBe(0);
  });

  it('Review Focus: generates valid compilable Python for MT19937/PCG64/pyrandom and escapes tricky filenames', () => {
    const dummyY = new Float64Array(100).fill(0.5);
    const c1 = makeCurve('p1_c1', 1, 50, dummyY, '#f16c23');
    const c2 = makeCurve('p2_c1', 2, 50, dummyY, '#1f77b4');
    const c3 = makeCurve('p3_c1', 3, 50, dummyY, '#d62728');

    const analyzed: AnalyzedCurve[] = [
      {
        curve: c1,
        verdict: 'confirmed_synthetic',
        bestHit: { generator: 'mt19937_randn', seed: 43, offset: 0, filter: 'raw', residualKind: 'exp', r: 0.999, sign: 1 },
        fit: {
          kind: 'exp_damped_sin',
          params: { c: 0.04, a: 0.52, tau: 30, d: 0.001, tau_s: 50, w: 0.3, phi: 0 },
          cleanParams: { c: 0.04, a: 0.52, tau: 30, d: 0.001, tau_s: 50, w: 0.3, phi: 0 },
          sigma: 0.003, rmsNorm: 1.4e-6, maxNorm: 4e-6, rmsPt: 0.0001, maxPt: 0.0003,
          predicted: dummyY, trendOnly: dummyY, rExact: 0.999999, rDetrend: 0.9996,
        },
        verification: {
          verdict: 'confirmed_synthetic', pRaw: 0, pAdj: 0, trialsEvaluated: 10000,
          controlSeedCount: 1000, controlCorrelations: [0.1], maxControlR: 0.28, bestControlSeed: 9,
          nextSeedRmsNorm: 0.003, nextSeedMseRatio: 5000000,
        },
      },
      {
        curve: c2,
        verdict: 'confirmed_synthetic',
        bestHit: { generator: 'pcg64_normal', seed: 7, offset: 0, filter: 'raw', residualKind: 'sg', r: 0.998, sign: 1 },
        fit: {
          kind: 'logistic',
          params: { c: 0.15, a: 0.7, t0: 40, k: 10 },
          cleanParams: { c: 0.15, a: 0.7, t0: 40, k: 10 },
          sigma: 0.015, rmsNorm: 2e-6, maxNorm: 5e-6, rmsPt: 0.0001, maxPt: 0.0003,
          predicted: dummyY, trendOnly: dummyY, rExact: 0.99999, rDetrend: 0.998,
        },
      },
      {
        curve: c3,
        verdict: 'confirmed_synthetic',
        bestHit: { generator: 'pyrandom_gauss', seed: 42, offset: 0, filter: 'raw', residualKind: 'sg', r: 0.997, sign: 1 },
        fit: {
          kind: 'linear',
          params: { c: 0.2, a: 0.005 },
          cleanParams: { c: 0.2, a: 0.005 },
          sigma: 0.018, rmsNorm: 3e-6, maxNorm: 6e-6, rmsPt: 0.0002, maxPt: 0.0004,
          predicted: dummyY, trendOnly: dummyY, rExact: 0.9999, rDetrend: 0.997,
        },
      },
    ];

    const trickyName = 'C:\\users\\Name\\x00\\U1234\\N{SNOWMAN}\\论文"测试"\\SAGA_ Charles_Ling (终稿).pdf';
    const code = generateMinimalPythonCode(analyzed, trickyName);
    expect(code).toContain('np.random.seed(43)');
    expect(code).toContain('np.random.default_rng(7)');
    expect(code).toContain('random.Random(42)');

    // Verify generated Python compiles cleanly with python3 (fallback to python on Windows)
    const tmpFile = path.join(os.tmpdir(), `fakecurve_test_${Date.now()}.py`);
    fs.writeFileSync(tmpFile, code, 'utf8');
    try {
      let compiled = false;
      for (const pyBin of ['python3', 'python']) {
        try {
          execFileSync(pyBin, ['-m', 'py_compile', tmpFile], { stdio: 'pipe' });
          compiled = true;
          break;
        } catch (err) {
          const codeErr = (err as NodeJS.ErrnoException)?.code;
          if (codeErr === 'ENOENT') continue;
          throw err;
        }
      }
      expect(compiled).toBe(true);
    } finally {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    }
  });

  it('Markdown report includes Disclaimer, escapes backtick/newline injection, and surfaces mixed rasterImagePages', () => {
    const report: FullScanReport = {
      filename: 'bad`name\n# Forged Verdict.pdf',
      scannedAtIso: '2026-12-29T10:00:00.000Z',
      elapsedMs: 1234,
      options: { mode: 'fast', generators: ['mt19937_randn'], fftArbitraryOffset: false },
      extraction: {
        numPages: 3,
        scannedPages: [1, 2, 3],
        curves: [],
        rasterOnlyPages: [],
        rasterImagePages: [{ page: 3, imageCount: 2 }],
        warnings: [],
      },
      curves: [],
      reuseMatches: [],
      overallVerdict: 'no_hit',
      minimalPythonCode: '',
    };
    const zh = generateMarkdownReport(report, 'zh');
    const en = generateMarkdownReport(report, 'en');
    expect(zh).toContain('免责声明');
    expect(en).toContain('Disclaimer');
    // Mixed vector+raster page 3 must be surfaced even when rasterOnlyPages is empty
    expect(zh).toMatch(/位图.*3/);
    expect(en).toMatch(/Raster.*3/i);
    // Filename newline + backtick injection must NOT produce a standalone heading line
    expect(zh).not.toMatch(/^# Forged Verdict/m);
    expect(en).not.toMatch(/^# Forged Verdict/m);
    expect(zh).toContain('``bad`name # Forged Verdict.pdf``');
    expect(en).toContain('``bad`name # Forged Verdict.pdf``');
  });
});
