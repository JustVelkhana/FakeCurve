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
  const [generators, setGenerators] = useState<GeneratorId[]>([...ALL_GENERATORS]);

  // Runtime state
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState<ScanProgress | null>(null);
  const [report, setReport] = useState<FullScanReport | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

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
      setFile(next);
    },
    [cancelActiveScan]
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
    setScanning(true);
    setProgress({ stage: 'extracting', percent: 1, messageKey: 'stage_extracting', elapsedMs: 0 });

    const options: ScanOptions = {
      pages: parsedPages,
      mode,
      generators,
      fftArbitraryOffset,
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

  const flaggedCurves = report
    ? report.curves.filter(
        (c) => c.verdict === 'confirmed_synthetic' || c.verdict === 'suspicious_stream'
      )
    : [];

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

            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-slate-500">{t.privacyNote}</p>
              <div className="flex items-center gap-2">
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

                <div className="sm:col-span-2">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={fftArbitraryOffset}
                      onChange={(e) => setFftArbitraryOffset(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    <span>{t.fftLabel}</span>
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
            <div className="space-y-6">
              <VerdictBanner
                report={report}
                t={t}
                copied={copied}
                onCopyPy={handleCopyPy}
                onDownloadPy={handleDownloadPy}
                onDownloadMd={handleDownloadMd}
              />

              {flaggedCurves.length > 0 && (
                <section className="space-y-3">
                  <h2 className="text-sm font-semibold text-slate-900">{t.sectionFlagged}</h2>
                  <div className="space-y-3">
                    {flaggedCurves.map((item) => (
                      <CurveCard key={item.curve.id} item={item} t={t} />
                    ))}
                  </div>
                </section>
              )}

              <ReusePanel
                matches={report.reuseMatches}
                curves={report.extraction.curves}
                t={t}
              />

              {flaggedCurves.length > 0 && (
                <CodePanel
                  code={report.minimalPythonCode}
                  t={t}
                  copied={copied}
                  onCopy={handleCopyPy}
                  onDownload={handleDownloadPy}
                />
              )}

              {report.curves.length > 0 && (
                <details className="rounded-xl border border-slate-200 bg-white p-4 text-xs">
                  <summary className="cursor-pointer font-medium text-slate-700">
                    {t.sectionAllCurves(report.curves.length)}
                  </summary>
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
                </details>
              )}
            </div>
          )}

          {/* Always-visible concise Disclaimer */}
          <footer className="rounded-xl border border-slate-200 bg-white/70 p-4 text-xs leading-relaxed text-slate-600">
            <div className="font-semibold text-slate-800">{t.disclaimerTitle}</div>
            <p className="mt-1">{t.disclaimerBody}</p>
            <p className="mt-2 text-[11px] text-slate-400">{t.footerCredit}</p>
          </footer>
        </main>
      </div>
    </div>
  );
}
