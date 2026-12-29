import { useCallback, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { ALL_GENERATORS, GENERATOR_LABELS, type GeneratorId } from '../prng/index.ts';
import { generateMarkdownReport } from '../forensics/codegen.ts';
import { runForensicScan, type ScanProgress } from '../forensics/pipeline.ts';
import type { FullScanReport, ScanOptions } from '../forensics/types.ts';
import { CodePanel } from './CodePanel.tsx';
import { CurveCard } from './CurveCard.tsx';
import { STRINGS, stageLabel, type Lang } from './i18n.ts';
import { ReusePanel } from './ReusePanel.tsx';
import { VerdictBanner } from './VerdictBanner.tsx';

export interface AppProps {
  runScan?: typeof runForensicScan;
}

export function parsePageRange(raw: string): number[] | undefined | null {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const pages = new Set<number>();
  const parts = trimmed.split(/[,，\s]+/).filter(Boolean);
  for (const part of parts) {
    const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(part);
    if (rangeMatch) {
      const a = Number(rangeMatch[1]);
      const b = Number(rangeMatch[2]);
      if (a < 1 || b < 1 || a > b || b - a > 500) return null;
      for (let p = a; p <= b; p++) pages.add(p);
    } else if (/^\d+$/.test(part)) {
      const p = Number(part);
      if (p < 1) return null;
      pages.add(p);
    } else {
      return null;
    }
  }
  return Array.from(pages).sort((a, b) => a - b);
}

function downloadBlob(content: string, filename: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function App({ runScan = runForensicScan }: AppProps) {
  const [lang, setLang] = useState<Lang>('zh');
  const [file, setFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  // Advanced options (collapsed by default)
  const [pagesInput, setPagesInput] = useState('');
  const [mode, setMode] = useState<'fast' | 'deep'>('fast');
  const [fftArbitraryOffset, setFftArbitraryOffset] = useState(false);
  const [blindLogScan, setBlindLogScan] = useState(false);
  const [generators, setGenerators] = useState<GeneratorId[]>([...ALL_GENERATORS]);

  // Runtime state
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState<ScanProgress | null>(null);
  const [report, setReport] = useState<FullScanReport | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Result section toggles (all collapsed by default to avoid flooding the page on large PDFs)
  const PAGE_SIZE = 20;
  const [showConfirmed, setShowConfirmed] = useState(false);
  const [showSuspicious, setShowSuspicious] = useState(false);
  const [showReuse, setShowReuse] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const [showAllCurves, setShowAllCurves] = useState(false);
  const [confirmedLimit, setConfirmedLimit] = useState(PAGE_SIZE);
  const [suspiciousLimit, setSuspiciousLimit] = useState(PAGE_SIZE);

  const resetResultToggles = useCallback(() => {
    setShowConfirmed(false);
    setShowSuspicious(false);
    setShowReuse(false);
    setShowCode(false);
    setShowAllCurves(false);
    setConfirmedLimit(PAGE_SIZE);
    setSuspiciousLimit(PAGE_SIZE);
  }, []);

  const abortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const t = STRINGS[lang];

  const cancelActiveScan = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, []);

  const selectFile = useCallback(
    (next: File | null) => {
      cancelActiveScan();
      setScanning(false);
      setProgress(null);
      setErrorMsg(null);
      setReport(null);
      resetResultToggles();
      setFile(next);
    },
    [cancelActiveScan, resetResultToggles]
  );

  const onFileChange = (ev: ChangeEvent<HTMLInputElement>) => {
    const f = ev.target.files?.[0] ?? null;
    if (f) selectFile(f);
  };

  const onDrop = (ev: DragEvent<HTMLDivElement>) => {
    ev.preventDefault();
    setIsDragging(false);
    const f = ev.dataTransfer.files?.[0] ?? null;
    if (f) selectFile(f);
  };

  const toggleGenerator = (g: GeneratorId) => {
    setGenerators((prev) =>
      prev.includes(g) ? prev.filter((x) => x !== g) : [...prev, g]
    );
  };

  const handleScan = async () => {
    if (!file) {
      setErrorMsg(t.errorNoPdf);
      return;
    }
    const parsedPages = parsePageRange(pagesInput);
    if (parsedPages === null) {
      setErrorMsg(t.errorInvalidPages);
      return;
    }
    if (generators.length === 0) {
      setErrorMsg(t.errorNoGenerators);
      return;
    }

    cancelActiveScan();
    const ac = new AbortController();
    abortRef.current = ac;

    setErrorMsg(null);
    setReport(null);
    resetResultToggles();
    setScanning(true);
    setProgress({ stage: 'extracting', percent: 1, messageKey: 'stage_extracting', elapsedMs: 0 });

    const options: ScanOptions = {
      pages: parsedPages,
      mode,
      generators,
      fftArbitraryOffset,
      blindLogScan,
    };

    try {
      const buf = await file.arrayBuffer();
      if (ac.signal.aborted) return;
      const bytes = new Uint8Array(buf);
      const res = await runScan(bytes, file.name, options, (p) => {
        if (!ac.signal.aborted) setProgress(p);
      }, ac.signal);
      if (!ac.signal.aborted) {
        setReport(res);
      }
    } catch (err) {
      const isAbort =
        ac.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError') ||
        (err instanceof Error && err.name === 'AbortError');
      if (!isAbort) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (abortRef.current === ac) {
        abortRef.current = null;
        setScanning(false);
      }
    }
  };

  const handleCopyPy = async () => {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(report.minimalPythonCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API unavailable in restricted contexts; ignore silently
    }
  };

  const handleDownloadPy = () => {
    if (!report) return;
    const base = report.filename.replace(/\.pdf$/i, '') || 'fakecurve';
    downloadBlob(report.minimalPythonCode, `${base}_repro.py`, 'text/x-python;charset=utf-8');
  };

  const handleDownloadMd = () => {
    if (!report) return;
    const md = generateMarkdownReport(report, lang);
    const base = report.filename.replace(/\.pdf$/i, '') || 'fakecurve';
    downloadBlob(md, `${base}_fakecurve_report.md`, 'text/markdown;charset=utf-8');
  };

  const confirmedCurves = report
    ? report.curves.filter((c) => c.verdict === 'confirmed_synthetic')
    : [];
  const suspiciousCurves = report
    ? report.curves.filter((c) => c.verdict === 'suspicious_stream')
    : [];
  const hasFlagged = confirmedCurves.length + suspiciousCurves.length > 0;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
        {/* Ultra-minimalist header */}
        <header className="flex items-center justify-between gap-4 pb-6 border-b border-slate-200">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-slate-900">FakeCurve</h1>
            <p className="mt-0.5 text-xs text-slate-500">{t.subtitle}</p>
          </div>
          <div className="flex items-center gap-3">
            <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setLang('zh')}
                className={`rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                  lang === 'zh' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                中文
              </button>
              <button
                type="button"
                onClick={() => setLang('en')}
                className={`rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                  lang === 'en' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                EN
              </button>
            </div>
            <a
              href="https://github.com/JustVelkhana/FakeCurve"
              target="_blank"
              rel="noreferrer"
              className="text-xs font-medium text-slate-500 hover:text-slate-900"
            >
              GitHub ↗
            </a>
          </div>
        </header>

        {/* Main upload & scan box */}
        <main className="mt-6 space-y-6">
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
            <div
              onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={onDrop}
              onClick={() => fileInputRef.current?.click()}
              className={`flex flex-col items-center justify-center rounded-lg border-2 border-dashed px-4 py-8 text-center transition cursor-pointer ${
                isDragging
                  ? 'border-slate-900 bg-slate-50'
                  : 'border-slate-200 hover:border-slate-400 hover:bg-slate-50/60'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,application/pdf"
                aria-label={t.fileInputLabel}
                onChange={onFileChange}
                className="sr-only"
              />
              {file ? (
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-slate-900">{file.name}</div>
                  <div className="text-xs text-slate-500">
                    {(file.size / 1024).toFixed(1)} KB ·{' '}
                    <span className="underline">{t.changeFile}</span>
                  </div>
                </div>
              ) : (
                <div className="space-y-1">
                  <div className="text-sm font-medium text-slate-800">{t.dropTitle}</div>
                  <div className="text-xs text-slate-500">{t.dropHint}</div>
                </div>
              )}
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
              {scanning && (
                <button
                  type="button"
                  onClick={cancelActiveScan}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  {t.cancelBtn}
                </button>
              )}
              <button
                type="button"
                disabled={!file || scanning}
                onClick={handleScan}
                className="rounded-lg bg-slate-900 px-5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                {scanning ? t.scanningBtn : t.scanBtn}
              </button>
            </div>

            {/* Live progress bar */}
            {scanning && progress && (
              <div className="mt-4 space-y-1.5">
                <div className="flex items-center justify-between text-xs text-slate-600">
                  <span>
                    {stageLabel(progress.messageKey, t)}
                    {progress.detail ? ` (${progress.detail})` : ''}
                  </span>
                  <span className="font-mono">{progress.percent}%</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full bg-slate-900 transition-all duration-150"
                    style={{ width: `${progress.percent}%` }}
                  />
                </div>
              </div>
            )}

            {/* Collapsed advanced options */}
            <details className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-600">
              <summary className="cursor-pointer select-none font-medium text-slate-500 hover:text-slate-800">
                {t.advancedOptions}
              </summary>
              <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-[11px] font-medium text-slate-600">
                    {t.pagesLabel}
                  </label>
                  <input
                    type="text"
                    value={pagesInput}
                    onChange={(e) => setPagesInput(e.target.value)}
                    placeholder={t.pagesPlaceholder}
                    className="mt-1 w-full rounded-md border border-slate-200 px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-500 focus:outline-none"
                  />
                </div>

                <div>
                  <span className="block text-[11px] font-medium text-slate-600">{t.modeLabel}</span>
                  <div className="mt-1 flex gap-2">
                    <button
                      type="button"
                      onClick={() => setMode('fast')}
                      className={`flex-1 rounded-md border px-2.5 py-1.5 text-[11px] font-medium cursor-pointer ${
                        mode === 'fast'
                          ? 'border-slate-900 bg-slate-900 text-white'
                          : 'border-slate-200 bg-white text-slate-700'
                      }`}
                    >
                      {t.modeFast}
                    </button>
                    <button
                      type="button"
                      onClick={() => setMode('deep')}
                      className={`flex-1 rounded-md border px-2.5 py-1.5 text-[11px] font-medium cursor-pointer ${
                        mode === 'deep'
                          ? 'border-slate-900 bg-slate-900 text-white'
                          : 'border-slate-200 bg-white text-slate-700'
                      }`}
                    >
                      {t.modeDeep}
                    </button>
                  </div>
                </div>

                <div className="sm:col-span-2 space-y-2">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={fftArbitraryOffset}
                      onChange={(e) => setFftArbitraryOffset(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    <span>{t.fftLabel}</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={blindLogScan}
                      onChange={(e) => setBlindLogScan(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    <span>{t.blindLogLabel}</span>
                  </label>
                </div>

                <div className="sm:col-span-2">
                  <span className="block text-[11px] font-medium text-slate-600 mb-1.5">
                    {t.generatorsLabel}
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {ALL_GENERATORS.map((g) => {
                      const active = generators.includes(g);
                      return (
                        <label
                          key={g}
                          className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] cursor-pointer ${
                            active
                              ? 'border-slate-800 bg-slate-50 text-slate-900'
                              : 'border-slate-200 text-slate-400'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={active}
                            onChange={() => toggleGenerator(g)}
                            className="rounded border-slate-300"
                          />
                          <span className="font-mono">{GENERATOR_LABELS[g].name}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              </div>
            </details>
          </section>

          {/* Error banner */}
          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-900"
            >
              <span className="font-semibold">{t.errorTitle}: </span>
              {errorMsg}
            </div>
          )}

          {/* Scan report */}
          {report && (
            <div className="space-y-5">
              <VerdictBanner
                report={report}
                t={t}
                copied={copied}
                onCopyPy={handleCopyPy}
                onDownloadPy={handleDownloadPy}
                onDownloadMd={handleDownloadMd}
              />

              {/* Result section toggle switches */}
              {(hasFlagged || report.reuseMatches.length > 0 || report.curves.length > 0) && (
                <div
                  data-testid="result-toggles"
                  className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3"
                >
                  <span className="mr-1 text-xs text-slate-500">{t.toggleBarLabel}:</span>
                  {confirmedCurves.length > 0 && (
                    <button
                      type="button"
                      aria-pressed={showConfirmed}
                      onClick={() => setShowConfirmed((v) => !v)}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition cursor-pointer ${
                        showConfirmed
                          ? 'border-rose-600 bg-rose-600 text-white'
                          : 'border-rose-200 bg-rose-50/70 text-rose-800 hover:bg-rose-100'
                      }`}
                    >
                      <span>{t.toggleConfirmed}</span>
                      <span className="font-mono text-[11px] opacity-85">{confirmedCurves.length}</span>
                    </button>
                  )}
                  {suspiciousCurves.length > 0 && (
                    <button
                      type="button"
                      aria-pressed={showSuspicious}
                      onClick={() => setShowSuspicious((v) => !v)}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition cursor-pointer ${
                        showSuspicious
                          ? 'border-amber-600 bg-amber-600 text-white'
                          : 'border-amber-200 bg-amber-50/70 text-amber-800 hover:bg-amber-100'
                      }`}
                    >
                      <span>{t.toggleSuspicious}</span>
                      <span className="font-mono text-[11px] opacity-85">{suspiciousCurves.length}</span>
                    </button>
                  )}
                  {report.reuseMatches.length > 0 && (
                    <button
                      type="button"
                      aria-pressed={showReuse}
                      onClick={() => setShowReuse((v) => !v)}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition cursor-pointer ${
                        showReuse
                          ? 'border-amber-600 bg-amber-600 text-white'
                          : 'border-amber-200 bg-amber-50/70 text-amber-800 hover:bg-amber-100'
                      }`}
                    >
                      <span>{t.toggleReuse}</span>
                      <span className="font-mono text-[11px] opacity-85">{report.reuseMatches.length}</span>
                    </button>
                  )}
                  {hasFlagged && (
                    <button
                      type="button"
                      aria-pressed={showCode}
                      onClick={() => setShowCode((v) => !v)}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition cursor-pointer ${
                        showCode
                          ? 'border-slate-900 bg-slate-900 text-white'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <span>{t.toggleCode}</span>
                    </button>
                  )}
                  {report.curves.length > 0 && (
                    <button
                      type="button"
                      aria-pressed={showAllCurves}
                      onClick={() => setShowAllCurves((v) => !v)}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition cursor-pointer ${
                        showAllCurves
                          ? 'border-slate-900 bg-slate-900 text-white'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <span>{t.toggleAllCurves}</span>
                      <span className="font-mono text-[11px] opacity-85">{report.curves.length}</span>
                    </button>
                  )}
                </div>
              )}

              {showConfirmed && confirmedCurves.length > 0 && (
                <section className="space-y-3">
                  <h2 className="text-sm font-semibold text-slate-900">
                    {t.sectionConfirmed} ({confirmedCurves.length})
                  </h2>
                  <div className="space-y-3">
                    {confirmedCurves.slice(0, confirmedLimit).map((item) => (
                      <CurveCard key={item.curve.id} item={item} t={t} />
                    ))}
                  </div>
                  {confirmedCurves.length > confirmedLimit && (
                    <div className="flex items-center justify-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setConfirmedLimit((n) => n + PAGE_SIZE)}
                        className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        {t.showMore(confirmedCurves.length - confirmedLimit)}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmedLimit(confirmedCurves.length)}
                        className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
                      >
                        {t.showAll}
                      </button>
                    </div>
                  )}
                </section>
              )}

              {showSuspicious && suspiciousCurves.length > 0 && (
                <section className="space-y-3">
                  <h2 className="text-sm font-semibold text-slate-900">
                    {t.sectionSuspicious} ({suspiciousCurves.length})
                  </h2>
                  <div className="space-y-3">
                    {suspiciousCurves.slice(0, suspiciousLimit).map((item) => (
                      <CurveCard key={item.curve.id} item={item} t={t} />
                    ))}
                  </div>
                  {suspiciousCurves.length > suspiciousLimit && (
                    <div className="flex items-center justify-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setSuspiciousLimit((n) => n + PAGE_SIZE)}
                        className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        {t.showMore(suspiciousCurves.length - suspiciousLimit)}
                      </button>
                      <button
                        type="button"
                        onClick={() => setSuspiciousLimit(suspiciousCurves.length)}
                        className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
                      >
                        {t.showAll}
                      </button>
                    </div>
                  )}
                </section>
              )}

              {showReuse && (
                <ReusePanel
                  matches={report.reuseMatches}
                  curves={report.extraction.curves}
                  t={t}
                />
              )}

              {showCode && hasFlagged && (
                <CodePanel
                  code={report.minimalPythonCode}
                  t={t}
                  copied={copied}
                  onCopy={handleCopyPy}
                  onDownload={handleDownloadPy}
                />
              )}

              {showAllCurves && report.curves.length > 0 && (
                <section className="rounded-xl border border-slate-200 bg-white p-4 text-xs">
                  <h2 className="font-semibold text-slate-900">
                    {t.sectionAllCurves(report.curves.length)}
                  </h2>
                  <div className="mt-3 overflow-x-auto">
                    <table className="w-full text-left font-mono text-[11px]">
                      <thead className="border-b border-slate-200 text-slate-500">
                        <tr>
                          <th className="py-1.5 pr-3">Curve</th>
                          <th className="py-1.5 pr-3">N</th>
                          <th className="py-1.5 pr-3">Verdict</th>
                          <th className="py-1.5 pr-3">Best Seed</th>
                          <th className="py-1.5">r_detrend</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {report.curves.map((item) => (
                          <tr key={item.curve.id}>
                            <td className="py-1.5 pr-3 font-sans text-slate-900">{item.curve.label}</td>
                            <td className="py-1.5 pr-3">{item.curve.nVerts}/{item.curve.gridLength}</td>
                            <td className="py-1.5 pr-3">
                              {item.verdict === 'confirmed_synthetic'
                                ? t.badgeConfirmed
                                : item.verdict === 'suspicious_stream'
                                  ? t.badgeSuspicious
                                  : t.badgeNoHit}
                            </td>
                            <td className="py-1.5 pr-3">
                              {item.bestHit ? `${item.bestHit.generator}:${item.bestHit.seed}` : '—'}
                            </td>
                            <td className="py-1.5">
                              {item.fit ? item.fit.rDetrend.toFixed(4) : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
