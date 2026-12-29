import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  ALL_GENERATORS,
  buildSeedList,
  generateStream,
  type GeneratorId,
} from '../src/prng/index.ts';

interface GoldenData {
  seeds: number[];
  length: number;
  generators: Record<GeneratorId, Record<string, number[]>>;
}

const golden: GoldenData = JSON.parse(
  fs.readFileSync(path.resolve('tests/fixtures/prng_golden.json'), 'utf8')
);

describe('PRNG bit-exact parity with Python (NumPy + stdlib random)', () => {
  for (const gen of ALL_GENERATORS) {
    it(`${gen} matches Python golden vectors to < 1e-14 across all ${golden.seeds.length} seeds`, () => {
      for (const seed of golden.seeds) {
        const expected = golden.generators[gen][String(seed)];
        const actual = generateStream(gen, seed, golden.length);
        expect(actual.length).toBe(golden.length);
        let maxErr = 0;
        let worstIdx = -1;
        for (let i = 0; i < golden.length; i++) {
          const err = Math.abs(actual[i] - expected[i]);
          if (err > maxErr) {
            maxErr = err;
            worstIdx = i;
          }
        }
        expect(
          maxErr,
          `${gen}(seed=${seed}) maxErr=${maxErr} at idx=${worstIdx}: actual=${actual[worstIdx]} expected=${expected[worstIdx]}`
        ).toBeLessThan(1e-14);
      }
    });
  }

  it('handles edge lengths length=0 and length=1 cleanly', () => {
    for (const gen of ALL_GENERATORS) {
      expect(generateStream(gen, 42, 0).length).toBe(0);
      const one = generateStream(gen, 42, 1);
      expect(one.length).toBe(1);
      expect(Number.isFinite(one[0])).toBe(true);
    }
  });

  it('buildSeedList includes curated seeds and expected bounds for fast/deep', () => {
    const fast = buildSeedList('fast');
    expect(fast).toContain(0);
    expect(fast).toContain(42);
    expect(fast).toContain(553);
    expect(fast).toContain(2000);
    expect(fast).toContain(2026);
    expect(fast).toContain(3407);
    expect(fast).toContain(12345);
    expect(new Set(fast).size).toBe(fast.length);

    const deep = buildSeedList('deep');
    expect(deep).toContain(10000);
    expect(deep.length).toBeGreaterThan(10000);
    expect(new Set(deep).size).toBe(deep.length);
  });
});
