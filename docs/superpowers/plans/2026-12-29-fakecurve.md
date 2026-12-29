# FakeCurve Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build **FakeCurve**, an ultra-minimalist zero-backend static web application hosted on GitHub Pages (`JustVelkhana/FakeCurve`) that extracts vector curves from uploaded academic PDFs in the browser, detects PRNG-generated curves and cross-figure curve reuse with Bonferroni-corrected control-seed verification, and emits a diagnostic report plus minimal reproducible Python plotting code.

**Architecture:** Client-side Vite + React 19 + TypeScript + Tailwind CSS v4 app using `pdfjs-dist` `getOperatorList()` (with an explicit CTM + nested Form XObject graphics stack) to extract curves, a multi-threaded Web Worker pool running bit-exact TypeScript ports of NumPy `MT19937`, NumPy `PCG64`, and Python `random.Random` for block/FFT correlation scanning, Levenberg-Marquardt formula recovery on denoised trends, and lightweight custom SVG forensic charts. All analysis runs 100% locally in the visitor's browser with zero server calls.

**Tech Stack:** Vite, TypeScript, React 19, Tailwind CSS v4, `pdfjs-dist`, `vitest`, GitHub Actions (`actions/deploy-pages@v4`).

**Spec:** `docs/superpowers/specs/2026-12-29-fakecurve-design.md`

## Global Constraints

- Repository name: `JustVelkhana/FakeCurve` (Public), local path `f:\Workspace\papers\FakeCurve`, GitHub Pages URL `https://justvelkhana.github.io/FakeCurve/`.
- Pure static browser runtime only: zero backend servers, zero external API calls, zero WASM/Rust build toolchain; `base: './'` (or `/FakeCurve/`) configured cleanly for GitHub Pages subpath deployment.
- All PRNG engines (`MT19937 randn/rand`, `PCG64 standard_normal/random`, `pyrandom gauss/random`) must match real Python (`numpy` + `random`) golden vectors to `< 1e-14`.
- Verdict tiers strictly enforce Bonferroni multiple-testing correction ($p_{\text{adj}} = \min(1, M \cdot p_{\text{raw}})$): `confirmed_synthetic` requires `N_verts >= 25`, `p_adj < 1e-12`, (`r_exact >= 0.95` or `r_detrend >= 0.85`), `seed + 1` MSE ratio `>= 25×`, and `r_detrend > max_ctrl_r + 0.25`; `suspicious_stream` requires `N_verts >= 25`, `p_adj < 1e-4`, and `r_detrend > max_ctrl_r + 0.15`; `suspicious_reuse` requires distinct subplots/pages, `N >= 25`, `diff2_r >= 0.95`, and shifted/affine RMS `< 0.005`.
- Ultra-minimalist single-column web UI (`中文` default + `EN` toggle) with prominent **Disclaimer / 免责声明** in the web app, `README.md` (English), and `README.zh-CN.md` (简体中文).
- Never commit third-party copyrighted PDFs (such as `SAGA_ Charles_Ling.pdf`) to the repository; CI uses only self-generated synthetic PDF fixtures.

## Review Focus

- **Constant, near-flat, or noiseless curves** (variance of residual $\approx 0$): scanner and fitter must skip/return `no_hit` cleanly without `NaN` or `Infinity` propagation — pinned in Task 3 & Task 4 tests.
- **Short curves (`N < 25`) or sparse collinear paths**: high accidental correlation risk under multiple testing — must never produce `confirmed_synthetic` or `suspicious_stream` verdicts — pinned in Task 4 tests.
- **Malformed, encrypted, empty-drawing, or raster-only PDFs**: must never crash with unhandled exceptions; raster-only pages must emit explicit raster-page warnings and invalid PDFs must surface clean UI error messages — pinned in Task 2 & Task 7 tests.
- **Mid-scan cancellation or rapid second PDF drop**: active Web Workers must terminate cleanly and stale worker messages must be ignored with zero UI corruption — pinned in Task 6 tests.
- **Special characters / Unicode in PDF filenames or subplot labels** (spaces, quotes, Chinese characters like `SAGA_ Charles_Ling.pdf` or `论文(终稿).pdf`): generated Python scripts and Markdown reports must escape all strings safely so the `.py` output remains valid runnable Python — pinned in Task 5 tests.

---

### Task 1: Project Scaffold & Bit-Exact PRNG Engines (`MT19937`, `PCG64`, `pyrandom`)

