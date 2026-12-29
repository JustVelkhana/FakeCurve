import { describe, it, expect } from 'vitest';
import { generateStream } from '../src/prng/index.ts';
import { computeDetrendResiduals } from '../src/forensics/detrend.ts';
import { scanSeedShard } from '../src/forensics/seedScanner.ts';

describe('Detrending & PRNG seed scanner (block + FFT + smoothed noise)', () => {
  it('detects MT19937 seed=43 offset=0 on exp+damped-sin synthetic curve with |r| > 0.95', () => {
    const n = 200;
    const z = generateStream('mt19937_randn', 43, n);
    const y = new Float64Array(n);
    const mask = new Uint8Array(n).fill(1);
    for (let t = 0; t < n; t++) {
      y[t] = 0.04 + 0.52 * Math.exp(-t / 30) + 0.001 * Math.exp(-t / 50) * Math.sin(0.3 * t) + 0.003 * z[t];
    }
    const bundle = computeDetrendResiduals(y, mask);
    expect(bundle.isDegenerate).toBe(false);
    expect(Math.abs(bundle.ac1)).toBeLessThan(0.35);

    const res = scanSeedShard(y, mask, Array.from({ length: 100 }, (_, i) => i), ['mt19937_randn'], {
      fftArbitraryOffset: false,
    });
    expect(res.topHits.length).toBeGreaterThan(0);
    expect(res.topHits[0].seed).toBe(43);
    expect(res.topHits[0].offset).toBe(0);
    expect(Math.abs(res.topHits[0].r)).toBeGreaterThan(0.95);
    expect(res.trialsEvaluated).toBeGreaterThan(0);
  });

  it('detects consecutive block offset=100 on MT19937(42) in fast block mode', () => {
    const n = 100;
    const zFull = generateStream('mt19937_randn', 42, 200);
    const y = new Float64Array(n);
    const mask = new Uint8Array(n).fill(1);
    for (let t = 0; t < n; t++) {
      y[t] = 0.8 - 0.6 * (1 - Math.exp(-t / 25)) + 0.012 * zFull[100 + t];
    }
    const res = scanSeedShard(y, mask, Array.from({ length: 60 }, (_, i) => i), ['mt19937_randn'], {
      fftArbitraryOffset: false,
    });
    expect(res.topHits[0].seed).toBe(42);
    expect(res.topHits[0].offset).toBe(100);
    expect(Math.abs(res.topHits[0].r)).toBeGreaterThan(0.95);
  });

  it('detects arbitrary mid-stream offset=137 via Radix-2 FFT mode', () => {
    const n = 120;
    const zFull = generateStream('mt19937_randn', 19, 400);
    const y = new Float64Array(n);
    const mask = new Uint8Array(n).fill(1);
    for (let t = 0; t < n; t++) {
      y[t] = 0.1 + 0.5 * Math.exp(-t / 35) + 0.01 * zFull[137 + t];
    }
    const res = scanSeedShard(y, mask, Array.from({ length: 30 }, (_, i) => i), ['mt19937_randn'], {
      fftArbitraryOffset: true,
    });
    expect(res.topHits[0].seed).toBe(19);
    expect(res.topHits[0].offset).toBe(137);
    expect(Math.abs(res.topHits[0].r)).toBeGreaterThan(0.92);
  });

  it('detects PCG64(7) logistic curve and MA(5) smoothed noise curve', () => {
    const n = 100;
    const zPcg = generateStream('pcg64_normal', 7, n);
    const yLog = new Float64Array(n);
    const mask = new Uint8Array(n).fill(1);
    for (let t = 0; t < n; t++) {
      yLog[t] = 0.15 + 0.7 / (1 + Math.exp(-(t - 40) / 10)) + 0.015 * zPcg[t];
    }
    const r1 = scanSeedShard(yLog, mask, Array.from({ length: 20 }, (_, i) => i), ['pcg64_normal'], {
      fftArbitraryOffset: false,
    });
    expect(r1.topHits[0].seed).toBe(7);
    expect(r1.topHits[0].generator).toBe('pcg64_normal');
    expect(Math.abs(r1.topHits[0].r)).toBeGreaterThan(0.90);

    // MA(5) smoothed noise on MT19937(12)
    const n2 = 150;
    const zRaw = generateStream('mt19937_randn', 12, n2);
    const yMa = new Float64Array(n2);
    const mask2 = new Uint8Array(n2).fill(1);
    for (let t = 0; t < n2; t++) {
      let sum = 0;
      let cnt = 0;
      for (let d = -2; d <= 2; d++) {
        if (t + d >= 0 && t + d < n2) {
          sum += zRaw[t + d];
          cnt++;
        }
      }
      yMa[t] = 0.1 + 0.6 * Math.exp(-t / 40) + 0.025 * (sum / cnt);
    }
    const r2 = scanSeedShard(yMa, mask2, Array.from({ length: 25 }, (_, i) => i), ['mt19937_randn'], {
      fftArbitraryOffset: false,
    });
    expect(r2.topHits[0].seed).toBe(12);
    expect(r2.topHits[0].filter).toBe('ma5');
    expect(Math.abs(r2.topHits[0].r)).toBeGreaterThan(0.90);
  });

  it('Review Focus: returns empty hits and no NaN on constant/flat and noiseless exponential curves', () => {
    const n = 100;
    const mask = new Uint8Array(n).fill(1);
    const flat = new Float64Array(n).fill(0.5);
    const noiseless = new Float64Array(n);
    for (let t = 0; t < n; t++) noiseless[t] = 0.1 + 0.5 * Math.exp(-t / 30);

    const rFlat = scanSeedShard(flat, mask, [0, 1, 42], ['mt19937_randn'], { fftArbitraryOffset: false });
    expect(rFlat.topHits).toEqual([]);

    const rPure = scanSeedShard(noiseless, mask, [0, 1, 42], ['mt19937_randn'], { fftArbitraryOffset: false });
    expect(rPure.topHits).toEqual([]);
  });

  it('Review fix: FFT arbitrary-offset mode handles N=2100 (>2048) without RangeError or NaN', () => {
    const n = 2100;
    const z = generateStream('mt19937_randn', 9, n + 100);
    const y = new Float64Array(n);
    const mask = new Uint8Array(n).fill(1);
    for (let t = 0; t < n; t++) {
      y[t] = 0.2 + 0.5 * Math.exp(-t / 400) + 0.01 * z[t];
    }
    const res = scanSeedShard(y, mask, [8, 9, 10], ['mt19937_randn'], { fftArbitraryOffset: true });
    expect(res.topHits.length).toBeGreaterThan(0);
    expect(res.topHits[0].seed).toBe(9);
    expect(Number.isFinite(res.topHits[0].r)).toBe(true);
    expect(Math.abs(res.topHits[0].r)).toBeGreaterThan(0.95);
  });

  it('Review fix: NaN values in curve input are treated as degenerate without propagating NaN', () => {
    const y = new Float64Array(60).fill(0.5);
    y[10] = Number.NaN;
    const mask = new Uint8Array(60).fill(1);
    const det = computeDetrendResiduals(y, mask);
    expect(det.isDegenerate).toBe(true);
  });

  it('Real-world regression (ENGRAM pattern): smoothed candidates never evict a true raw PRNG hit on a piecewise-kinked curve', () => {
    const n = 100;
    const zTrue = generateStream('pcg64_normal', 1001, n);
    const zExtra = generateStream('mt19937_randn', 99999, n); // unsearched orthogonal jitter
    const y = new Float64Array(n);
    const mask = new Uint8Array(n).fill(1);
    for (let t = 0; t < n; t++) {
      // Sharp piecewise trend (drops steeply on 0..20, then drifts upward on 20..100 -> high expResidual ac1 > 0.85)
      const trend = t < 20 ? 0.55 - 0.012 * t : 0.31 + 0.002 * (t - 20);
      y[t] = trend + 0.008 * zTrue[t] + 0.004 * zExtra[t];
    }
    const seeds = Array.from({ length: 200 }, (_, i) => 900 + i);
    const res = scanSeedShard(y, mask, seeds, ['pcg64_normal', 'mt19937_randn'], {
      fftArbitraryOffset: false,
    });
    const rawHits = res.topHits.filter((h) => h.filter === 'raw');
    expect(rawHits.length).toBeGreaterThan(0);
    expect(rawHits[0].generator).toBe('pcg64_normal');
    expect(rawHits[0].seed).toBe(1001);
    expect(rawHits[0].offset).toBe(0);
  });
});
