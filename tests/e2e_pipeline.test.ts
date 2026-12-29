import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ALL_GENERATORS } from '../src/prng/index.ts';
import { runForensicScan } from '../src/forensics/pipeline.ts';
import { runSeedScanPool, verifyHitWithControlsPool } from '../src/worker/pool.ts';
import { generateStream } from '../src/prng/index.ts';
import { applyNoiseFilter } from '../src/forensics/seedScanner.ts';
import { fitFormulaForHit } from '../src/forensics/formulaFitter.ts';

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

  it('Review Focus: Web Worker pool terminates workers and ignores stale messages on AbortSignal (scan & verify)', async () => {
    const terminated: number[] = [];
    let staleDeliver: (() => void) | null = null;
    let idCounter = 0;

    class MockWorker {
      id = ++idCounter;
      onmessage: ((ev: { data: unknown }) => void) | null = null;
      onerror: ((err: { message: string }) => void) | null = null;
      postMessage(_msg: unknown) {
        staleDeliver = () => {
          this.onmessage?.({ data: { shardId: 0, hitsByCurve: {}, trialsByCurve: {} } });
        };
      }
      terminate() {
        terminated.push(this.id);
      }
    }

    const origWorker = globalThis.Worker;
    const origWindow = (globalThis as Record<string, unknown>).window;
    try {
      (globalThis as Record<string, unknown>).Worker = MockWorker;
      (globalThis as Record<string, unknown>).window = {};

      const ac = new AbortController();
      const y = new Float64Array(60).fill(0.5);
      const mask = new Uint8Array(60).fill(1);
      const scanPromise = runSeedScanPool(
        [{ id: 'c1', yNorm: y, presentMask: mask }],
        Array.from({ length: 100 }, (_, i) => i),
        ['mt19937_randn'],
        { fftArbitraryOffset: false },
        undefined,
        ac.signal
      );

      ac.abort();
      await expect(scanPromise).rejects.toThrow(/cancel|abort/i);
      expect(terminated.length).toBeGreaterThan(0);
      // Stale worker message after abort must not throw
      expect(() => staleDeliver?.()).not.toThrow();

      // Verify control-check worker offload also terminates cleanly on abort
      const terminatedBefore = terminated.length;
      const ac2 = new AbortController();
      const z = generateStream('mt19937_randn', 43, 60);
      const y2 = Float64Array.from(z, (v, t) => 0.2 + 0.5 * Math.exp(-t / 20) + 0.01 * v);
      const hit = { generator: 'mt19937_randn' as const, seed: 43, offset: 0, filter: 'raw' as const, residualKind: 'exp' as const, r: 0.99, sign: 1 as const };
      const fit = fitFormulaForHit(y2, mask, hit, 60);
      const verPromise = verifyHitWithControlsPool(y2, mask, hit, fit, 1000, 500, ac2.signal);
      ac2.abort();
      await expect(verPromise).rejects.toThrow(/cancel|abort/i);
      expect(terminated.length).toBeGreaterThan(terminatedBefore);
    } finally {
      (globalThis as Record<string, unknown>).Worker = origWorker;
      if (origWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = origWindow;
      }
    }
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
      expect(report.curves.length).toBe(24);
      const confirmed = report.curves.filter((c) => c.verdict === 'confirmed_synthetic');
      expect(confirmed.length).toBe(12);
      for (const item of confirmed) {
        expect(item.fit!.rmsNorm).toBeLessThan(2e-5);
      }

      const seeds21 = confirmed.filter((c) => c.curve.page === 21).map((c) => c.bestHit!.seed).sort((a, b) => a - b);
      const seeds22 = confirmed.filter((c) => c.curve.page === 22).map((c) => c.bestHit!.seed).sort((a, b) => a - b);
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

  it('Real-world regression (Agent-Reflex pattern): Seed-Broadcast catches deep-offset blocks (block 12 raw & block 16 MA5) once same seed hits earlier curve', async () => {
    // Build a minimal valid 1-page vector PDF in memory with 3 curves from pcg64_normal(7):
    // Curve 1: block 1 (@101, raw), Curve 2: block 12 (@1212, raw), Curve 3: block 16 (@1616, MA5)
    const n = 101;
    const z = generateStream('pcg64_normal', 7, 2000);
    const zB1 = z.subarray(101, 202);
    const zB12 = z.subarray(1212, 1313);
    const zB16Ma5 = applyNoiseFilter(z.subarray(1616, 1717), 'ma5');

    const curvesNorm = [
      Float64Array.from({ length: n }, (_, t) => 0.15 + 0.55 * (1 - Math.exp(-t / 25)) + 0.015 * zB1[t]),
      Float64Array.from({ length: n }, (_, t) => 0.20 + 0.50 * (1 - Math.exp(-t / 30)) + 0.015 * zB12[t]),
      Float64Array.from({ length: n }, (_, t) => 0.25 + 0.45 * (1 - Math.exp(-t / 20)) + 0.025 * zB16Ma5[t]),
    ];

    // Draw axis box [60, 100, 460, 300] and 3 curves inside it
    const cmds: string[] = ['0 0 0 RG 1 w 60 100 400 200 re S'];
    const colors = ['0.8 0.2 0.2 RG', '0.2 0.5 0.8 RG', '0.2 0.7 0.3 RG'];
    curvesNorm.forEach((arr, ci) => {
      cmds.push(colors[ci]);
      for (let t = 0; t < n; t++) {
        const x = (60 + (t / (n - 1)) * 400).toFixed(3);
        const y = (100 + arr[t] * 200).toFixed(3);
        cmds.push(`${x} ${y} ${t === 0 ? 'm' : 'l'}`);
      }
      cmds.push('S');
    });
    const stream = cmds.join('\n');
    const objs = [
      '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
      '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
      '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 520 400] /Contents 4 0 R >> endobj',
      `4 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj`,
    ];
    let pdf = '%PDF-1.4\n';
    const offsets: number[] = [0];
    for (const o of objs) {
      offsets.push(pdf.length);
      pdf += o + '\n';
    }
    const xrefPos = pdf.length;
    pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i < offsets.length; i++) {
      pdf += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
    }
    pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;

    const report = await runForensicScan(new TextEncoder().encode(pdf), 'multi_block.pdf', {
      mode: 'fast',
      generators: ['pcg64_normal'],
      fftArbitraryOffset: false,
    });

    expect(report.curves.length).toBe(3);
    const hits = report.curves
      .filter((c) => c.verdict !== 'no_hit')
      .map((c) => `${c.bestHit!.seed}@${c.bestHit!.offset}:${c.bestHit!.filter}`)
      .sort();
    expect(hits).toEqual(['7@101:raw', '7@1212:raw', '7@1616:ma5']);
  }, 30000);

  it('Log-scale y-axis E2E: automatically inverts ticked log10 plots and supports opt-in blindLogScan for tickless log plots', async () => {
    const n = 150;
    const z = generateStream('mt19937_randn', 43, n);
    // True linear-space curve spanning ~3 decades (0.002 -> 0.8), plotted on a log10 axis [-3, 0]
    const yLogMin = -3;
    const yLogMax = 0;
    const yNormOnLogAxis = new Float64Array(n);
    for (let t = 0; t < n; t++) {
      const yLin = 0.003 + 0.65 * Math.exp(-t / 22) + 0.0012 * z[t];
      const clamped = Math.max(10 ** yLogMin, yLin);
      yNormOnLogAxis[t] = (Math.log10(clamped) - yLogMin) / (yLogMax - yLogMin);
    }

    const buildLogPdf = (includeTicks: boolean): Uint8Array => {
      const cmds: string[] = ['0 0 0 RG 1 w 60 100 360 200 re S', '0.9 0.3 0.1 RG'];
      for (let t = 0; t < n; t++) {
        const x = (60 + (t / (n - 1)) * 360).toFixed(3);
        const y = (100 + yNormOnLogAxis[t] * 200).toFixed(3);
        cmds.push(`${x} ${y} ${t === 0 ? 'm' : 'l'}`);
      }
      cmds.push('S');
      if (includeTicks) {
        const labels = ['1e-3', '1e-2', '1e-1', '1e0'];
        cmds.push('BT /F1 8 Tf 0 0 0 rg');
        labels.forEach((lbl, idx) => {
          const y = (100 + (idx / 3) * 200 - 2.8).toFixed(2);
          cmds.push(`1 0 0 1 32 ${y} Tm (${lbl}) Tj`);
        });
        cmds.push('ET');
      }
      const stream = cmds.join('\n');
      const objs = [
        '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
        '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
        '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 480 360] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >> endobj',
        `4 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj`,
        '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
      ];
      let pdf = '%PDF-1.4\n';
      const offsets: number[] = [0];
      for (const o of objs) {
        offsets.push(pdf.length);
        pdf += o + '\n';
      }
      const xrefPos = pdf.length;
      pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
      for (let i = 1; i < offsets.length; i++) {
        pdf += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
      }
      pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
      return new TextEncoder().encode(pdf);
    };

    // Case A: Automatic detection & inversion from log10 text ticks (blindLogScan=false!)
    const autoReport = await runForensicScan(buildLogPdf(true), 'log_ticked.pdf', {
      mode: 'fast',
      generators: ['mt19937_randn'],
      fftArbitraryOffset: false,
    });
    expect(autoReport.curves.length).toBe(1);
    expect(autoReport.curves[0].curve.yScale).toBe('log10');
    expect(autoReport.curves[0].verdict).toBe('confirmed_synthetic');
    expect(autoReport.curves[0].bestHit!.seed).toBe(43);
    expect(autoReport.curves[0].fit!.rmsNorm).toBeLessThan(1e-4);

    // Case B: Opt-in blindLogScan for tickless log-scale plot (outlined/PPT ticks)
    // Use 4 decades so uninverted log curve is severely nonlinear (exp(-t/22) on log scale is linear,
    // while noise 0.0012*z / y(t) varies by 200x across the x-axis!).
    const blindReport = await runForensicScan(buildLogPdf(false), 'log_tickless.pdf', {
      mode: 'fast',
      generators: ['mt19937_randn'],
      fftArbitraryOffset: false,
      blindLogScan: true,
    });
    expect(blindReport.curves.length).toBe(1);
    expect(blindReport.curves[0].verdict).not.toBe('no_hit');
    expect(blindReport.curves[0].bestHit!.seed).toBe(43);
  }, 30000);
});