**Files:**
- Create: `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `index.html`, `.gitignore`
- Create: `scripts/gen_prng_golden.py`
- Create: `tests/fixtures/prng_golden.json`
- Create: `src/prng/mt19937.ts`, `src/prng/pcg64.ts`, `src/prng/pyrandom.ts`, `src/prng/index.ts`
- Test: `tests/prng.test.ts`

**Interfaces:**
- Consumes: none
- Produces:
  - `export type GeneratorId = 'mt19937_randn' | 'mt19937_rand' | 'pcg64_normal' | 'pcg64_random' | 'pyrandom_gauss' | 'pyrandom_random'`
  - `export function generateStream(gen: GeneratorId, seed: number, length: number): Float64Array`
  - `export function buildSeedList(mode: 'fast' | 'deep'): number[]` (Fast: `0..2000` + curated `[1990..2035, 3407, 4242, 12345, 123456, 1337, 9999, 666, 777, 888, 999, 520]`; Deep: `0..10000` + curated, deduplicated and sorted)
  - `export const ALL_GENERATORS: GeneratorId[]`

- [ ] **Step 1: Initialize project scaffold and install dependencies**
  Create `package.json` (Vite, React 19, TypeScript, Tailwind CSS v4 + `@tailwindcss/vite`, `pdfjs-dist`, `vitest`, `jsdom`, `@testing-library/react`), `tsconfig.json`, `vite.config.ts` (`base: './'`), `vitest.config.ts`, `index.html`, and `.gitignore` (ignoring `node_modules/`, `dist/`, `*.local.pdf`). Run `npm install`.

- [ ] **Step 2: Generate Python golden PRNG reference vectors**
  Create `scripts/gen_prng_golden.py` that uses real Python `numpy` (`RandomState` & `default_rng`) and stdlib `random.Random` to dump first `250` doubles for seeds `[0, 1, 7, 42, 43, 47, 51, 102, 553, 2026, 2027]` across all 6 `GeneratorId`s into `tests/fixtures/prng_golden.json`. Run via `uv run --with numpy python scripts/gen_prng_golden.py`.

- [ ] **Step 3: Write failing PRNG parity and seed-list tests**
  In `tests/prng.test.ts`:
  - `test('all 6 generators match Python golden vectors to < 1e-14 across 11 seeds')`: assert `max |ts[i] - py[i]| < 1e-14` for all `250` draws × `11` seeds × `6` generators.
  - `test('handles edge lengths length=0 and length=1 without throwing')`.
  - `test('buildSeedList includes curated seeds and expected ranges for fast/deep')`: assert `fast` contains `0, 42, 553, 2000, 2026, 3407, 12345` and `deep` contains `10000`.

- [ ] **Step 4: Run test to verify it fails**
  Run: `npx vitest run tests/prng.test.ts`
  Expected: FAIL (modules not yet implemented).

- [ ] **Step 5: Implement bit-exact PRNG modules**
  - `src/prng/mt19937.ts`: 32-bit MT19937 (`init_genrand`), NumPy `rk_double` (`((a >>> 5) * 67108864.0 + (b >>> 6)) / 9007199254740992.0`), and NumPy polar Box-Muller `rk_gauss` with cached spare normal.
  - `src/prng/pcg64.ts`: Exact NumPy `SeedSequence` (hashmix / `INIT_A=0x43b0d7e5`, `MULT_A=0x931e8875`, `INIT_B=0x8b51f9dd`, `MULT_B=0x58f38ded`, `MIX_MULT_L=0xca01f9dd`, `MIX_MULT_R=0x4973f715`, `XSHIFT=16`) seeding 128-bit `PCG64` (via `BigInt` state/inc with `PCG_DEFAULT_MULTIPLIER_128` + XSL-RR-128/64 output), `next_double` (`(next64 >> 11n) / 2**53`), and exact NumPy `random_standard_normal` Ziggurat (`ki`, `wi`, `fi` tables generated cleanly or extracted verbatim from NumPy's `ziggurat_constants.h` + tail fallback `random_standard_normal_zig_tail`).
  - `src/prng/pyrandom.ts`: Python `init_by_array` seeding (`19650218` + little-endian 32-bit key chunks — note `seed=0` passes key `[0]`), `genrand_res53`, and Python `Random.gauss(0, 1)` trigonometric Box-Muller (`sqrt(-2*log(1 - random())) * cos/sin(2*pi*random())` with cached `gauss_next`).
  - `src/prng/index.ts`: Exports `GeneratorId`, `ALL_GENERATORS`, `generateStream`, `buildSeedList`.

- [ ] **Step 6: Run PRNG tests and verify `< 1e-14` parity**
  Run: `npx vitest run tests/prng.test.ts`
  Expected: PASS (100% of 16,500 draws match Python to `< 1e-14`).

- [ ] **Step 7: Commit**
  Initialize git repo (`git init -b main`), commit Task 1 files (`feat: scaffold project and add bit-exact NumPy/Python PRNG engines`).

---

### Task 2: PDF.js Vector Curve Extractor, Axis Calibration & Grid Resampler

**Files:**
- Create: `src/pdf/types.ts`, `src/pdf/extractor.ts`, `src/pdf/axisDetector.ts`, `src/pdf/gridResampler.ts`
- Create: `scripts/gen_test_pdf.py`
- Create: `tests/fixtures/synthetic_paper.pdf`
- Test: `tests/pdf.test.ts`

**Interfaces:**
- Consumes: `pdfjs-dist` (`getDocument`, `OPS`)
- Produces:
  - `export interface ExtractedCurve { id: string; page: number; subplotIndex: number; label: string; strokeRgb: [number, number, number]; strokeHex: string; rawPoints: Array<[number, number]>; nVerts: number; gridLength: number; gridError: number; yNorm: Float64Array; presentMask: Uint8Array; axisBoxPt: { x0: number; y0: number; x1: number; y1: number; heightPt: number }; calibratedAxes?: { xMin: number; xMax: number; yMin: number; yMax: number } }`
  - `export interface PdfExtractionResult { numPages: number; scannedPages: number[]; curves: ExtractedCurve[]; rasterOnlyPages: number[]; rasterImagePages: Array<{ page: number; imageCount: number }>; warnings: string[] }`
  - `export async function extractPdfCurves(data: Uint8Array, options?: { pages?: number[]; onPageProgress?: (done: number, total: number) => void }): Promise<PdfExtractionResult>`
  - `export function resampleToUniformGrid(points: Array<[number, number]>, yTopPt: number, yBotPt: number): { gridLength: number; gridError: number; yNorm: Float64Array; presentMask: Uint8Array }`

- [ ] **Step 1: Generate deterministic self-contained multi-page synthetic test PDF**
  Create `scripts/gen_test_pdf.py` (using `pymupdf`) generating `tests/fixtures/synthetic_paper.pdf` (4 pages):
  - Page 1: 6 vector subplots inside **nested Form XObjects with CTM scale/translate** mirroring SAGA Fig 9: seeds `43, 47, 47 (shifted -0.00634), 51, 102, 553` with `c + a*exp(-t/tau) + d*exp(-t/50)*sin(0.3*t) + sigma*randn(200)`, collinearly simplified (~190 vertices), orange stroke `#F16C23`, black spine boxes, no text ticks (outlined-style test).
  - Page 2: 6 vector subplots mirroring SAGA Fig 10 (exact 1-to-1 shuffled reuse of Page 1 curves + real text axis ticks `0, 40, ..., 200` and `0.0, 0.2, ..., 1.0`).
  - Page 3: 3 additional synthetic curves (`PCG64(7)` logistic, `MT19937(42)` consecutive block `offset=100`, `pyrandom(42)` linear) + 3 honest non-seeded smooth control curves (`N = 30, 100, 200`, generated via `os.urandom` / SHA-256 hash stream).
  - Page 4: Embedded raster PNG plot (`400x300`) with zero vector curves (tests raster-page warning).
  Run `uv run --with pymupdf --with numpy --with pillow python scripts/gen_test_pdf.py`.

