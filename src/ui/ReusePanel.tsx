import { useState } from 'react';
import type { ExtractedCurve } from '../pdf/types.ts';
import type { CrossCurveMatch } from '../forensics/types.ts';
import type { UiStrings } from './i18n.ts';

interface ReusePanelProps {
  matches: CrossCurveMatch[];
  curves: ExtractedCurve[];
  t: UiStrings;
}

const PAGE_SIZE = 20;

const W = 220;
const H = 76;
const PAD = 8;

function miniPolyline(arr: Float64Array, yMin: number, yMax: number): string {
  const n = arr.length;
  const span = Math.max(yMax - yMin, 1e-9);
  const pts: string[] = [];
  const step = Math.max(1, Math.floor(n / 120));
  for (let i = 0; i < n; i += step) {
    const x = PAD + (i / Math.max(n - 1, 1)) * (W - 2 * PAD);
    const y = H - PAD - ((arr[i] - yMin) / span) * (H - 2 * PAD);
    pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  }
  return pts.join(' ');
}

export function ReusePanel({ matches, curves, t }: ReusePanelProps) {
  const [limit, setLimit] = useState(PAGE_SIZE);
  if (matches.length === 0) return null;
  const byId = new Map(curves.map((c) => [c.id, c]));
  const visible = matches.slice(0, limit);
  const remaining = matches.length - visible.length;

  return (
    <section className="space-y-3" data-testid="reuse-panel">
      <h2 className="text-sm font-semibold text-slate-900">
        {t.sectionReuse} ({matches.length})
      </h2>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {visible.map((m) => {
          const cA = byId.get(m.curveAId);
          const cB = byId.get(m.curveBId);
          const relLabel =
            m.relation === 'identical'
              ? t.relIdentical
              : m.relation === 'vertical_shift'
                ? t.relShift
                : t.relAffine;

          let polyA = '';
          let polyB = '';
          if (cA && cB) {
            let yMin = Infinity;
            let yMax = -Infinity;
            for (const v of cA.yNorm) { if (v < yMin) yMin = v; if (v > yMax) yMax = v; }
            for (const v of cB.yNorm) { if (v < yMin) yMin = v; if (v > yMax) yMax = v; }
            const pad = Math.max((yMax - yMin) * 0.08, 1e-4);
            polyA = miniPolyline(cA.yNorm, yMin - pad, yMax + pad);
            polyB = miniPolyline(cB.yNorm, yMin - pad, yMax + pad);
          }

          return (
            <div
              key={`${m.curveAId}-${m.curveBId}`}
              className="rounded-xl border border-slate-200 bg-white p-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-semibold text-slate-900">
                  {m.labelA} ↔ {m.labelB}
                </div>
                <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                  {relLabel}
                </span>
              </div>

              <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[11px] text-slate-600">
                <span>shift={m.shift >= 0 ? '+' : ''}{m.shift.toFixed(5)}</span>
                <span>scale={m.scale.toFixed(4)}</span>
                <span>diff2_r={m.diff2Corr.toFixed(5)}</span>
                <span>maxΔ={m.maxDiffAfterTransform.toExponential(1)}</span>
              </div>

              {polyA && polyB && (
                <svg
                  viewBox={`0 0 ${W} ${H}`}
                  className="mt-2 h-16 w-full rounded border border-slate-100 bg-slate-50/40"
                >
                  <polyline fill="none" stroke="#0284c7" strokeWidth="1.5" points={polyA} />
                  <polyline
                    fill="none"
                    stroke="#d97706"
                    strokeWidth="1.3"
                    strokeDasharray="4 2"
                    points={polyB}
                  />
                </svg>
              )}
            </div>
          );
        })}
      </div>
      {remaining > 0 && (
        <div className="flex items-center justify-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => setLimit((prev) => prev + PAGE_SIZE)}
            className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            {t.showMore(remaining)}
          </button>
          <button
            type="button"
            onClick={() => setLimit(matches.length)}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
          >
            {t.showAll}
          </button>
        </div>
      )}
    </section>
  );
}
