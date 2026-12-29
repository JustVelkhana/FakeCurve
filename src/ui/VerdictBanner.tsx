import type { FullScanReport } from '../forensics/types.ts';
import type { UiStrings } from './i18n.ts';

interface VerdictBannerProps {
  report: FullScanReport;
  t: UiStrings;
  copied: boolean;
  onCopyPy: () => void;
  onDownloadPy: () => void;
  onDownloadMd: () => void;
}

export function VerdictBanner({
  report,
  t,
  copied,
  onCopyPy,
  onDownloadPy,
  onDownloadMd,
}: VerdictBannerProps) {
  const confirmed = report.curves.filter((c) => c.verdict === 'confirmed_synthetic').length;
  const suspicious = report.curves.filter((c) => c.verdict === 'suspicious_stream').length;
  const hasFlagged = confirmed + suspicious > 0;

  const tone =
    report.overallVerdict === 'confirmed_synthetic'
      ? {
          wrap: 'border-rose-200 bg-rose-50/70',
          title: 'text-rose-900',
          dot: 'bg-rose-600',
          label: t.verdictConfirmed,
        }
      : report.overallVerdict === 'suspicious'
        ? {
            wrap: 'border-amber-200 bg-amber-50/70',
            title: 'text-amber-900',
            dot: 'bg-amber-500',
            label: t.verdictSuspicious,
          }
        : {
            wrap: 'border-emerald-200 bg-emerald-50/70',
            title: 'text-emerald-900',
            dot: 'bg-emerald-600',
            label: t.verdictNoHit,
          };

  return (
    <section className="space-y-3" data-testid="verdict-banner">
      <div className={`rounded-xl border p-5 ${tone.wrap}`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className={`inline-block h-2.5 w-2.5 rounded-full ${tone.dot}`} />
            <h2 className={`text-base font-semibold ${tone.title}`}>{tone.label}</h2>
          </div>

          <div className="flex flex-wrap gap-2">
            {hasFlagged && (
              <>
                <button
                  type="button"
                  onClick={onCopyPy}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  {copied ? t.copied : t.copyPy}
                </button>
                <button
                  type="button"
                  onClick={onDownloadPy}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  {t.downloadPy}
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onDownloadMd}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              {t.downloadMd}
            </button>
          </div>
        </div>

        <dl className="mt-4 grid grid-cols-3 gap-3 sm:grid-cols-6">
          <div className="rounded-lg bg-white/80 px-3 py-2 border border-slate-200/70">
            <dt className="text-[11px] text-slate-500">{t.summaryPages}</dt>
            <dd className="text-sm font-semibold text-slate-900">
              {report.extraction.scannedPages.length}/{report.extraction.numPages}
            </dd>
          </div>
          <div className="rounded-lg bg-white/80 px-3 py-2 border border-slate-200/70">
            <dt className="text-[11px] text-slate-500">{t.summaryCurves}</dt>
            <dd className="text-sm font-semibold text-slate-900">{report.curves.length}</dd>
          </div>
          <div className="rounded-lg bg-white/80 px-3 py-2 border border-slate-200/70">
            <dt className="text-[11px] text-slate-500">{t.summaryConfirmed}</dt>
            <dd className={`text-sm font-semibold ${confirmed > 0 ? 'text-rose-700' : 'text-slate-900'}`}>
              {confirmed}
            </dd>
          </div>
          <div className="rounded-lg bg-white/80 px-3 py-2 border border-slate-200/70">
            <dt className="text-[11px] text-slate-500">{t.summarySuspicious}</dt>
            <dd className={`text-sm font-semibold ${suspicious > 0 ? 'text-amber-700' : 'text-slate-900'}`}>
              {suspicious}
            </dd>
          </div>
          <div className="rounded-lg bg-white/80 px-3 py-2 border border-slate-200/70">
            <dt className="text-[11px] text-slate-500">{t.summaryReuse}</dt>
            <dd className={`text-sm font-semibold ${report.reuseMatches.length > 0 ? 'text-amber-700' : 'text-slate-900'}`}>
              {report.reuseMatches.length}
            </dd>
          </div>
          <div className="rounded-lg bg-white/80 px-3 py-2 border border-slate-200/70">
            <dt className="text-[11px] text-slate-500">{t.summaryTime}</dt>
            <dd className="text-sm font-semibold text-slate-900">
              {(report.elapsedMs / 1000).toFixed(2)}s
            </dd>
          </div>
        </dl>
      </div>

      {(report.extraction.rasterOnlyPages.length > 0 ||
        report.extraction.rasterImagePages.length > 0) && (() => {
        const rasterOnly = report.extraction.rasterOnlyPages;
        const mixed = report.extraction.rasterImagePages
          .map((r) => r.page)
          .filter((p) => !rasterOnly.includes(p));
        return (
          <div
            data-testid="raster-warning"
            className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 space-y-1"
          >
            <span className="font-semibold">{t.rasterWarningTitle}: </span>
            {rasterOnly.length > 0 && <span>{t.rasterWarningBody(rasterOnly)} </span>}
            {mixed.length > 0 && <span>{t.mixedRasterWarningBody(mixed)}</span>}
          </div>
        );
      })()}
    </section>
  );
}