- [ ] **Step 2: Write failing PDF extraction & resampling tests**
  In `tests/pdf.test.ts`:
  - `test('extractPdfCurves extracts all 12 nested Form XObject curves from synthetic_paper.pdf pp. 1-2 with gridLength=200 and gridError < 0.01')`
  - `test('calibrates linear numeric ticks on page 2 while gracefully falling back on page 1')`
  - `test('flags page 4 as raster-only without throwing')`
  - `test('Review Focus: handles invalid/corrupt PDF bytes with typed error and empty-drawing pages cleanly')`
  - `test('local real-PDF check: extracts 12 solid SAGA SAD curves from SAGA_ Charles_Ling.pdf pp. 21-22')` (runs automatically when `f:\Workspace\papers\SAGA_ Charles_Ling.pdf` exists; skipped cleanly in CI via `fs.existsSync`).

- [ ] **Step 3: Run test to verify it fails**
  Run: `npx vitest run tests/pdf.test.ts`
  Expected: FAIL.

- [ ] **Step 4: Implement `src/pdf/types.ts`, `src/pdf/gridResampler.ts`, `src/pdf/axisDetector.ts`, `src/pdf/extractor.ts`**
  - Verify exact `OPS.constructPath` argument layout of the installed `pdfjs-dist` version (`[ops, coords]` vs typed array in v4/v5) before coding `extractor.ts`.
  - Maintain full affine 2D CTM stack (`save`/`restore`, `transform`, `paintFormXObjectBegin`/`paintFormXObjectEnd`), stroke RGB/Gray/CMYK color conversion, path splitting on `moveTo`, and `paintImageXObject` counting (ignoring tiny `< 32px` icons).
  - In `axisDetector.ts`: associate each curve with its enclosing black vertical/horizontal spine box (fallback to curve bbox if borderless), convert PDF bottom-up y-coords to `[0, 1]` upward data values, and run opportunistic linear tick regression on nearby `page.getTextContent()` numeric tokens ($R^2 > 0.999$).
  - In `gridResampler.ts`: search candidate uniform grid sizes (`nVerts..nVerts+30` + canonical grid lengths) minimizing `max |frac*(N-1) - round(frac*(N-1))|`; interpolate collinear gaps linearly while preserving `presentMask`.

