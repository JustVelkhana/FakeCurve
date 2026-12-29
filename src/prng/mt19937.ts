/**
 * Bit-exact TypeScript port of NumPy's legacy MT19937 RandomState
 * (np.random.seed(s) -> randn / rand).
 */

const N = 624;
const M = 397;
const MATRIX_A = 0x9908b0df;
const UPPER_MASK = 0x80000000;
const LOWER_MASK = 0x7fffffff;

export class NumPyMT19937 {
  private mt = new Uint32Array(N);
  private index = N + 1;
  private hasGauss = false;
  private gaussSpare = 0.0;

  constructor(seed: number) {
    this.seed(seed);
  }

  seed(seed: number): void {
    const s = seed >>> 0;
    this.mt[0] = s;
    for (let i = 1; i < N; i++) {
      const prev = this.mt[i - 1] ^ (this.mt[i - 1] >>> 30);
      this.mt[i] = (Math.imul(1812433253, prev) + i) >>> 0;
    }
    this.index = N;
    this.hasGauss = false;
    this.gaussSpare = 0.0;
  }

  nextUint32(): number {
    if (this.index >= N) {
      this.twist();
    }
    let y = this.mt[this.index++];
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    y ^= y >>> 18;
    return y >>> 0;
  }

  private twist(): void {
    let kk = 0;
    for (; kk < N - M; kk++) {
      const y = (this.mt[kk] & UPPER_MASK) | (this.mt[kk + 1] & LOWER_MASK);
      this.mt[kk] = (this.mt[kk + M] ^ (y >>> 1) ^ ((y & 1) ? MATRIX_A : 0)) >>> 0;
    }
    for (; kk < N - 1; kk++) {
      const y = (this.mt[kk] & UPPER_MASK) | (this.mt[kk + 1] & LOWER_MASK);
      this.mt[kk] = (this.mt[kk + (M - N)] ^ (y >>> 1) ^ ((y & 1) ? MATRIX_A : 0)) >>> 0;
    }
    const y = (this.mt[N - 1] & UPPER_MASK) | (this.mt[0] & LOWER_MASK);
    this.mt[N - 1] = (this.mt[M - 1] ^ (y >>> 1) ^ ((y & 1) ? MATRIX_A : 0)) >>> 0;
    this.index = 0;
  }

  /** NumPy rk_double: exact 53-bit uniform float in [0, 1). */
  nextDouble(): number {
    const a = this.nextUint32() >>> 5;
    const b = this.nextUint32() >>> 6;
    return (a * 67108864.0 + b) / 9007199254740992.0;
  }

  /** NumPy rk_gauss: polar Box-Muller with rejection and spare caching. */
  nextGauss(): number {
    if (this.hasGauss) {
      this.hasGauss = false;
      return this.gaussSpare;
    }
    let x1: number;
    let x2: number;
    let r2: number;
    do {
      x1 = 2.0 * this.nextDouble() - 1.0;
      x2 = 2.0 * this.nextDouble() - 1.0;
      r2 = x1 * x1 + x2 * x2;
    } while (r2 >= 1.0 || r2 === 0.0);

    const f = Math.sqrt((-2.0 * Math.log(r2)) / r2);
    this.gaussSpare = f * x1;
    this.hasGauss = true;
    return f * x2;
  }
}

export function mt19937Rand(seed: number, length: number): Float64Array {
  const out = new Float64Array(length);
  if (length <= 0) return out;
  const rng = new NumPyMT19937(seed);
  for (let i = 0; i < length; i++) {
    out[i] = rng.nextDouble();
  }
  return out;
}

export function mt19937Randn(seed: number, length: number): Float64Array {
  const out = new Float64Array(length);
  if (length <= 0) return out;
  const rng = new NumPyMT19937(seed);
  for (let i = 0; i < length; i++) {
    out[i] = rng.nextGauss();
  }
  return out;
}
