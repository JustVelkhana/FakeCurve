import { extractPdfCurves } from '../pdf/extractor.ts';
import { buildSeedList } from '../prng/index.ts';
import { fitFormulaForHit } from './formulaFitter.ts';
import { detectCrossCurveReuse } from './crossCurve.ts';
import { generateMinimalPythonCode } from './codegen.ts';
import { runSeedScanPool, verifyHitWithControlsPool } from '../worker/pool.ts';
import type { AnalyzedCurve, FullScanReport, ScanOptions } from './types.ts';

export interface ScanProgress {
  stage: 'extracting' | 'scanning' | 'verifying' | 'cross_checking' | 'done';
  percent: number;
  messageKey: string;
  detail?: string;
  elapsedMs: number;
}

export async function runForensicScan(
  data: Uint8Array,
  filename: string,
  options: ScanOptions,
  onProgress?: (p: ScanProgress) => void,
  signal?: AbortSignal
): Promise<FullScanReport> {
  const t0 = performance.now();
  const emit = (
    stage: ScanProgress['stage'],
    percent: number,
    messageKey: string,
    detail?: string
  ) => {
    onProgress?.({
      stage,
      percent: Math.max(0, Math.min(100, Math.round(percent))),
      messageKey,
      detail,
      elapsedMs: Math.round(performance.now() - t0),
    });
  };

  if (signal?.aborted) {
    throw new DOMException('Scan cancelled', 'AbortError');
  }

  // Stage 1: Extract vector curves from PDF (0% -> 20%)
  emit('extracting', 2, 'stage_extracting');
  const extraction = await extractPdfCurves(data, {
    pages: options.pages,
    signal,
    onPageProgress: (done, total) => {
      emit('extracting', 2 + (done / Math.max(total, 1)) * 18, 'stage_extracting', `${done}/${total}`);
    },
  });

  if (signal?.aborted) {
    throw new DOMException('Scan cancelled', 'AbortError');
  }

  // Stage 2: Parallel PRNG seed scan across extracted curves (20% -> 78%)
  const seeds = buildSeedList(options.mode);
  const workerPayloads = extraction.curves.map((c) => ({
    id: c.id,
    yNorm: c.yNorm,
    presentMask: c.presentMask,
  }));

  emit('scanning', 20, 'stage_scanning', `0/${seeds.length}`);
  const scanRes = await runSeedScanPool(
    workerPayloads,
    seeds,
    options.generators,
    { fftArbitraryOffset: options.fftArbitraryOffset },
    (doneSeeds, totalSeeds) => {
      emit('scanning', 20 + (doneSeeds / Math.max(totalSeeds, 1)) * 58, 'stage_scanning', `${doneSeeds}/${totalSeeds}`);
    },
    signal
  );

  if (signal?.aborted) {
    throw new DOMException('Scan cancelled', 'AbortError');
  }

  // Stage 3: Formula recovery & zero-leakage control-seed verification (78% -> 94%)
  const controlCount = options.mode === 'deep' ? 5000 : 1000;
  const analyzed: AnalyzedCurve[] = [];

  for (let i = 0; i < extraction.curves.length; i++) {
    if (signal?.aborted) {
      throw new DOMException('Scan cancelled', 'AbortError');
    }
    const curve = extraction.curves[i];
    const hits = scanRes.hitsByCurve[curve.id] ?? [];
    const trials = scanRes.trialsByCurve[curve.id] ?? 1;

    let bestAnalyzed: AnalyzedCurve = { curve, verdict: 'no_hit' };

    // Evaluate top 2 candidate hits (in case a slightly better-fitting trend beats a noisy top-1 hit)
    const toCheck = hits.slice(0, 2);
    for (const hit of toCheck) {
      if (signal?.aborted) {
        throw new DOMException('Scan cancelled', 'AbortError');
      }
      const fit = fitFormulaForHit(curve.yNorm, curve.presentMask, hit, curve.axisBoxPt.heightPt);
      const verification = await verifyHitWithControlsPool(
        curve.yNorm,
        curve.presentMask,
        hit,
        fit,
        trials,
        controlCount,
        signal
      );

      const rank = (v: AnalyzedCurve['verdict']) =>
        v === 'confirmed_synthetic' ? 2 : v === 'suspicious_stream' ? 1 : 0;

      const curRank = rank(verification.verdict);
      const bestRank = rank(bestAnalyzed.verdict);
      if (
        curRank > bestRank ||
        (curRank === bestRank &&
          Math.abs(fit.rDetrend) > Math.abs(bestAnalyzed.fit?.rDetrend ?? -1))
      ) {
        bestAnalyzed = {
          curve,
          bestHit: hit,
          fit,
          verification,
          verdict: verification.verdict,
        };
      }
      if (bestAnalyzed.verdict === 'confirmed_synthetic') break;
    }

    analyzed.push(bestAnalyzed);
    emit(
      'verifying',
      78 + ((i + 1) / Math.max(extraction.curves.length, 1)) * 16,
      'stage_verifying',
      `${i + 1}/${extraction.curves.length}`
    );
    await new Promise((r) => setTimeout(r, 0));
  }

  // Stage 4: Cross-curve copy-paste / shift / affine reuse detection (94% -> 100%)
  emit('cross_checking', 95, 'stage_cross_checking');
  const reuseMatches = detectCrossCurveReuse(extraction.curves);

  const hasConfirmed = analyzed.some((a) => a.verdict === 'confirmed_synthetic');
  const hasSuspicious = analyzed.some((a) => a.verdict === 'suspicious_stream') || reuseMatches.length > 0;
  const overallVerdict: FullScanReport['overallVerdict'] = hasConfirmed
    ? 'confirmed_synthetic'
    : hasSuspicious
      ? 'suspicious'
      : 'no_hit';

  const minimalPythonCode = generateMinimalPythonCode(analyzed, filename);

  emit('done', 100, 'stage_done');

  return {
    filename,
    scannedAtIso: new Date().toISOString(),
    elapsedMs: Math.round(performance.now() - t0),
    options,
    extraction,
    curves: analyzed,
    reuseMatches,
    overallVerdict,
    minimalPythonCode,
  };
}