- [ ] **Step 5: Run PDF tests and verify pass (including real SAGA PDF locally!)**
  Run: `npx vitest run tests/pdf.test.ts`
  Expected: PASS (all synthetic + local real SAGA extraction assertions pass).

- [ ] **Step 6: Commit**
  Commit Task 2 files (`feat: implement PDF.js vector curve extractor, axis detector, and grid resampler`).

---

### Task 3: Detrending & Fast/Deep Seed Scanner (`detrend.ts`, `seedScanner.ts`)

**Files:**
- Create: `src/forensics/detrend.ts`, `src/forensics/seedScanner.ts`
- Test: `tests/scanner.test.ts`

**Interfaces:**
- Consumes: `generateStream`, `GeneratorId` from `src/prng/index.ts`
- Produces:
  - `export interface DetrendBundle { sgResidual: Float64Array; expResidual: Float64Array; diff1Residual: Float64Array; ac1: number; isDegenerate: boolean }`
  - `export function computeDetrendResiduals(y: Float64Array, mask: Uint8Array): DetrendBundle`
  - `export type NoiseFilterId = 'raw' | 'ma3' | 'ma5' | 'ma7' | 'ma9' | 'ema08' | 'ema09' | 'cumsum'`
  - `export interface SeedCandidateHit { generator: GeneratorId; seed: number; offset: number; filter: NoiseFilterId; residualKind: 'sg' | 'exp' | 'diff1'; r: number; sign: 1 | -1 }`
  - `export interface ScanShardResult { topHits: SeedCandidateHit[]; trialsEvaluated: number }`
  - `export function scanSeedShard(y: Float64Array, mask: Uint8Array, seeds: number[], generators: GeneratorId[], options: { fftArbitraryOffset: boolean; maxBlocks?: number }): ScanShardResult`

- [ ] **Step 1: Write failing detrending & scanner tests**
  In `tests/scanner.test.ts`:
  - `test('detects MT19937 seed=43 offset=0 on exp+damped-sin synthetic curve with |r| > 0.95')`
  - `test('detects consecutive block offset=100 on MT19937(42) in fast block mode')`
  - `test('detects arbitrary mid-stream offset=137 via Radix-2 FFT mode')`
  - `test('detects PCG64(7) logistic curve and MA(5) smoothed noise curve')`
  - `test('Review Focus: returns empty hits and no NaN on constant/flat and noiseless exponential curves')`

