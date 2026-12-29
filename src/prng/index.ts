import { mt19937Rand, mt19937Randn } from './mt19937.ts';
import { pcg64Random, pcg64StandardNormal } from './pcg64.ts';
import { pyRandomGauss, pyRandomUniform } from './pyrandom.ts';

export type GeneratorId =
  | 'mt19937_randn'
  | 'mt19937_rand'
  | 'pcg64_normal'
  | 'pcg64_random'
  | 'pyrandom_gauss'
  | 'pyrandom_random';

export const ALL_GENERATORS: GeneratorId[] = [
  'mt19937_randn',
  'mt19937_rand',
  'pcg64_normal',
  'pcg64_random',
  'pyrandom_gauss',
  'pyrandom_random',
];

export const GENERATOR_LABELS: Record<GeneratorId, { name: string; pythonCall: string }> = {
  mt19937_randn: { name: 'NumPy MT19937 (randn)', pythonCall: 'np.random.seed({seed}); np.random.randn({n})' },
  mt19937_rand: { name: 'NumPy MT19937 (rand)', pythonCall: 'np.random.seed({seed}); np.random.rand({n})' },
  pcg64_normal: { name: 'NumPy PCG64 (normal)', pythonCall: 'np.random.default_rng({seed}).standard_normal({n})' },
  pcg64_random: { name: 'NumPy PCG64 (random)', pythonCall: 'np.random.default_rng({seed}).random({n})' },
  pyrandom_gauss: { name: 'Python random (gauss)', pythonCall: 'random.Random({seed}).gauss(0, 1)' },
  pyrandom_random: { name: 'Python random (random)', pythonCall: 'random.Random({seed}).random()' },
};

export function generateStream(gen: GeneratorId, seed: number, length: number): Float64Array {
  switch (gen) {
    case 'mt19937_randn':
      return mt19937Randn(seed, length);
    case 'mt19937_rand':
      return mt19937Rand(seed, length);
    case 'pcg64_normal':
      return pcg64StandardNormal(seed, length);
    case 'pcg64_random':
      return pcg64Random(seed, length);
    case 'pyrandom_gauss':
      return pyRandomGauss(seed, length);
    case 'pyrandom_random':
      return pyRandomUniform(seed, length);
  }
}

const CURATED_SEEDS: number[] = [
  ...Array.from({ length: 46 }, (_, i) => 1990 + i), // 1990..2035
  520, 666, 777, 888, 999, 1234, 1337, 3407, 4242, 9999, 12345, 123456, 424242,
];

export function buildSeedList(mode: 'fast' | 'deep'): number[] {
  const maxSeq = mode === 'fast' ? 2000 : 10000;
  const set = new Set<number>();
  for (let s = 0; s <= maxSeq; s++) {
    set.add(s);
  }
  for (const s of CURATED_SEEDS) {
    set.add(s);
  }
  return Array.from(set).sort((a, b) => a - b);
}
