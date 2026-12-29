// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { App } from '../src/ui/App.tsx';
import type { FullScanReport, ScanOptions } from '../src/forensics/types.ts';
import type { ScanProgress } from '../src/forensics/pipeline.ts';

afterEach(() => {
  cleanup();
});

function makeConfirmedReport(): FullScanReport {
  const n = 50;
  const yNorm = new Float64Array(n);
  const predicted = new Float64Array(n);
  const trendOnly = new Float64Array(n);
  const presentMask = new Uint8Array(n).fill(1);
  for (let i = 0; i < n; i++) {
    const tr = 0.2 + 0.6 * Math.exp(-i / 20);
    const eps = 0.015 * Math.sin(i * 1.7);
    trendOnly[i] = tr;
    yNorm[i] = tr + eps;
    predicted[i] = tr + eps;
  }

  const curveA = {
    id: 'p21_c1',
    page: 21,
    subplotIndex: 1,
    label: 'Page 21 #1',
    strokeRgb: [0.12, 0.46, 0.7] as [number, number, number],
    strokeHex: '#1f77b4',
    rawPoints: [[0, 0]] as Array<[number, number]>,
    nVerts: n,
    gridLength: n,
    gridError: 0,
    yNorm,
    presentMask,
    axisBoxPt: { x0: 0, y0: 0, x1: 100, y1: 80, widthPt: 100, heightPt: 80 },
  };
  const curveB = {
    ...curveA,
    id: 'p21_c2',
    subplotIndex: 2,
    label: 'Page 21 #2',
    yNorm: Float64Array.from(yNorm, (v) => v + 0.00634),
  };

  return {
    filename: 'demo_paper.pdf',
    scannedAtIso: '2026-12-29T10:00:00.000Z',
    elapsedMs: 1230,
    options: {
      mode: 'fast',
      generators: ['mt19937_randn', 'pcg64_normal'],
      fftArbitraryOffset: false,
    },
    extraction: {
      numPages: 22,
      scannedPages: [21, 22],
      curves: [curveA, curveB],
      rasterOnlyPages: [],
      rasterImagePages: [],
      warnings: [],
    },
    curves: [
      {
        curve: curveA,
        bestHit: {
          generator: 'mt19937_randn',
          seed: 43,
          offset: 0,
          filter: 'raw',
          residualKind: 'exp',
          r: 0.9981,
          sign: 1,
        },
        fit: {
          kind: 'exp_damped_sin',
          params: { c: 0.2, a: 0.6, tau: 30, d: 0.05, tau_s: 50, w: 0.3, phi: 0 },
          cleanParams: { c: 0.2, a: 0.6, tau: 30, d: 0.05, tau_s: 50, w: 0.3, phi: 0 },
          sigma: 0.015,
          rmsNorm: 1.3e-6,
          maxNorm: 3.1e-6,
          rmsPt: 1.04e-4,
          maxPt: 2.48e-4,
          predicted,
          trendOnly,
          rExact: 0.999999,
          rDetrend: 0.9981,
        },
        verification: {
          verdict: 'confirmed_synthetic',
          pRaw: 1e-60,
          pAdj: 1e-55,
          trialsEvaluated: 24000,
          controlSeedCount: 1000,
          controlCorrelations: Array.from({ length: 100 }, (_, i) => ((i % 20) - 10) * 0.025),
          maxControlR: 0.28,
          bestControlSeed: 123,
          nextSeedRmsNorm: 0.015,
          nextSeedMseRatio: 133000000,
        },
        verdict: 'confirmed_synthetic',
      },
    ],
    reuseMatches: [
      {
        curveAId: 'p21_c1',
        curveBId: 'p21_c2',
        pageA: 21,
        pageB: 21,
        labelA: 'Page 21 #1',
        labelB: 'Page 21 #2',
        relation: 'vertical_shift',
        shift: 0.00634,
        scale: 1.0,
        maxDiffAfterTransform: 1e-6,
        rmsAfterTransform: 5e-7,
        diff2Corr: 0.999998,
      },
    ],
    overallVerdict: 'confirmed_synthetic',
    minimalPythonCode: 'import numpy as np\nnp.random.seed(43)\nz = np.random.randn(50)\n',
  };
}

function makeFakePdfFile(name = 'demo_paper.pdf'): File {
  const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a]);
  const f = new File([bytes], name, { type: 'application/pdf' });
  if (typeof f.arrayBuffer !== 'function') {
    Object.defineProperty(f, 'arrayBuffer', {
      value: async () => bytes.buffer,
    });
  }
  return f;
}