- [ ] **Step 2: Run test to verify it fails**
  Run: `npx vitest run tests/scanner.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement `src/forensics/detrend.ts` and `src/forensics/seedScanner.ts`**
  - `detrend.ts`: Exact least-squares Savitzky-Golay polynomial smoother (order 3, adaptive odd window `min(21, max(7, odd(N/5)))`), fast 1D-grid + Gauss-Newton single-exponential fit (`c + a*exp(-b*t)`), first difference, lag-1 autocorrelation `ac1`, and degeneracy check (`std < 1e-10`).
  - `seedScanner.ts`:
    - Fast block mode: computes exact Pearson `r` on `presentMask` vertices for offsets `0, N, 2N, ..., (maxBlocks-1)*N` (default `maxBlocks = 6`).
    - Arbitrary-offset mode: in-place iterative Radix-2 FFT cross-correlation + `cumsum` sliding window mean/variance over `L = max(800, min(2048, 6*N))`.
    - When `ac1 > 0.35`, additionally scans `MA(3/5/7/9)`, `EMA(0.8/0.9)`, and `cumsum` at block offsets `0, N, 2N`.
    - Tracks exact `trialsEvaluated` ($M$) for downstream Bonferroni correction and returns top 10 deduplicated hits sorted by `|r|`.

- [ ] **Step 4: Run scanner tests and verify pass**
  Run: `npx vitest run tests/scanner.test.ts`
  Expected: PASS.

- [ ] **Step 5: Commit**
  Commit Task 3 files (`feat: add detrending and block/FFT PRNG seed scanner`).

---

### Task 4: Formula Recovery, Control-Seed Verification & Verdict Engine

**Files:**
- Create: `src/forensics/formulaFitter.ts`, `src/forensics/controlCheck.ts`
- Test: `tests/verification.test.ts`

**Interfaces:**
- Consumes: `SeedCandidateHit` from `src/forensics/seedScanner.ts`, `generateStream` from `src/prng/index.ts`
- Produces:
  - `export type TrendModelKind = 'linear' | 'exp' | 'exp_damped_sin' | 'logistic' | 'stream_only'`
  - `export interface FittedFormula { kind: TrendModelKind; params: Record<string, number>; cleanParams: Record<string, number>; sigma: number; rmsNorm: number; maxNorm: number; rmsPt: number; maxPt: number; predicted: Float64Array; trendOnly: Float64Array; rExact: number; rDetrend: number }`
  - `export type VerdictLevel = 'confirmed_synthetic' | 'suspicious_stream' | 'no_hit'`
  - `export interface ControlVerification { verdict: VerdictLevel; pRaw: number; pAdj: number; trialsEvaluated: number; controlSeedCount: number; controlCorrelations: number[]; maxControlR: number; bestControlSeed: number; nextSeedRmsNorm: number; nextSeedMseRatio: number }`
  - `export function fitFormulaForHit(y: Float64Array, mask: Uint8Array, hit: SeedCandidateHit, heightPt: number): FittedFormula`
  - `export function verifyHitWithControls(y: Float64Array, mask: Uint8Array, hit: SeedCandidateHit, fit: FittedFormula, trialsEvaluated: number, controlCount: number): ControlVerification`

- [ ] **Step 1: Write failing formula recovery & statistical verdict tests**
  In `tests/verification.test.ts`:
  - `test('recovers SAGA seed=43 exp_damped_sin formula to RMS < 1e-5 and clean tau=30, tau_s=50, w=0.3')`
  - `test('recovers PCG64(7) logistic and pyrandom(42) linear formulas to RMS < 1e-5')`
  - `test('assigns confirmed_synthetic with pAdj < 1e-12 and nextSeedMseRatio > 1000x on synthetic hit')`
  - `test('Review Focus: 0 false positives across 20 honest non-seeded smooth curves (N=25, 50, 100, 200)')`
  - `test('Review Focus: curves with N_verts < 25 never receive confirmed_synthetic or suspicious_stream')`

- [ ] **Step 2: Run test to verify it fails**
  Run: `npx vitest run tests/verification.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement `src/forensics/formulaFitter.ts` and `src/forensics/controlCheck.ts`**
  - `formulaFitter.ts`: Estimate initial `sigma` by regressing `diff2(y)` on `diff2(z)`, form denoised `y_clean = y - sigma * z`, fit `linear`, `exp`, `exp_damped_sin`, `logistic` via damped Levenberg-Marquardt (plus `stream_only` SG fallback), select lowest BIC model, jointly refine `[trend, sigma]` on `presentMask`, snap near-clean constants (`tau`, `tau_s`, `w`, `phi=0`) when RMS increase `< 20%` and `< 5e-5`.
  - `controlCheck.ts`: Evaluate `controlCount` seeds (`0..controlCount-1`, skipping `hit.seed`) at the exact matched `(hit.generator, hit.offset, hit.filter)` against the **pure-trend residual** (refitting ONLY the trend basis without `z`, zero leakage!). Compute exact regularized incomplete beta Student-$t$ two-sided `pRaw` (log-space safe for $p < 10^{-300}$), `pAdj = min(1, trialsEvaluated * pRaw)`, `seed + 1` refitted MSE ratio (capped cleanly at `1e12` if `rmsTrue === 0`), and apply the spec's verdict rules verbatim.

