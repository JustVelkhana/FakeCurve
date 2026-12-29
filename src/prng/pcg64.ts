/**
 * Bit-exact TypeScript port of NumPy's modern default_rng(seed) (SeedSequence + PCG64 + Ziggurat).
 * Matches np.random.default_rng(s).random(n) and np.random.default_rng(s).standard_normal(n).
 */

const MASK64 = 0xffffffffffffffffn;
const MASK128 = (1n << 128n) - 1n;
const PCG_MULT_128 = (2549297995355413924n << 64n) | 4865540595714422341n;
const POW2_53 = 9007199254740992.0; // 2^53

// NumPy SeedSequence constants (numpy/random/bit_generator.pyx)
const INIT_A = 0x43b0d7e5;
const MULT_A = 0x931e8875;
const INIT_B = 0x8b51f9dd;
const MULT_B = 0x58f38ded;
const MIX_MULT_L = 0xca01f9dd;
const MIX_MULT_R = 0x4973f715;
const XSHIFT = 16;

function mix(x: number, y: number): number {
  let result = (Math.imul(MIX_MULT_L, x) - Math.imul(MIX_MULT_R, y)) >>> 0;
  result = (result ^ (result >>> XSHIFT)) >>> 0;
  return result;
}

/**
 * Exact NumPy SeedSequence.generate_state(4, dtype=uint64) for a single non-negative integer seed.
 */
function seedSequenceGenerate4Uint64(seed: number): BigUint64Array {
  const pool = new Uint32Array(4);
  const entropy: number[] = [];
  if (seed === 0) {
    entropy.push(0);
  } else {
    let v = BigInt(seed);
    while (v > 0n) {
      entropy.push(Number(v & 0xffffffffn));
      v >>= 32n;
    }
  }

  let hashConst = INIT_A;
  const hashmix = (val: number): number => {
    let v = (val ^ hashConst) >>> 0;
    hashConst = Math.imul(hashConst, MULT_A) >>> 0;
    v = Math.imul(v, hashConst) >>> 0;
    v = (v ^ (v >>> XSHIFT)) >>> 0;
    return v;
  };

  for (let i = 0; i < 4; i++) {
    pool[i] = hashmix(i < entropy.length ? entropy[i] : 0);
  }
  for (let iSrc = 0; iSrc < 4; iSrc++) {
    for (let iDst = 0; iDst < 4; iDst++) {
      if (iSrc !== iDst) {
        pool[iDst] = mix(pool[iDst], hashmix(pool[iSrc]));
      }
    }
  }
  for (let iSrc = 4; iSrc < entropy.length; iSrc++) {
    for (let iDst = 0; iDst < 4; iDst++) {
      pool[iDst] = mix(pool[iDst], hashmix(entropy[iSrc]));
    }
  }

  // generate_state(8, uint32) -> pack pairs little-endian into 4 uint64s
  let hashConstB = INIT_B;
  const u32 = new Uint32Array(8);
  for (let i = 0; i < 8; i++) {
    let dataVal = pool[i & 3];
    dataVal = (dataVal ^ hashConstB) >>> 0;
    hashConstB = Math.imul(hashConstB, MULT_B) >>> 0;
    dataVal = Math.imul(dataVal, hashConstB) >>> 0;
    dataVal = (dataVal ^ (dataVal >>> XSHIFT)) >>> 0;
    u32[i] = dataVal;
  }

  const out = new BigUint64Array(4);
  for (let i = 0; i < 4; i++) {
    out[i] = BigInt(u32[2 * i]) | (BigInt(u32[2 * i + 1]) << 32n);
  }
  return out;
}

// Exact 256-level Marsaglia-Tsang Ziggurat constants matching NumPy ziggurat_constants.h
const POW2_52 = 4503599627370496.0; // 2^52
const ZIG_NOR_R = 3.6541528853610088;
const ZIG_NOR_INV_R = 1.0 / ZIG_NOR_R;
const ZIG_NOR_V = 0.004928673233974655;

const KI_DOUBLE = new BigUint64Array(256);
const WI_DOUBLE = new Float64Array(256);
const FI_DOUBLE = new Float64Array(256);

