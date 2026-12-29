import { extractPdfCurves } from '../pdf/extractor.ts';
import { invertLog10Norm } from '../pdf/axisDetector.ts';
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

  // Stage 3: Formula recovery & zero-leakage control-seed verification (78% -> 92%)
  const controlCount = options.mode === 'deep' ? 5000 : 1000;
  const analyzed: AnalyzedCurve[] = [];

  const rankVerdict = (v: AnalyzedCurve['verdict']) =>
    v === 'confirmed_synthetic' ? 2 : v === 'suspicious_stream' ? 1 : 0;

  const verifyCurveCandidates = async (
    curve: FullScanReport['extraction']['curves'][number],
    hits: Array<NonNullable<AnalyzedCurve['bestHit']>>,
    trials: number
  ): Promise<AnalyzedCurve> => {
    let bestAnalyzed: AnalyzedCurve = { curve, verdict: 'no_hit' };

    // Verify top 2 raw/cumsum hits + top 1 smoothed (MA/EMA) hit so neither family masks the other
    const rawCands = hits.filter((h) => h.filter === 'raw' || h.filter === 'cumsum').slice(0, 2);
    const smoothCands = hits.filter((h) => h.filter !== 'raw' && h.filter !== 'cumsum').slice(0, 1);
    const toCheck = [...rawCands, ...smoothCands];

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

      const curRank = rankVerdict(verification.verdict);
      const bestRank = rankVerdict(bestAnalyzed.verdict);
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
    return bestAnalyzed;
  };

  for (let i = 0; i < extraction.curves.length; i++) {
    if (signal?.aborted) {
      throw new DOMException('Scan cancelled', 'AbortError');
    }
    const curve = extraction.curves[i];
    const hits = scanRes.hitsByCurve[curve.id] ?? [];
    const trials = scanRes.trialsByCurve[curve.id] ?? 1;
    analyzed.push(await verifyCurveCandidates(curve, hits, trials));
    emit(
      'verifying',
      78 + ((i + 1) / Math.max(extraction.curves.length, 1)) * 12,
      'stage_verifying',
      `${i + 1}/${extraction.curves.length}`
    );
    await new Promise((r) => setTimeout(r, 0));
  }

  // Stage 3b: Seed-Broadcast Follow-up (90% -> 94%)
  // When any (generator, seed) is already flagged on the document, quickly scan remaining
  // unflagged curves across deeper consecutive block offsets (up to 32 blocks, raw + smoothed)
  // while adding the exact extra trial count to Bonferroni correction.
  const flaggedSeedPairs = new Map<string, { generator: NonNullable<AnalyzedCurve['bestHit']>['generator']; seed: number }>();
  for (const item of analyzed) {
    if (item.verdict !== 'no_hit' && item.bestHit) {
      const key = `${item.bestHit.generator}:${item.bestHit.seed}`;
      if (!flaggedSeedPairs.has(key)) {
        flaggedSeedPairs.set(key, { generator: item.bestHit.generator, seed: item.bestHit.seed });
      }
    }
  }
  const unflaggedIndices = analyzed
    .map((item, idx) => (item.verdict === 'no_hit' && item.curve.nVerts >= 25 ? idx : -1))
    .filter((idx) => idx >= 0);

  if (flaggedSeedPairs.size > 0 && unflaggedIndices.length > 0 && !signal?.aborted) {
    const remainingPayloads = unflaggedIndices.map((idx) => ({
      id: analyzed[idx].curve.id,
      yNorm: analyzed[idx].curve.yNorm,
      presentMask: analyzed[idx].curve.presentMask,
    }));

    const byGen = new Map<NonNullable<AnalyzedCurve['bestHit']>['generator'], number[]>();
    for (const pair of flaggedSeedPairs.values()) {
      const arr = byGen.get(pair.generator) ?? [];
      arr.push(pair.seed);
      byGen.set(pair.generator, arr);
    }

    const broadcastHits: Record<string, Array<NonNullable<AnalyzedCurve['bestHit']>>> = {};
    const broadcastTrials: Record<string, number> = {};
    for (const [gen, seedArr] of byGen.entries()) {
      if (signal?.aborted) throw new DOMException('Scan cancelled', 'AbortError');
      const bRes = await runSeedScanPool(
        remainingPayloads,
        seedArr,
        [gen],
        { fftArbitraryOffset: options.fftArbitraryOffset, maxBlocks: 32, smoothBlocks: 32 },
        undefined,
        signal
      );
      for (const p of remainingPayloads) {
        broadcastHits[p.id] = [...(broadcastHits[p.id] ?? []), ...(bRes.hitsByCurve[p.id] ?? [])];
        broadcastTrials[p.id] = (broadcastTrials[p.id] ?? 0) + (bRes.trialsByCurve[p.id] ?? 0);
      }
    }

    for (const idx of unflaggedIndices) {
      if (signal?.aborted) throw new DOMException('Scan cancelled', 'AbortError');
      const curve = analyzed[idx].curve;
      const bHits = (broadcastHits[curve.id] ?? []).sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
      if (bHits.length === 0) continue;
      const totalTrials = (scanRes.trialsByCurve[curve.id] ?? 1) + (broadcastTrials[curve.id] ?? 0);
      const rechecked = await verifyCurveCandidates(curve, bHits, totalTrials);
      if (rechecked.verdict !== 'no_hit') {
        analyzed[idx] = rechecked;
      }
    }
    emit('verifying', 94, 'stage_verifying');
  }

  // Stage 3c: Opt-in Blind Log-Axis Scan for tickless plots (only when options.blindLogScan is enabled)
  if (options.blindLogScan && !signal?.aborted) {
    const blindIndices = analyzed
      .map((item, idx) =>
        item.verdict === 'no_hit' &&
        item.curve.nVerts >= 25 &&
        item.curve.yScale !== 'log10' &&
        !item.curve.calibratedAxes
          ? idx
          : -1
      )
      .filter((idx) => idx >= 0);

    if (blindIndices.length > 0) {
      const blindDecades = [2, 4, 6];
      const blindPayloads: Array<{
        id: string;
        origIdx: number;
        decades: number;
        yNorm: Float64Array;
        presentMask: Uint8Array;
      }> = [];
      for (const idx of blindIndices) {
        const c = analyzed[idx].curve;
        for (const dec of blindDecades) {
          blindPayloads.push({
            id: `${c.id}__log${dec}`,
            origIdx: idx,
            decades: dec,
            yNorm: invertLog10Norm(c.yNorm, 0, dec),
            presentMask: c.presentMask,
          });
        }
      }

      const blindRes = await runSeedScanPool(
        blindPayloads.map((p) => ({ id: p.id, yNorm: p.yNorm, presentMask: p.presentMask })),
        seeds,
        options.generators,
        { fftArbitraryOffset: options.fftArbitraryOffset },
        undefined,
        signal
      );

      for (const idx of blindIndices) {
        if (signal?.aborted) throw new DOMException('Scan cancelled', 'AbortError');
        const c = analyzed[idx].curve;
        // Sum trials across linear scan + all 3 blind log spans for strict Bonferroni honesty
        let extraTrials = 0;
        for (const dec of blindDecades) {
          extraTrials += blindRes.trialsByCurve[`${c.id}__log${dec}`] ?? 0;
        }
        const totalTrials = (scanRes.trialsByCurve[c.id] ?? 1) + extraTrials;

        let bestLogAnalyzed: AnalyzedCurve | null = null;
        for (const dec of blindDecades) {
          const pid = `${c.id}__log${dec}`;
          const hits = blindRes.hitsByCurve[pid] ?? [];
          if (hits.length === 0) continue;
          const payload = blindPayloads.find((p) => p.id === pid)!;
          const logCurve = { ...c, yNorm: payload.yNorm, yScale: 'log10' as const, logDecades: dec };
          const res = await verifyCurveCandidates(logCurve, hits, totalTrials);
          if (
            res.verdict !== 'no_hit' &&
            (!bestLogAnalyzed ||
              rankVerdict(res.verdict) > rankVerdict(bestLogAnalyzed.verdict) ||
              (rankVerdict(res.verdict) === rankVerdict(bestLogAnalyzed.verdict) &&
                Math.abs(res.fit?.rDetrend ?? 0) > Math.abs(bestLogAnalyzed.fit?.rDetrend ?? 0)))
          ) {
            bestLogAnalyzed = res;
          }
          if (bestLogAnalyzed?.verdict === 'confirmed_synthetic') break;
        }
        if (bestLogAnalyzed) {
          analyzed[idx] = bestLogAnalyzed;
        }
      }
    }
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
