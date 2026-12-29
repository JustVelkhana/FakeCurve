import { useMemo } from 'react';
import { GENERATOR_LABELS, generateStream } from '../prng/index.ts';
import { applyNoiseFilter } from '../forensics/seedScanner.ts';
import type { AnalyzedCurve } from '../forensics/types.ts';
import type { UiStrings } from './i18n.ts';

interface CurveCardProps {
  item: AnalyzedCurve;
  t: UiStrings;
}

const W = 240;
const H = 128;
const PAD = 16;

function toPolyline(arr: Float64Array, yMin: number, yMax: number): string {
  const n = arr.length;
  if (n === 0) return '';
  const span = Math.max(yMax - yMin, 1e-9);
  const pts: string[] = [];
  const step = Math.max(1, Math.floor(n / 180));
  for (let i = 0; i < n; i += step) {
    const x = PAD + (i / Math.max(n - 1, 1)) * (W - 2 * PAD);
    const y = H - PAD - ((arr[i] - yMin) / span) * (H - 2 * PAD);
    pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  }
  if ((n - 1) % step !== 0) {
    const i = n - 1;
    const x = PAD + (W - 2 * PAD);
    const y = H - PAD - ((arr[i] - yMin) / span) * (H - 2 * PAD);
    pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  }
  return pts.join(' ');
}