(function initZigguratTables() {
  const fR = Math.exp(-0.5 * ZIG_NOR_R * ZIG_NOR_R);
  const xBase = ZIG_NOR_V / fR;

  const xArr = new Float64Array(256);
  xArr[255] = ZIG_NOR_R;
  for (let i = 254; i >= 1; i--) {
    const prev = xArr[i + 1];
    xArr[i] = Math.sqrt(-2.0 * Math.log(ZIG_NOR_V / prev + Math.exp(-0.5 * prev * prev)));
  }

  WI_DOUBLE[0] = xBase / POW2_52;
  FI_DOUBLE[0] = fR;
  KI_DOUBLE[0] = BigInt(Math.floor((ZIG_NOR_R / xBase) * POW2_52));

  for (let i = 1; i < 256; i++) {
    WI_DOUBLE[i] = xArr[i] / POW2_52;
    FI_DOUBLE[i] = Math.exp(-0.5 * xArr[i] * xArr[i]);
    KI_DOUBLE[i] = i > 1 ? BigInt(Math.floor((xArr[i - 1] / xArr[i]) * POW2_52)) : 0n;
  }
})();

export class NumPyPCG64 {
  private state = 0n;
  private inc = 0n;

  constructor(seed: number) {
    const init = seedSequenceGenerate4Uint64(seed);
    const initState = (init[0] << 64n) | init[1];
    const initSeq = (init[2] << 64n) | init[3];
    this.state = 0n;
    this.inc = ((initSeq << 1n) | 1n) & MASK128;
    this.step();
    this.state = (this.state + initState) & MASK128;
    this.step();
  }

  private step(): void {
    this.state = (this.state * PCG_MULT_128 + this.inc) & MASK128;
  }

  nextUint64(): bigint {
    this.step();
    const s = this.state;
    const xorshifted = ((s >> 64n) ^ s) & MASK64;
    const rot = s >> 122n;
    const invRot = (64n - rot) & 63n;
    return ((xorshifted >> rot) | (xorshifted << invRot)) & MASK64;
  }

  nextDouble(): number {
    return Number(this.nextUint64() >> 11n) / POW2_53;
  }

  private normalTail(sign: bigint): number {
    let xx: number;
    let yy: number;
    do {
      xx = -ZIG_NOR_INV_R * Math.log(1.0 - this.nextDouble());
      yy = -Math.log(1.0 - this.nextDouble());
    } while (yy + yy < xx * xx);
    const val = ZIG_NOR_R + xx;
    return sign !== 0n ? -val : val;
  }

  nextStandardNormal(): number {
    while (true) {
      let r = this.nextUint64();
      const idx = Number(r & 0xffn);
      r >>= 8n;
      const sign = r & 0x1n;
      const rabs = (r >> 1n) & 0x000fffffffffffffn;
      const x = Number(rabs) * WI_DOUBLE[idx];
      if (rabs < KI_DOUBLE[idx]) {
        return sign !== 0n ? -x : x;
      }
      if (idx === 0) {
        // NumPy distributions.c uses bit 17 of the raw uint64 ((r >> 9) & 1 after r >>= 8) for tail sign
        return this.normalTail((r >> 9n) & 0x1n);
      }
      const fHi = idx === 1 ? 1.0 : FI_DOUBLE[idx - 1];
      const fLo = FI_DOUBLE[idx];
      if (fLo + (fHi - fLo) * this.nextDouble() < Math.exp(-0.5 * x * x)) {
        return sign !== 0n ? -x : x;
      }
    }
  }
}

export function pcg64Random(seed: number, length: number): Float64Array {
  const out = new Float64Array(length);
  if (length <= 0) return out;
  const rng = new NumPyPCG64(seed);
  for (let i = 0; i < length; i++) {
    out[i] = rng.nextDouble();
  }
  return out;
}

export function pcg64StandardNormal(seed: number, length: number): Float64Array {
  const out = new Float64Array(length);
  if (length <= 0) return out;
  const rng = new NumPyPCG64(seed);
  for (let i = 0; i < length; i++) {
    out[i] = rng.nextStandardNormal();
  }
  return out;
}
