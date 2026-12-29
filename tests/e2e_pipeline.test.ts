import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ALL_GENERATORS } from '../src/prng/index.ts';
import { runForensicScan } from '../src/forensics/pipeline.ts';

const SYNTH_PDF = path.resolve('tests/fixtures/synthetic_paper.pdf');
const REAL_SAGA_PDF = 'f:\\Workspace\\papers\\SAGA_ Charles_Ling.pdf';

describe('Full end-to-end forensic scan pipeline', () => {
  it('E2E synthetic_paper.pdf: confirms all 15 synthetic curves, detects cross-page reuse + 0.00634 shift, warns raster page 4, 0 false positives on 3 honest curves', async () => {
    const data = new Uint8Array(fs.readFileSync(SYNTH_PDF));
    const report = await runForensicScan(data, 'synthetic_paper.pdf', {
      mode: 'fast',
      generators: ALL_GENERATORS,
      fftArbitraryOffset: false,
    });

    expect(report.overallVerdict).toBe('confirmed_synthetic');
    expect(report.curves.length).toBe(18);
    expect(report.extraction.rasterOnlyPages).toContain(4);

    // Page 1 (6 curves) + Page 2 (6 curves) = 12 SAGA-style confirmed curves
    const p12 = report.curves.filter((c) => c.curve.page === 1 || c.curve.page === 2);
    expect(p12.length).toBe(12);
    for (const item of p12) {
      expect(item.verdict, `${item.curve.label} should be confirmed_synthetic`).toBe('confirmed_synthetic');
      expect(item.fit!.rmsNorm).toBeLessThan(1e-4);
    }
    const p1Seeds = p12.filter((c) => c.curve.page === 1).map((c) => c.bestHit!.seed).sort((a, b) => a - b);
    expect(p1Seeds).toEqual([43, 47, 47, 51, 102, 553]);

    // Page 3: first 3 are synthetic (PCG64(7), MT19937(42)@100, pyrandom(42)), last 3 are honest controls!
    const p3 = report.curves.filter((c) => c.curve.page === 3);
    expect(p3.length).toBe(6);
    const p3Confirmed = p3.filter((c) => c.verdict === 'confirmed_synthetic');
    const p3NoHit = p3.filter((c) => c.verdict === 'no_hit');
    expect(p3Confirmed.length).toBe(3);
    expect(p3NoHit.length).toBe(3); // ZERO false positives on the 3 honest curves!

    const p3HitDesc = p3Confirmed.map((c) => `${c.bestHit!.generator}:${c.bestHit!.seed}@${c.bestHit!.offset}`).sort();
    expect(p3HitDesc).toEqual(['mt19937_randn:42@100', 'pcg64_normal:7@0', 'pyrandom_gauss:42@0']);

    // Cross-curve reuse: at least 6 cross-page identical pairs + the 0.00634 vertical shift pair
    expect(report.reuseMatches.length).toBeGreaterThanOrEqual(7);
    expect(report.reuseMatches.some((m) => m.relation === 'identical' && m.pageA !== m.pageB)).toBe(true);
    expect(
      report.reuseMatches.some((m) => m.relation === 'vertical_shift' && Math.abs(Math.abs(m.shift) - 0.00634) < 5e-4)
    ).toBe(true);

    // Minimal Python code generated
    expect(report.minimalPythonCode).toContain('np.random.seed(43)');
    expect(report.minimalPythonCode).toContain('np.random.default_rng(7)');
    expect(report.minimalPythonCode).toContain('random.Random(42)');
  }, 60000);

  it('Review Focus: AbortSignal cancels scan promptly without resolving stale state', async () => {
    const data = new Uint8Array(fs.readFileSync(SYNTH_PDF));
    const ac = new AbortController();
    const promise = runForensicScan(
      data,
      'synthetic_paper.pdf',
      { pages: [1, 2], mode: 'fast', generators: ALL_GENERATORS, fftArbitraryOffset: false },
      (p) => {
        if (p.percent >= 10) ac.abort();
      },
      ac.signal
    );
    await expect(promise).rejects.toThrow(/cancel|abort/i);
  });

  it.skipIf(!fs.existsSync(REAL_SAGA_PDF))(
    'local real-PDF E2E: SAGA_ Charles_Ling.pdf pp. 21-22 confirms all 12 SAGA SAD curves (43,47,51,102,553) and 6 cross-figure copy pairs',
    async () => {
      const data = new Uint8Array(fs.readFileSync(REAL_SAGA_PDF));
      const report = await runForensicScan(data, 'SAGA_ Charles_Ling.pdf', {
        pages: [21, 22],
        mode: 'fast',
        generators: ['mt19937_randn', 'pcg64_normal'],
        fftArbitraryOffset: false,
      });

      expect(report.overallVerdict).toBe('confirmed_synthetic');
      expect(report.curves.length).toBe(12);
      for (const item of report.curves) {
        expect(item.verdict, `${item.curve.label} should be confirmed_synthetic`).toBe('confirmed_synthetic');
        expect(item.fit!.rmsNorm).toBeLessThan(2e-5);
      }

      const seeds21 = report.curves.filter((c) => c.curve.page === 21).map((c) => c.bestHit!.seed).sort((a, b) => a - b);
      const seeds22 = report.curves.filter((c) => c.curve.page === 22).map((c) => c.bestHit!.seed).sort((a, b) => a - b);
      expect(seeds21).toEqual([43, 47, 47, 51, 102, 553]);
      expect(seeds22).toEqual([43, 47, 47, 51, 102, 553]);

      const crossPageIdentical = report.reuseMatches.filter(
        (m) => m.pageA !== m.pageB && m.relation === 'identical'
      );
      expect(crossPageIdentical.length).toBe(6);

      const shiftPair = report.reuseMatches.find(
        (m) => m.relation === 'vertical_shift' && Math.abs(Math.abs(m.shift) - 0.00634) < 5e-4
      );
      expect(shiftPair).toBeDefined();
    },
    60000
  );
});