export function CurveCard({ item, t }: CurveCardProps) {
  const { curve, bestHit, fit, verification, verdict } = item;

  const chartData = useMemo(() => {
    if (!bestHit || !fit || !verification) return null;

    // 1. Overlay bounds
    let yMin = Infinity;
    let yMax = -Infinity;
    for (let i = 0; i < curve.yNorm.length; i++) {
      if (curve.yNorm[i] < yMin) yMin = curve.yNorm[i];
      if (curve.yNorm[i] > yMax) yMax = curve.yNorm[i];
      if (fit.predicted[i] < yMin) yMin = fit.predicted[i];
      if (fit.predicted[i] > yMax) yMax = fit.predicted[i];
    }
    const padY = Math.max((yMax - yMin) * 0.08, 1e-4);
    const polyObs = toPolyline(curve.yNorm, yMin - padY, yMax + padY);
    const polyFit = toPolyline(fit.predicted, yMin - padY, yMax + padY);

    // 2. Noise scatter (detrended residual vs true seed & seed+1)
    const n = curve.yNorm.length;
    const needLen = bestHit.offset + n;
    const zTrue = applyNoiseFilter(
      generateStream(bestHit.generator, bestHit.seed, needLen).subarray(bestHit.offset, needLen),
      bestHit.filter
    );
    const zNext = applyNoiseFilter(
      generateStream(bestHit.generator, bestHit.seed + 1, needLen).subarray(bestHit.offset, needLen),
      bestHit.filter
    );

    const res: number[] = [];
    const tPts: number[] = [];
    const nPts: number[] = [];
    const stride = Math.max(1, Math.floor(n / 90));
    for (let i = 0; i < n; i += stride) {
      if (!curve.presentMask[i]) continue;
      res.push(curve.yNorm[i] - fit.trendOnly[i]);
      tPts.push(zTrue[i]);
      nPts.push(zNext[i]);
    }
    const maxAbsZ = Math.max(
      1e-6,
      ...tPts.map(Math.abs),
      ...nPts.map(Math.abs)
    );
    const maxAbsRes = Math.max(1e-6, ...res.map(Math.abs));
    const scatterTrue = res.map((rv, idx) => ({
      cx: PAD + ((tPts[idx] / maxAbsZ + 1) * 0.5) * (W - 2 * PAD),
      cy: H - PAD - ((rv / maxAbsRes + 1) * 0.5) * (H - 2 * PAD),
    }));
    const scatterNext = res.map((rv, idx) => ({
      cx: PAD + ((nPts[idx] / maxAbsZ + 1) * 0.5) * (W - 2 * PAD),
      cy: H - PAD - ((rv / maxAbsRes + 1) * 0.5) * (H - 2 * PAD),
    }));

    // 3. Control-seed histogram in [-1, 1] -> 24 bins
    const nBins = 24;
    const bins = new Array<number>(nBins).fill(0);
    for (const cr of verification.controlCorrelations) {
      const clamped = Math.max(-1, Math.min(0.9999, cr));
      const bi = Math.floor(((clamped + 1) / 2) * nBins);
      bins[bi]++;
    }
    const maxBin = Math.max(1, ...bins);
    const hitX = PAD + ((Math.max(-1, Math.min(1, fit.rDetrend)) + 1) / 2) * (W - 2 * PAD);

    return { polyObs, polyFit, scatterTrue, scatterNext, bins, maxBin, hitX };
  }, [curve, bestHit, fit, verification]);

  if (!bestHit || !fit || !verification || !chartData) return null;

  const isConfirmed = verdict === 'confirmed_synthetic';
  const badgeClass = isConfirmed
    ? 'bg-rose-100 text-rose-800 border-rose-200'
    : 'bg-amber-100 text-amber-800 border-amber-200';

  return (
    <article
      data-testid={`curve-card-${curve.id}`}
      className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            className="inline-block h-3 w-3 rounded-full border border-slate-300"
            style={{ backgroundColor: curve.strokeHex }}
          />
          <h3 className="text-sm font-semibold text-slate-900">{curve.label}</h3>
          <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${badgeClass}`}>
            {isConfirmed ? t.badgeConfirmed : t.badgeSuspicious}
          </span>
          {curve.yScale === 'log10' && (
            <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 font-mono text-[10px] font-medium text-sky-800">
              log10{curve.logDecades ? ` · ${curve.logDecades.toFixed(1)}dec` : ''}
            </span>
          )}
        </div>

        <div className="text-xs font-mono text-slate-600">
          {GENERATOR_LABELS[bestHit.generator].name} ·{' '}
          <span className="font-semibold text-slate-900">seed={bestHit.seed}</span>
          {bestHit.offset > 0 ? ` @${bestHit.offset}` : ''}
          {bestHit.filter !== 'raw' ? ` · ${bestHit.filter}` : ''} · {fit.kind}
        </div>
      </div>

      {/* Key verification metrics */}
      <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-5">
        <div className="rounded-md bg-slate-50 px-2.5 py-1.5">
          <div className="text-[10px] text-slate-500">RMS (norm / pt)</div>
          <div className="font-mono font-medium text-slate-900">
            {fit.rmsNorm.toExponential(1)} / {fit.rmsPt.toFixed(3)}pt
          </div>
        </div>
        <div className="rounded-md bg-slate-50 px-2.5 py-1.5">
          <div className="text-[10px] text-slate-500">r_detrend / r_exact</div>
          <div className="font-mono font-medium text-slate-900">
            {fit.rDetrend.toFixed(4)} / {fit.rExact.toFixed(4)}
          </div>
        </div>
        <div className="rounded-md bg-slate-50 px-2.5 py-1.5">
          <div className="text-[10px] text-slate-500">Max Ctrl |r| (n={verification.controlSeedCount})</div>
          <div className="font-mono font-medium text-slate-900">{verification.maxControlR.toFixed(3)}</div>
        </div>
        <div className="rounded-md bg-slate-50 px-2.5 py-1.5">
          <div className="text-[10px] text-slate-500">seed+1 MSE</div>
          <div className="font-mono font-medium text-slate-900">
            {verification.nextSeedMseRatio >= 1e6
              ? `${verification.nextSeedMseRatio.toExponential(1)}×`
              : `${Math.round(verification.nextSeedMseRatio).toLocaleString()}×`}
          </div>
        </div>
        <div className="rounded-md bg-slate-50 px-2.5 py-1.5">
          <div className="text-[10px] text-slate-500">Bonferroni p_adj</div>
          <div className="font-mono font-medium text-slate-900">
            {verification.pAdj === 0 ? '< 1e-300' : verification.pAdj.toExponential(1)}
          </div>
        </div>
      </div>

      {/* 3-panel inline SVG evidence proof */}
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
        {/* Panel 1: Extracted vs Fitted overlay */}
        <div className="rounded-lg border border-slate-100 bg-slate-50/50 p-2">
          <div className="mb-1 flex items-center justify-between text-[11px] text-slate-500">
            <span>{t.chartOverlay}</span>
            <span className="text-[10px]">
              <span className="text-sky-600">— {t.legendExtracted}</span>{' '}
              <span className="text-rose-600">-- {t.legendFitted}</span>
            </span>
          </div>
          <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-28 bg-white rounded border border-slate-100">
            <polyline fill="none" stroke="#0284c7" strokeWidth="1.6" points={chartData.polyObs} />
            <polyline
              fill="none"
              stroke="#e11d48"
              strokeWidth="1.3"
              strokeDasharray="4 2"
              points={chartData.polyFit}
            />
          </svg>
        </div>

        {/* Panel 2: Noise scatter (true seed vs seed+1) */}
        <div className="rounded-lg border border-slate-100 bg-slate-50/50 p-2">
          <div className="mb-1 flex items-center justify-between text-[11px] text-slate-500">
            <span>{t.chartScatter}</span>
            <span className="text-[10px]">
              <span className="text-rose-600">● {t.legendTrueSeed}</span>{' '}
              <span className="text-slate-400">● {t.legendNextSeed}</span>
            </span>
          </div>
          <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-28 bg-white rounded border border-slate-100">
            <line x1={PAD} y1={H / 2} x2={W - PAD} y2={H / 2} stroke="#e2e8f0" strokeWidth="1" />
            <line x1={W / 2} y1={PAD} x2={W / 2} y2={H - PAD} stroke="#e2e8f0" strokeWidth="1" />
            {chartData.scatterNext.map((pt, i) => (
              <circle key={`n-${i}`} cx={pt.cx} cy={pt.cy} r="1.8" fill="#cbd5e1" opacity="0.65" />
            ))}
            {chartData.scatterTrue.map((pt, i) => (
              <circle key={`t-${i}`} cx={pt.cx} cy={pt.cy} r="2.0" fill="#e11d48" opacity="0.85" />
            ))}
          </svg>
        </div>

        {/* Panel 3: Control-seed correlation histogram */}
        <div className="rounded-lg border border-slate-100 bg-slate-50/50 p-2">
          <div className="mb-1 flex items-center justify-between text-[11px] text-slate-500">
            <span>{t.chartControlHist}</span>
            <span className="font-mono text-[10px] text-rose-600">r={fit.rDetrend.toFixed(3)}</span>
          </div>
          <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-28 bg-white rounded border border-slate-100">
            {chartData.bins.map((cnt, bi) => {
              const barW = (W - 2 * PAD) / chartData.bins.length;
              const barH = (cnt / chartData.maxBin) * (H - 2 * PAD);
              const x = PAD + bi * barW;
              const y = H - PAD - barH;
              return (
                <rect
                  key={bi}
                  x={x + 0.5}
                  y={y}
                  width={Math.max(1, barW - 1)}
                  height={barH}
                  fill="#94a3b8"
                  opacity="0.75"
                />
              );
            })}
            <line
              x1={chartData.hitX}
              y1={PAD - 4}
              x2={chartData.hitX}
              y2={H - PAD}
              stroke="#e11d48"
              strokeWidth="2"
            />
            <text x={PAD} y={H - 3} fontSize="8" fill="#64748b">-1</text>
            <text x={W / 2 - 2} y={H - 3} fontSize="8" fill="#64748b">0</text>
            <text x={W - PAD - 6} y={H - 3} fontSize="8" fill="#64748b">+1</text>
          </svg>
        </div>
      </div>
    </article>
  );
}