describe('FakeCurve minimalist bilingual UI', () => {
  it('renders ultra-minimalist Chinese default dropzone, EN language switcher, and omits in-page privacy/disclaimer clutter', () => {
    render(<App />);

    expect(screen.getByText('FakeCurve')).toBeInTheDocument();
    expect(screen.getByText(/拖拽学术论文 PDF/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /开始扫描/ })).toBeInTheDocument();
    expect(screen.getByLabelText(/PDF/i)).toBeInTheDocument();
    expect(screen.queryByText(/免责声明/)).not.toBeInTheDocument();
    expect(screen.queryByText(/浏览器本地/)).not.toBeInTheDocument();

    // Switch to English
    fireEvent.click(screen.getByRole('button', { name: /EN/i }));
    expect(screen.getByText(/Drop an academic PDF/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Scan PDF/i })).toBeInTheDocument();
    expect(screen.queryByText(/Disclaimer/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/100% local in your browser/i)).not.toBeInTheDocument();
  });

  it('keeps result sections collapsed behind category toggles by default and expands CurveCard, ReusePanel, and CodePanel on demand', async () => {
    const mockReport = makeConfirmedReport();
    const mockRunScan = vi.fn(
      async (
        _data: Uint8Array,
        _filename: string,
        _options: ScanOptions,
        onProgress?: (p: ScanProgress) => void
      ) => {
        onProgress?.({ stage: 'done', percent: 100, messageKey: 'stage_done', elapsedMs: 1230 });
        return mockReport;
      }
    );

    const { container } = render(<App runScan={mockRunScan} />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [makeFakePdfFile()] } });
    fireEvent.click(screen.getByRole('button', { name: /开始扫描/ }));

    await waitFor(() => {
      expect(screen.getByTestId('verdict-banner')).toBeInTheDocument();
    });

    // Verdict banner is visible immediately, while heavy visual sections stay hidden until toggled on
    expect(screen.getByTestId('verdict-banner')).toHaveTextContent(/检出随机种子合成曲线/);
    expect(within(screen.getByTestId('verdict-banner')).getByRole('button', { name: /导出.*\.md/ })).toBeInTheDocument();
    expect(screen.queryByTestId('curve-card-p21_c1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('reuse-panel')).not.toBeInTheDocument();
    expect(screen.queryByTestId('code-panel')).not.toBeInTheDocument();

    // Toggle Confirmed Synthetic ON -> renders CurveCard with 3 SVG panels, then OFF hides it
    const confirmedToggle = screen.getByRole('button', { name: /确认合成.*1/ });
    expect(confirmedToggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(confirmedToggle);
    expect(confirmedToggle).toHaveAttribute('aria-pressed', 'true');
    const card = screen.getByTestId('curve-card-p21_c1');
    expect(card).toHaveTextContent(/seed=43|43/);
    expect(card.querySelectorAll('svg').length).toBeGreaterThanOrEqual(3);
    fireEvent.click(confirmedToggle);
    expect(screen.queryByTestId('curve-card-p21_c1')).not.toBeInTheDocument();

    // Toggle Cross-Curve Reuse ON -> renders ReusePanel with shift value & SVG
    const reuseToggle = screen.getByRole('button', { name: /跨图复用.*1/ });
    fireEvent.click(reuseToggle);
    const reuse = screen.getByTestId('reuse-panel');
    expect(reuse).toHaveTextContent('0.00634');
    expect(reuse.querySelectorAll('svg').length).toBeGreaterThanOrEqual(1);

    // Toggle Reproduction Code ON -> renders CodePanel with Copy/Download buttons
    const codeToggle = screen.getByRole('button', { name: /复现代码/ });
    fireEvent.click(codeToggle);
    const codePanel = screen.getByTestId('code-panel');
    expect(codePanel).toHaveTextContent('np.random.seed(43)');
    expect(within(codePanel).getByRole('button', { name: /复制.*\.py|复制代码/ })).toBeInTheDocument();
    expect(within(codePanel).getByRole('button', { name: /下载.*\.py/ })).toBeInTheDocument();
  });

  it('paginates large result lists (20 at a time) when a category toggle is enabled', async () => {
    const base = makeConfirmedReport();
    const manyCurves = Array.from({ length: 35 }, (_, i) => ({
      ...base.curves[0],
      curve: {
        ...base.curves[0].curve,
        id: `p1_c${i + 1}`,
        subplotIndex: i + 1,
        label: `Page 1 #${i + 1}`,
      },
    }));
    const largeReport: FullScanReport = {
      ...base,
      curves: manyCurves,
      extraction: { ...base.extraction, curves: manyCurves.map((c) => c.curve) },
      reuseMatches: [],
    };
    const mockRunScan = vi.fn(async () => largeReport);

    const { container } = render(<App runScan={mockRunScan} />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [makeFakePdfFile()] } });
    fireEvent.click(screen.getByRole('button', { name: /开始扫描/ }));

    await waitFor(() => {
      expect(screen.getByTestId('verdict-banner')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /确认合成.*35/ }));
    expect(container.querySelectorAll('[data-testid^="curve-card-"]').length).toBe(20);

    fireEvent.click(screen.getByRole('button', { name: /显示更多/ }));
    expect(container.querySelectorAll('[data-testid^="curve-card-"]').length).toBe(35);
  });

  it('Review Focus: displays clean user-facing error banner on invalid PDF upload and raster-page warning when rasterOnlyPages is non-empty', async () => {
    // 1. Invalid PDF error banner
    const failingScan = vi.fn(async () => {
      throw new Error('Failed to open PDF document: Invalid PDF structure');
    });
    const { container, unmount } = render(<App runScan={failingScan} />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [makeFakePdfFile('corrupt.pdf')] } });
    fireEvent.click(screen.getByRole('button', { name: /开始扫描/ }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/Invalid PDF structure/);
    });
    unmount();

    // 2. Raster-only pages warning
    const rasterReport: FullScanReport = {
      ...makeConfirmedReport(),
      overallVerdict: 'no_hit',
      curves: [],
      reuseMatches: [],
      extraction: {
        numPages: 4,
        scannedPages: [1, 2, 3, 4],
        curves: [],
        rasterOnlyPages: [4],
        rasterImagePages: [{ page: 4, imageCount: 1 }],
        warnings: ['Pages [4] contain raster images'],
      },
      minimalPythonCode: '# No hits',
    };
    const rasterScan = vi.fn(async () => rasterReport);
    const r2 = render(<App runScan={rasterScan} />);
    const input2 = r2.container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input2, { target: { files: [makeFakePdfFile('raster.pdf')] } });
    fireEvent.click(screen.getByRole('button', { name: /开始扫描/ }));

    await waitFor(() => {
      expect(screen.getByTestId('raster-warning')).toHaveTextContent('4');
    });
  });

  it('cancels an in-flight scan promptly when user clicks Cancel', async () => {
    let capturedSignal: AbortSignal | undefined;
    const hangingScan = vi.fn(
      (
        _data: Uint8Array,
        _filename: string,
        _options: ScanOptions,
        _onProgress?: (p: ScanProgress) => void,
        signal?: AbortSignal
      ) => {
        capturedSignal = signal;
        return new Promise<FullScanReport>((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(new DOMException('Scan cancelled', 'AbortError'));
          });
        });
      }
    );

    const { container } = render(<App runScan={hangingScan} />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [makeFakePdfFile()] } });
    fireEvent.click(screen.getByRole('button', { name: /开始扫描/ }));

    const cancelBtn = await screen.findByRole('button', { name: /取消/ });
    fireEvent.click(cancelBtn);

    await waitFor(() => {
      expect(capturedSignal?.aborted).toBe(true);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  it('Review Focus: rapid second PDF selection aborts in-flight scan and surfaces mixed rasterImagePages warning', async () => {
    let firstSignal: AbortSignal | undefined;
    let callCount = 0;
    const mixedReport: FullScanReport = {
      ...makeConfirmedReport(),
      overallVerdict: 'no_hit',
      curves: [],
      reuseMatches: [],
      extraction: {
        numPages: 3,
        scannedPages: [1, 2, 3],
        curves: [],
        rasterOnlyPages: [],
        rasterImagePages: [{ page: 3, imageCount: 2 }],
        warnings: ['Pages [3] contain embedded raster images'],
      },
      minimalPythonCode: '# No hits',
    };

    const scanMock = vi.fn(
      (
        _data: Uint8Array,
        _filename: string,
        _options: ScanOptions,
        _onProgress?: (p: ScanProgress) => void,
        signal?: AbortSignal
      ) => {
        callCount++;
        if (callCount === 1) {
          firstSignal = signal;
          return new Promise<FullScanReport>((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(new DOMException('Scan cancelled', 'AbortError')));
          });
        }
        return Promise.resolve(mixedReport);
      }
    );

    const { container } = render(<App runScan={scanMock} />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [makeFakePdfFile('first.pdf')] } });
    fireEvent.click(screen.getByRole('button', { name: /开始扫描/ }));
    await screen.findByRole('button', { name: /取消/ });

    // Rapidly pick a second PDF while first is still running -> must abort first scan!
    fireEvent.change(input, { target: { files: [makeFakePdfFile('second.pdf')] } });
    expect(firstSignal?.aborted).toBe(true);

    // Scan second PDF -> surfaces mixed rasterImagePages warning for page 3
    fireEvent.click(screen.getByRole('button', { name: /开始扫描/ }));
    await waitFor(() => {
      expect(screen.getByTestId('raster-warning')).toHaveTextContent('3');
    });
  });
});
