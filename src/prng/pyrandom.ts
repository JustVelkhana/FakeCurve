/**
 * Bit-exact TypeScript port of Python's stdlib random.Random(seed)
 * (init_by_array MT19937 + genrand_res53 + Random.gauss(0, 1)).
 */

const N = 624;
const M = 397;
const MATRIX_A = 0x9908b0df;
const UPPER_MASK = 0x80000000;
const LOWER_MASK = 0x7fffffff;
const TWO_PI = 2.0 * Math.PI;

export class PythonRandom {
  private mt = new Uint32Array(N);
  private index = N + 1;
  private gaussNext: number | null = null;

  constructor(seed: number) {
    this.seed(seed);
  }

  private initGenrand(s: number): void {
    this.mt[0] = s >>> 0;
    for (let i = 1; i < N; i++) {
      const prev = this.mt[i - 1] ^ (this.mt[i - 1] >>> 30);
      this.mt[i] = (Math.imul(1812433253, prev) + i) >>> 0;
    }
    this.index = N;
  }

  seed(seed: number): void {
    // Convert non-negative integer seed to little-endian 32-bit key words (Python random_seed_int)
    const key: number[] = [];
    let v = BigInt(Math.abs(Math.trunc(seed)));
    if (v === 0n) {
      key.push(0);
    } else {
      while (v > 0n) {
        key.push(Number(v & 0xffffffffn));
        v >>= 32n;
      }
    }

    this.initGenrand(19650218);
    let i = 1;
    let j = 0;
    let k = N > key.length ? N : key.length;
    for (; k > 0; k--) {
      const prev = this.mt[i - 1] ^ (this.mt[i - 1] >>> 30);
      this.mt[i] = ((this.mt[i] ^ Math.imul(prev, 1664525)) + key[j] + j) >>> 0;
      i++;
      j++;
      if (i >= N) {
        this.mt[0] = this.mt[N - 1];
        i = 1;
      }
      if (j >= key.length) j = 0;
    }
    for (k = N - 1; k > 0; k--) {
      const prev = this.mt[i - 1] ^ (this.mt[i - 1] >>> 30);
      this.mt[i] = ((this.mt[i] ^ Math.imul(prev, 1566083941)) - i) >>> 0;
      i++;
      if (i >= N) {
        this.mt[0] = this.mt[N - 1];
        i = 1;
      }
    }
    this.mt[0] = 0x80000000;
    this.gaussNext = null;
  }

  nextUint32(): number {
    if (this.index >= N) {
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
    let y = this.mt[this.index++];
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    y ^= y >>> 18;
    return y >>> 0;
  }

  random(): number {
    const a = this.nextUint32() >>> 5;
    const b = this.nextUint32() >>> 6;
    return (a * 67108864.0 + b) / 9007199254740992.0;
  }

  gauss(): number {
    const z = this.gaussNext;
    this.gaussNext = null;
    if (z !== null) return z;
    const x2pi = this.random() * TWO_PI;
    const g2rad = Math.sqrt(-2.0 * Math.log(1.0 - this.random()));
    this.gaussNext = Math.sin(x2pi) * g2rad;
    return Math.cos(x2pi) * g2rad;
  }
}

export function pyRandomUniform(seed: number, length: number): Float64Array {
  const out = new Float64Array(length);
  if (length <= 0) return out;
  const rng = new PythonRandom(seed);
  for (let i = 0; i < length; i++) {
    out[i] = rng.random();
  }
  return out;
}

export function pyRandomGauss(seed: number, length: number): Float64Array {
  const out = new Float64Array(length);
  if (length <= 0) return out;
  const rng = new PythonRandom(seed);
  for (let i = 0; i < length; i++) {
    out[i] = rng.gauss();
  }
  return out;
}
