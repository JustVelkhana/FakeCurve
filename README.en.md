# FakeCurve

[简体中文](README.md) | [English](README.en.md)

**Zero-backend browser tool to detect PRNG-fabricated vector curves and cross-figure curve reuse in academic PDFs — and generate minimal reproducible Python plotting code.**

- **Live Demo (GitHub Pages)**: https://justvelkhana.github.io/FakeCurve/
- **Privacy**: 100% client-side in your browser (`PDF.js` + Web Workers). Your PDF is **never** uploaded to any server.

---

## Disclaimer

> **Important**: **FakeCurve** is an automated statistical and vector-geometry screening tool intended solely for research integrity exploration and reproducibility verification.
>
> - **A positive match does NOT by itself establish academic misconduct.** Curves matching a standard PRNG seed or another figure in the same document may arise from disclosed synthetic simulations, toy benchmarks, or leftover draft placeholders.
> - **No hit does NOT certify data authenticity.** Analyzes vector paths only; it does not trace raster bitmaps (PNG/JPEG) or exhaustively search arbitrary 32-bit seeds or undocumented nonlinear transformations.
> - Always interpret findings alongside the paper's text, methodology, and original experimental logs before drawing conclusions or making public claims.

---

## Features

- **One-Click Local Scanning**: Drop any academic PDF into the page and click **Scan PDF** — runs in parallel across browser Web Workers with live progress and instant cancellation.
- **Robust Vector Extraction & Log-Axis Inversion**: Traverses `PDF.js` operator lists including Matplotlib / LaTeX / TikZ / Plotly / R / Illustrator / PowerPoint nested Form XObjects, CTM stacks, `path.simplify` collinear gaps, multi-subpath dashed/clipped strokes, segment-by-segment lines, filled-dash curves, and thin outlined-stroke ribbons (while excluding wide `±SD` shaded bands); automatically detects and inverts ticked `log10` y-axes (including scientific notation `1e-3` and split superscripts `10⁻³`), with an opt-in blind log-axis scan (2/4/6 decades) for tickless plots.
- **Bit-Exact Python/NumPy PRNG Engines** (cross-verified against real Python `numpy` + `random` to `< 1e-14`):
  - NumPy legacy `MT19937`: `np.random.seed(s)` → `randn()` / `rand()`
  - NumPy modern `PCG64`: `np.random.default_rng(s)` → `standard_normal()` / `random()`
  - Python stdlib `random.Random(s)`: `gauss(0, 1)` / `random()`
- **Noise & Trend Recovery**:
  - Scans block offsets (`0, N, 2N, ...`) in Fast Mode with automatic **Seed-Broadcast** expansion up to 32 consecutive blocks once a seed hits, plus optional **Arbitrary-Offset FFT** in Deep Mode.
  - Detects additive white noise, moving averages (`MA3/5/7/9`), exponential moving averages (`EMA`), and cumulative random walks (`cumsum`).
  - Automatically fits underlying trends (`linear`, `exp`, `exp + damped sin`, `logistic`, or smooth fallback) via BIC.
- **Rigorous Statistical Guardrails (Zero False Accusations)**:
  - Zero-leakage trend detrending (control evaluation never uses the candidate seed).
  - Exact **Bonferroni multiple-testing correction** ($p_{\text{adj}}$) with pre-whitened innovation testing for `MA`/`EMA`/`cumsum`.
  - `1,000` (Fast) / `5,000` (Deep) control-seed null distribution + `seed + 1` MSE degradation ratio.
  - Hard `N_verts >= 25` floor to avoid short-curve coincidences.
- **Cross-Figure Reuse Detection**: Flags identical copies, constant vertical shifts, and affine rescaling across pages and subplots.
- **Visual Proof & Minimal Python Code**: Generates compact 3-panel SVG evidence plots (Overlay · Noise Scatter `hit` vs `seed+1` · Control Histogram), Markdown reports, and copy-ready minimal `numpy` + `matplotlib` reproduction scripts.

---

## Methodology & Credit

Inspired by the curve-forensics methodology introduced in [ETH Zürich SRI Lab — Irregularities in ICLR 2027](https://www.sri.inf.ethz.ch/blog/iclr2027-irregularities):

1. Extract vector polyline vertices and subplot axis boxes from the PDF.
2. Reconstruct uniform-step arrays and separate smooth trends from high-frequency noise residuals.
3. Correlate residuals against exact PRNG streams across seeds, generators, offsets, and smoothing filters.
4. Jointly recover trend + noise formula (`y = f(t) + sigma * z`) and validate significance against matched control seeds with Bonferroni correction.

---

## Known Limitations

- **Vector figures only**: Embedded raster images (PNG/JPEG) are not pixel-traced; pages containing raster images display an explicit notice.
- **Seed search budget**: Default Fast Mode scans seeds `0..2000` plus common seeds (`1990..2035`, `3407`, `4242`, `12345`, `123456`, `1337`, `9999`, etc.); Deep Mode extends to `0..10000`.

---

## Local Development

```bash
npm install
npm run dev      # Start local dev server
npm test         # Run full Vitest suite (PRNG parity, PDF extraction, scanner, controls, E2E, UI)
npm run build    # Type-check and build static bundle into dist/
```

---

## License

[MIT](LICENSE)