- [ ] **Step 4: Run verification tests and verify pass**
  Run: `npx vitest run tests/verification.test.ts`
  Expected: PASS (0 false positives on all 20 negative controls).

- [ ] **Step 5: Commit**
  Commit Task 4 files (`feat: implement formula recovery, control-seed validation, and Bonferroni verdict engine`).

---

### Task 5: Cross-Curve Copy/Shift Detector & Minimal Python / Markdown Code Generator

**Files:**
- Create: `src/forensics/types.ts`, `src/forensics/crossCurve.ts`, `src/forensics/codegen.ts`
- Test: `tests/cross_and_codegen.test.ts`

**Interfaces:**
- Consumes: `ExtractedCurve`, `PdfExtractionResult`, `FittedFormula`, `ControlVerification`, `SeedCandidateHit`, `VerdictLevel`, `GeneratorId`
- Produces:
  - `export interface ScanOptions { pages?: number[]; mode: 'fast' | 'deep'; generators: GeneratorId[]; fftArbitraryOffset: boolean }`
  - `export interface CrossCurveMatch { curveAId: string; curveBId: string; pageA: number; pageB: number; labelA: string; labelB: string; relation: 'identical' | 'vertical_shift' | 'affine_rescale'; shift: number; scale: number; maxDiffAfterTransform: number; rmsAfterTransform: number; diff2Corr: number }`
  - `export interface AnalyzedCurve { curve: ExtractedCurve; bestHit?: SeedCandidateHit; fit?: FittedFormula; verification?: ControlVerification; verdict: VerdictLevel }`
  - `export interface FullScanReport { filename: string; scannedAtIso: string; elapsedMs: number; options: ScanOptions; extraction: PdfExtractionResult; curves: AnalyzedCurve[]; reuseMatches: CrossCurveMatch[]; overallVerdict: 'confirmed_synthetic' | 'suspicious' | 'no_hit'; minimalPythonCode: string }`
  - `export function detectCrossCurveReuse(curves: ExtractedCurve[]): CrossCurveMatch[]`
  - `export function generateMinimalPythonCode(analyzed: AnalyzedCurve[], pdfFilename: string): string`
  - `export function generateMarkdownReport(result: FullScanReport, lang: 'zh' | 'en'): string`

- [ ] **Step 1: Write failing cross-curve and codegen tests**
  In `tests/cross_and_codegen.test.ts`:
  - `test('detects identical cross-page copy, +0.00634 vertical shift, and 13/11 affine rescale')`
  - `test('ignores distinct curves sharing only the same smooth exponential trend with independent noise')`
  - `test('generates valid runnable minimal Python script covering MT19937, PCG64, and pyrandom hits')`
  - `test('Review Focus: safely escapes quotes, backslashes, and Chinese characters in PDF filenames (e.g. 论文"测试"\\SAGA.pdf) and verifies generated Python compiles with python -m py_compile')`
  - `test('Markdown report includes explicit Disclaimer / 免责声明 in both zh and en')`

