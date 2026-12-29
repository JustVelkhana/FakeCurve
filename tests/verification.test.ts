import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import { generateStream } from '../src/prng/index.ts';
import { scanSeedShard } from '../src/forensics/seedScanner.ts';
import { fitFormulaForHit } from '../src/forensics/formulaFitter.ts';
import { verifyHitWithControls } from '../src/forensics/controlCheck.ts';
import { generateMinimalPythonCode } from '../src/forensics/codegen.ts';
import type { ExtractedCurve } from '../src/pdf/types.ts';

function honestNoise(tag: string, n: number): Float64Array {
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const h = crypto.createHash('sha256').update(`${tag}:${i}`).digest();
    const u1 = (Number(h.readBigUInt64LE(0) >> 11n) + 0.5) / 9007199254740992.0;
    const u2 = (Number(h.readBigUInt64LE(8) >> 11n) + 0.5) / 9007199254740992.0;
    out[i] = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }
  return out;
}

describe('Formula recovery, control-seed validation & Bonferroni verdict engine', () => {
  it('recovers SAGA seed=43 exp_damped_sin formula to RMS < 1e-5 and clean tau=30, tau_s=50, w=0.3', () => {
    const n = 200;
    const z = generateStream('mt19937_randn', 43, n);
    const y = new Float64Array(n);
    const mask = new Uint8Array(n).fill(1);
    for (let t = 0; t < n; t++) {
      y[t] = 0.04 + 0.52 * Math.exp(-t / 30) + 0.001 * Math.exp(-t / 50) * Math.sin(0.3 * t) + 0.003 * z[t];
    }
    const scan = scanSeedShard(y, mask, [42, 43, 44], ['mt19937_randn'], { fftArbitraryOffset: false });
    const hit = scan.topHits[0];
    const fit = fitFormulaForHit(y, mask, hit, 68.0);

    expect(fit.kind).toBe('exp_damped_sin');
    expect(fit.rmsNorm).toBeLessThan(1e-5);
    expect(fit.cleanParams.tau).toBeCloseTo(30, 1);
    expect(fit.cleanParams.tau_s).toBeCloseTo(50, 1);
    expect(fit.cleanParams.w).toBeCloseTo(0.3, 2);
    expect(fit.sigma).toBeCloseTo(0.003, 4);
    expect(fit.rExact).toBeGreaterThan(0.9999);
  });

  it('recovers PCG64(7) logistic and pyrandom(42) linear formulas to RMS < 1e-5', () => {
    const n = 100;
    const mask = new Uint8Array(n).fill(1);

    const zLog = generateStream('pcg64_normal', 7, n);
    const yLog = new Float64Array(n);
    for (let t = 0; t < n; t++) {
      yLog[t] = 0.15 + 0.7 / (1 + Math.exp(-(t - 40) / 10)) + 0.015 * zLog[t];
    }
    const hitLog = scanSeedShard(yLog, mask, [6, 7, 8], ['pcg64_normal'], { fftArbitraryOffset: false }).topHits[0];
    const fitLog = fitFormulaForHit(yLog, mask, hitLog, 70.0);
    expect(fitLog.kind).toBe('logistic');
    expect(fitLog.rmsNorm).toBeLessThan(1e-5);
    expect(fitLog.sigma).toBeCloseTo(0.015, 4);

    const zLin = generateStream('pyrandom_gauss', 42, n);
    const yLin = new Float64Array(n);
    for (let t = 0; t < n; t++) {
      yLin[t] = 0.2 + 0.005 * t + 0.018 * zLin[t];
    }
    const hitLin = scanSeedShard(yLin, mask, [41, 42, 43], ['pyrandom_gauss'], { fftArbitraryOffset: false }).topHits[0];
    const fitLin = fitFormulaForHit(yLin, mask, hitLin, 70.0);
    expect(fitLin.kind).toBe('linear');
    expect(fitLin.rmsNorm).toBeLessThan(1e-5);
    expect(fitLin.sigma).toBeCloseTo(0.018, 4);
  });

  it('assigns confirmed_synthetic with pAdj < 1e-12 and nextSeedMseRatio > 1000x on synthetic hit', () => {
    const n = 200;
    const z = generateStream('mt19937_randn', 51, n);
    const y = new Float64Array(n);
    const mask = new Uint8Array(n).fill(1);
    for (let t = 0; t < n; t++) {
      y[t] = 0.10 + 0.58 * Math.exp(-t / 38) + 0.015 * Math.exp(-t / 50) * Math.sin(0.3 * t) + 0.002 * z[t];
    }
    const scan = scanSeedShard(y, mask, Array.from({ length: 100 }, (_, i) => i), ['mt19937_randn'], {
      fftArbitraryOffset: false,
    });
    const hit = scan.topHits[0];
    const fit = fitFormulaForHit(y, mask, hit, 68.0);
    const ver = verifyHitWithControls(y, mask, hit, fit, 150000, 1000);

    expect(ver.verdict).toBe('confirmed_synthetic');
    expect(ver.pAdj).toBeLessThan(1e-12);
    expect(ver.nextSeedMseRatio).toBeGreaterThan(1000);
    expect(Number.isFinite(ver.nextSeedMseRatio)).toBe(true);
    expect(ver.maxControlR).toBeLessThan(0.35);
    expect(ver.controlCorrelations.length).toBe(1000);
  });

  it('Review Focus: 0 false positives across 20 honest non-seeded smooth curves (N=25, 50, 100, 200)', () => {
    const lengths = [25, 50, 100, 200];
    const seeds = Array.from({ length: 200 }, (_, i) => i);
    let falsePositives = 0;

    for (let rep = 0; rep < 5; rep++) {
      for (const n of lengths) {
        const z = honestNoise(`neg_${rep}_${n}`, n);
        const y = new Float64Array(n);
        const mask = new Uint8Array(n).fill(1);
        for (let t = 0; t < n; t++) {
          y[t] = 0.1 + 0.6 * Math.exp(-t / (n * 0.25)) + 0.015 * z[t];
        }
        const scan = scanSeedShard(y, mask, seeds, ['mt19937_randn', 'pcg64_normal'], {
          fftArbitraryOffset: false,
        });
        if (scan.topHits.length > 0) {
          const hit = scan.topHits[0];
          const fit = fitFormulaForHit(y, mask, hit, 65.0);
          const ver = verifyHitWithControls(y, mask, hit, fit, scan.trialsEvaluated, 400);
          if (ver.verdict !== 'no_hit') {
            falsePositives++;
          }
        }
      }
    }
    expect(falsePositives).toBe(0);
  });

  it('Review Focus: curves with N_verts < 25 never receive confirmed_synthetic or suspicious_stream', () => {
    const n = 20;
    const z = generateStream('mt19937_randn', 42, n);
    const y = new Float64Array(n);
    const mask = new Uint8Array(n).fill(1);
    for (let t = 0; t < n; t++) {
      y[t] = 0.1 + 0.5 * Math.exp(-t / 6) + 0.01 * z[t];
    }
    const scan = scanSeedShard(y, mask, [41, 42, 43], ['mt19937_randn'], { fftArbitraryOffset: false });
    expect(scan.topHits.length).toBeGreaterThan(0);
    const hit = scan.topHits[0];
    const fit = fitFormulaForHit(y, mask, hit, 60.0);
    const ver = verifyHitWithControls(y, mask, hit, fit, 1000, 300);
    expect(ver.verdict).toBe('no_hit');
  });

  it('Review fix: confirms cumsum random walk MT19937(42), emits np.cumsum in Python, and rejects honest random walk', () => {
    const n = 200;
    const z = generateStream('mt19937_randn', 42, n);
    const y = new Float64Array(n);
    const mask = new Uint8Array(n).fill(1);
    let acc = 0;
    for (let t = 0; t < n; t++) {
      acc += z[t];
      y[t] = 0.5 + 0.02 * acc;
    }

    const scan = scanSeedShard(y, mask, Array.from({ length: 60 }, (_, i) => i), ['mt19937_randn'], {
      fftArbitraryOffset: false,
    });
    expect(scan.topHits.length).toBeGreaterThan(0);
    const hit = scan.topHits[0];
    expect(hit.seed).toBe(42);
    expect(hit.filter).toBe('cumsum');

    const fit = fitFormulaForHit(y, mask, hit, 70.0);
    const ver = verifyHitWithControls(y, mask, hit, fit, scan.trialsEvaluated, 500);
    expect(ver.verdict).toBe('confirmed_synthetic');
    expect(ver.pAdj).toBeLessThan(1e-12);

    const dummyCurve: ExtractedCurve = {
      id: 'rw_1', page: 1, subplotIndex: 1, label: 'Page 1 #1',
      strokeRgb: [0, 0, 0], strokeHex: '#000000', rawPoints: [[0, 0]],
      nVerts: n, gridLength: n, gridError: 0, yNorm: y, presentMask: mask,
      axisBoxPt: { x0: 0, y0: 0, x1: 100, y1: 70, widthPt: 100, heightPt: 70 },
    };
    const py = generateMinimalPythonCode([{ curve: dummyCurve, bestHit: hit, fit, verification: ver, verdict: ver.verdict }], 'rw.pdf');
    expect(py).toContain('np.cumsum');

    // Honest SHA-256 random walk must NOT trigger a false positive
    const zHonest = honestNoise('honest_rw', n);
    const yHonest = new Float64Array(n);
    let accH = 0;
    for (let t = 0; t < n; t++) {
      accH += zHonest[t];
      yHonest[t] = 0.5 + 0.02 * accH;
    }
    const scanH = scanSeedShard(yHonest, mask, Array.from({ length: 60 }, (_, i) => i), ['mt19937_randn'], {
      fftArbitraryOffset: false,
    });
    if (scanH.topHits.length > 0) {
      const hHit = scanH.topHits[0];
      const hFit = fitFormulaForHit(yHonest, mask, hHit, 70.0);
      const hVer = verifyHitWithControls(yHonest, mask, hHit, hFit, scanH.trialsEvaluated, 300);
      expect(hVer.verdict).toBe('no_hit');
    }
  });

  it('Review fix: snapNearClean does not degrade RMS beyond guard on non-round tau=30.4', () => {
    const n = 200;
    const z = generateStream('mt19937_randn', 43, n);
    const y = new Float64Array(n);
    const mask = new Uint8Array(n).fill(1);
    for (let t = 0; t < n; t++) {
      y[t] = 0.04 + 0.52 * Math.exp(-t / 30.4) + 0.003 * z[t];
    }
    const hit = scanSeedShard(y, mask, [43], ['mt19937_randn'], { fftArbitraryOffset: false }).topHits[0];
    const fit = fitFormulaForHit(y, mask, hit, 68.0);
    expect(fit.kind).toBe('exp');
    expect(fit.rmsNorm).toBeLessThan(1e-5);
    // 30.4 is within 1.5% of 30, but snapping tau -> 30 causes RMS ~2e-3 >> 5e-5!
    expect(Math.abs(fit.cleanParams.tau - 30.4)).toBeLessThan(0.05);
  });
});
