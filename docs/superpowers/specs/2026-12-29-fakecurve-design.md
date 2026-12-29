# FakeCurve Design Document

**Date**: 2026-12-29  
**Repository**: `JustVelkhana/FakeCurve` (Public, GitHub Pages at `https://justvelkhana.github.io/FakeCurve/`)  
**Local Project Path**: `f:\Workspace\papers\FakeCurve`  
**Status**: Approved by user

---

## 1. Intent & Why

Academic papers increasingly contain synthetic training/evaluation curves generated from standard Python/NumPy pseudo-random number generators (as documented by ETH Zürich SRI Lab's ICLR 2027 irregularities audit and confirmed directly on SAGA ICLR 2026 Figures 9–10). Existing forensic scripts require setting up Python, installing `pymupdf`/`scipy`, and writing per-paper extraction scripts.

**FakeCurve** turns that workflow into an **ultra-minimalist, zero-backend, one-click static web application** hosted on **GitHub Pages**:
- Anyone opens the public URL, drops in an academic PDF (files stay 100% local in the browser — never uploaded to any server), and clicks **Scan**.
- Within seconds, the browser extracts vector curves, scans for exact PRNG seed matches and cross-figure curve copy-pasting/shifts, validates hits against control seeds with multiple-testing correction, renders visual evidence, and generates a diagnostic report plus a **minimal, copy-ready Python (`numpy` + `matplotlib`) reproduction script**.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
1. **Zero-backend browser execution**: Runs 100% client-side on GitHub Pages (`PDF.js` + TypeScript + Web Workers); zero server cost, zero PDF upload, fast startup.
2. **Accurate vector curve extraction**: Handles standard Matplotlib/LaTeX/Illustrator vector plots **and** PowerPoint-exported nested Form XObjects with CTM transform stacks and Matplotlib `path.simplify` collinear gaps.
3. **Bit-exact PRNG engines**: Reproduces exact floating-point streams of:
   - NumPy legacy MT19937 (`np.random.seed(s)` / `RandomState(s)`): `randn`/`normal` (polar Box-Muller `rk_gauss`) and `rand`/`uniform` (`rk_double`).
   - NumPy modern PCG64 (`np.random.default_rng(s)`): `random`/`uniform` and `standard_normal`/`normal` (exact `SeedSequence` + PCG64 + Ziggurat).
   - Python stdlib `random.Random(s)`: `random()` and `gauss(0, 1)`.
   - All generators cross-verified via automated tests against real Python `numpy` + `random` to `< 1e-14`.
4. **Mathematically rigorous forensic detection**:
   - Additive white-noise PRNG matching across consecutive block offsets (`0, N, 2N, ...` in Fast Mode) and optional arbitrary-offset FFT scan (in Deep Mode).
   - Correlated/smoothed PRNG matching: moving average (`W = 3, 5, 7, 9`), EMA/AR(1) innovations, and cumulative random walks (`diff(y)`).
   - Automatic deterministic trend recovery (`linear`, `exp`, `exp + damped sin`, `logistic`, or smooth stream-match fallback) once a seed hits.
   - Zero-leakage control-seed validation (`1,000` control seeds default, `5,000` deep mode) + **Bonferroni multiple-testing correction** + `seed + 1` MSE degradation ratio.
   - Cross-curve copy-paste, vertical-shift, and affine-rescale detection across all subplots & pages in the PDF.
5. **Ultra-minimalist UI & bilingual repository**:
   - Clean single-column web interface (`网页越简洁越好`): drop PDF → click Scan → view verdict, compact 3-panel proof charts, cross-curve matches, and copyable minimal Python code, with a clear **Disclaimer / 免责声明**.
   - Bilingual `README.md` (English) and `README.zh-CN.md` (简体中文), both carrying an explicit **Disclaimer / 免责声明**.

### Non-Goals (v1)
- **Raster image (PNG/JPEG) curve tracing**: Embedded bitmaps are not pixel-traced in v1; pages containing large raster images display an explicit notice.
- **Log-scale axis inversion**: v1 assumes linear axes; log-y plots are noted as a v1 limitation.
- **Automated categorical step-curve anomaly flagging**: Excluded from v1 automated verdicts to prevent false positives on ordered numeric staircases.
- **External API/database lookups**: Strictly self-contained single-PDF local analysis.
- **Arbitrary 32-bit brute force**: Scans `0..2000` (Fast) / `0..10000` (Deep) plus curated common seeds (`1990..2035`, `3407`, `4242`, `12345`, `123456`, `1337`, `9999`, `666`, `777`, `888`, `999`, `520`).

### Anti-Goals
- **False accusations**: Never label a curve "Confirmed Synthetic" without strict Bonferroni-corrected statistical proof and control-seed separation.
- **Silent UI freeze**: All PRNG scanning runs in Web Workers with live progress and cancellation.
- **Unverified PRNG drift**: Every PRNG implementation must pass `< 1e-14` golden-vector parity against real Python `numpy` + `random`.

---

## 3. Approaches Considered

| Approach | Summary | Trade-offs | Decision |
|---|---|---|---|
| **A. Pure Static Web App (GitHub Pages)** | `PDF.js` vector extraction + Web Worker TypeScript PRNG engines + client-side fitting/charts + GitHub Pages deploy | Zero server cost, 100% local PDF privacy, instant URL sharing; vector-only v1 | **Selected by user** |
| **B. Python Full-Stack Web App** | FastAPI + `pymupdf` + `numpy`/`scipy` backend | Native Python math & PNG tracing, but needs server hosting & uploads PDFs | Rejected |
| **C. Hybrid (Static Pages + Python CLI)** | Both TS browser engine and Python CLI | Doubles core engine maintenance | Rejected |

---

## 4. Technical Specification

### 4.1 Stack & Deployment
- Vite + TypeScript + React 19 + Tailwind CSS v4 + `pdfjs-dist` + `vitest`.
- Pure TypeScript Web Workers (`min(navigator.hardwareConcurrency || 4, 8)` workers); no WASM/Rust build dependency.
- Public repository `JustVelkhana/FakeCurve` deployed automatically via `.github/workflows/deploy.yml` (`actions/deploy-pages@v4`) to `https://justvelkhana.github.io/FakeCurve/`.

### 4.2 Coordinate Space & Axis Calibration
- Canonical internal space: spine-normalized `[0, 1]` + physical PDF points (`h_pt`).
- Opportunistic text calibration from `page.getTextContent()` recovers linear numeric tick bounds `(xMin, xMax, yMin, yMax)` when linear fit $R^2 > 0.999$, falling back gracefully to `[0, N-1]` and `[0, 1]` when ticks are outlined vector paths.

### 4.3 Two-Tier Scanning & Bonferroni Verdict Protocol
- **Fast Mode (default)**: Seeds `0..2000` + curated list; block offsets `0, N, 2N, 3N, 4N, 5N`; SG + single-exp residuals (+ `diff`/`MA`/`EMA` when `ac1 > 0.35`); `1,000` control seeds at matched `(generator, offset)`.
- **Deep Mode (opt-in)**: Seeds `0..10000` + curated list; optional **Arbitrary-Offset FFT Scan** (`0..L-N`, `L = max(800, min(2048, 6*N))`); `5,000` control seeds at matched `(generator, offset)`.
- **Bonferroni correction**: $p_{\text{adj}} = \min(1, M \cdot p_{\text{raw}})$ where $M$ is exact scanned `(seed × generator × offset × residual)` trials for that curve.
- **Verdicts**:
  - `confirmed_synthetic`: `N_verts >= 25`, `p_adj < 1e-12`, (`r_exact >= 0.95` or `r_detrend >= 0.85`), `seed + 1` MSE ratio `>= 25×`, and `r_detrend > max_ctrl_r + 0.25`.
  - `suspicious_stream`: `N_verts >= 25`, `p_adj < 1e-4`, and `r_detrend > max_ctrl_r + 0.15`.
  - `suspicious_reuse` (cross-curve): Distinct subplots/pages, `N >= 25`, `diff2_r >= 0.95`, and shifted/affine normalized RMS `< 0.005`.
  - `no_hit`: Otherwise.

### 4.4 Verification Plan
1. PRNG bit-exact tests (`< 1e-14`) against Python golden vectors.
2. Self-contained synthetic multi-page PDF E2E test committed in repo (runs in CI): nested Form XObjects, collinear-simplified curves (`seeds 43, 47, 51, 102, 553`), `0.00634` shift duplicate, cross-page copies, `PCG64(7)` logistic, `pyrandom(42)` linear, honest negative controls (0 false positives), and raster-image page warning.
3. Local real-world E2E verification against `f:\Workspace\papers\SAGA_ Charles_Ling.pdf` pp. 21–22 (auto-skipped in CI if absent; PDF never committed to repo).
4. `npm test`, `npm run build`, push to `JustVelkhana/FakeCurve`, enable GitHub Pages, verify live workflow succeeds.