- [ ] **Step 2: Run test to verify it fails**
  Run: `npx vitest run tests/cross_and_codegen.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement `src/forensics/crossCurve.ts` and `src/forensics/codegen.ts`**
  - `crossCurve.ts`: For every pair `(i, j)` of distinct curves (different pages or non-overlapping subplot bboxes) with `min(nVerts) >= 25`, resample onto shared grid if lengths match, compute `diff2Corr`, constant-shift RMS, and affine-fit `(scale, shift)` RMS; classify as `identical` (`|scale-1|<0.005, |shift|<1e-3`), `vertical_shift` (`|scale-1|<0.005, |shift|>=1e-3`), or `affine_rescale` when `diff2Corr >= 0.95` and `rmsAfterTransform < 0.005`.
  - `codegen.ts`: Generates concise `numpy` + `matplotlib` script (matching the exact clean ~30-line style requested by user, using `JSON.stringify` / safe Python string escaping for titles/filenames), plus bilingual Markdown report with executive verdict, metrics table, cross-curve table, raster warnings, and explicit Disclaimer.

- [ ] **Step 4: Run cross-curve & codegen tests**
  Run: `npx vitest run tests/cross_and_codegen.test.ts`
  Expected: PASS.

- [ ] **Step 5: Commit**
  Commit Task 5 files (`feat: add cross-curve reuse detector and minimal Python/Markdown generator`).

---

### Task 6: Web Worker Pool & End-to-End Scan Pipeline

**Files:**
- Create: `src/worker/scan.worker.ts`, `src/worker/pool.ts`, `src/forensics/pipeline.ts`
- Test: `tests/e2e_pipeline.test.ts`

**Interfaces:**
- Consumes: `extractPdfCurves`, `scanSeedShard`, `fitFormulaForHit`, `verifyHitWithControls`, `detectCrossCurveReuse`, `generateMinimalPythonCode`, `generateMarkdownReport`, `ScanOptions`, `FullScanReport`, `AnalyzedCurve`
- Produces:
  - `export interface ScanProgress { stage: 'extracting' | 'scanning' | 'verifying' | 'cross_checking' | 'done'; percent: number; messageKey: string; detail?: string; elapsedMs: number }`
  - `export async function runForensicScan(data: Uint8Array, filename: string, options: ScanOptions, onProgress?: (p: ScanProgress) => void, signal?: AbortSignal): Promise<FullScanReport>`

- [ ] **Step 1: Write failing E2E pipeline & cancellation tests**
  In `tests/e2e_pipeline.test.ts`:
  - `test('E2E synthetic_paper.pdf: confirms all synthetic seeds (43, 47, 51, 102, 553, PCG64(7), MT(42)@100, pyrandom(42)), flags cross-page reuse + 0.00634 shift, warns raster page 4, and has 0 false positives on 3 honest curves')`
  - `test('Review Focus: AbortSignal cancels scan promptly without resolving stale state')`
  - `test('local real-PDF E2E: SAGA_ Charles_Ling.pdf pp. 21-22 confirms all 12 SAGA SAD curves (seeds 43, 47, 51, 102, 553) and all 6 Fig 9 <-> Fig 10 copy pairs')` (runs automatically when `f:\Workspace\papers\SAGA_ Charles_Ling.pdf` is present locally; skipped cleanly in CI).

- [ ] **Step 2: Run test to verify it fails**
  Run: `npx vitest run tests/e2e_pipeline.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement `src/worker/scan.worker.ts`, `src/worker/pool.ts`, `src/forensics/pipeline.ts`**
  - `pool.ts`: Uses `new Worker(new URL('./scan.worker.ts', import.meta.url), { type: 'module' })` when `typeof Worker !== 'undefined'` (browser), sharding the seed list across `min(navigator.hardwareConcurrency || 4, 8)` workers; on `signal.abort`, immediately calls `worker.terminate()` on all active workers and rejects with `AbortError`; falls back cleanly to in-process execution in Node/Vitest.
  - `pipeline.ts`: Orchestrates extraction → parallel PRNG shard scanning → formula fitting → control-seed verification → cross-curve reuse detection → minimal Python codegen → `FullScanReport`.

- [ ] **Step 4: Run E2E tests (including real SAGA PDF locally!)**
  Run: `npx vitest run tests/e2e_pipeline.test.ts`
  Expected: PASS (100% of synthetic AND real SAGA pp. 21–22 assertions pass!).

- [ ] **Step 5: Commit**
  Commit Task 6 files (`feat: implement Web Worker pool and full end-to-end forensic scan pipeline`).

---

### Task 7: Ultra-Minimalist Bilingual UI, Bilingual README + Disclaimers, GitHub Repo & Pages Deployment

**Files:**
- Create: `src/main.tsx`, `src/index.css`, `src/ui/i18n.ts`, `src/ui/App.tsx`, `src/ui/VerdictBanner.tsx`, `src/ui/CurveCard.tsx`, `src/ui/ReusePanel.tsx`, `src/ui/CodePanel.tsx`
- Create: `README.md`, `README.zh-CN.md`, `LICENSE`, `.github/workflows/deploy.yml`
- Test: `tests/ui.test.tsx`

