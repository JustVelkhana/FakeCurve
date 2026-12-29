import type { UiStrings } from './i18n.ts';

interface CodePanelProps {
  code: string;
  t: UiStrings;
  copied: boolean;
  onCopy: () => void;
  onDownload: () => void;
}

export function CodePanel({ code, t, copied, onCopy, onDownload }: CodePanelProps) {
  return (
    <section className="space-y-2.5" data-testid="code-panel">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-900">{t.sectionCode}</h2>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onCopy}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            {copied ? t.copied : t.copyPy}
          </button>
          <button
            type="button"
            onClick={onDownload}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            {t.downloadPy}
          </button>
        </div>
      </div>

      <pre className="max-h-96 overflow-auto rounded-xl border border-slate-200 bg-slate-950 p-4 text-xs leading-relaxed text-slate-100">
        <code>{code}</code>
      </pre>
    </section>
  );
}