**Interfaces:**
- Consumes: `runForensicScan`, `generateMarkdownReport`, `FullScanReport`, `AnalyzedCurve`, `CrossCurveMatch`
- Produces: Deployable static bundle in `dist/` and live GitHub Pages site at `https://justvelkhana.github.io/FakeCurve/`.

- [ ] **Step 1: Write failing UI smoke tests**
  In `tests/ui.test.tsx` (Vitest + jsdom + React Testing Library):
  - `test('renders minimalist dropzone, Chinese default copy, language switcher to EN, and visible Disclaimer')`
  - `test('renders VerdictBanner, CurveCard SVG proof, ReusePanel, and Copy/Download Python code buttons for a mock confirmed report')`
  - `test('Review Focus: displays clean user-facing error banner on invalid PDF upload and raster-page warning when rasterOnlyPages is non-empty')`

- [ ] **Step 2: Run test to verify it fails**
  Run: `npx vitest run tests/ui.test.tsx`
  Expected: FAIL.

- [ ] **Step 3: Implement minimalist bilingual UI components**
  - Clean single centered column (`max-w-4xl`), restrained neutral palette (`slate`/`white` with crisp semantic accents only for verdicts), zero clutter:
    - Header: **FakeCurve** + subtitle + `[中文 / EN]` toggle + GitHub link (`https://github.com/JustVelkhana/FakeCurve`).
    - Dropzone + 1-click **Scan** button + collapsed `<details>` for Advanced Options (page range input e.g. `21-22`, Fast/Deep toggle, FFT arbitrary-offset checkbox, PRNG checkboxes).
    - Progress bar + Cancel button during scan (auto-cancels previous scan if a new PDF is dropped!).
    - VerdictBanner with concise **Disclaimer / 免责声明** box + quick export buttons (`Copy .py`, `Download .py`, `Download .md`).
    - CurveCard: compact 3-panel inline SVG proof chart (Overlay | Noise Scatter `true seed` vs `seed+1` | Control-Seed Histogram) + key metrics (`seed`, `RMS`, `r`, `p_adj`, `MSE ratio`).
    - ReusePanel: compact pair cards with dual-curve overlay SVG + `shift`, `scale`, `diff2_r`.
    - CodePanel: clean monospace minimal Python code block with Copy & Download `.py`.

- [ ] **Step 4: Write bilingual README (`README.md` + `README.zh-CN.md`), `LICENSE`, and `.github/workflows/deploy.yml`**
  - `README.md` (English) & `README.zh-CN.md` (简体中文): top `[English](README.md) | [简体中文](README.zh-CN.md)` switcher, live demo link (`https://justvelkhana.github.io/FakeCurve/`), features, methodology summary (citing ETH Zürich SRI Lab's ICLR 2027 audit), local dev/test commands, and a prominent **Disclaimer / 免责声明** section covering statistical boundaries, non-accusatory framing, and vector-only v1 scope.
  - `.github/workflows/deploy.yml`: runs `npm ci`, `npm test`, `npm run build`, uploads `dist/` via `actions/upload-pages-artifact@v3`, and deploys via `actions/deploy-pages@v4`.

- [ ] **Step 5: Run full test suite & production build**
  Run: `npx vitest run` and `npm run build`
  Expected: All tests PASS, `dist/` builds cleanly with zero TypeScript/Vite errors.

- [ ] **Step 6: Commit, create public GitHub repo `JustVelkhana/FakeCurve`, push, and enable GitHub Pages**
  - Commit Task 7 files (`feat: add minimalist bilingual UI, docs, and GitHub Pages workflow`).
  - Create public repo via `& "C:\Users\16029\.gemini\config\plugins\github\skills\github\scripts\gh.cmd" repo create JustVelkhana/FakeCurve --public --source=. --remote=origin --push` (or separate `gh repo create` + `git push -u origin main`).
  - Enable GitHub Pages with `build_type: "workflow"` via `gh api -X POST repos/JustVelkhana/FakeCurve/pages -f build_type=workflow`.
  - Verify GitHub Actions deploy workflow passes via `gh run list -R JustVelkhana/FakeCurve` and report the live URL `https://justvelkhana.github.io/FakeCurve/` and repo URL `https://github.com/JustVelkhana/FakeCurve`.
