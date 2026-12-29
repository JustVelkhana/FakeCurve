import type { GeneratorId } from '../prng/index.ts';
import type { SeedCandidateHit } from '../forensics/seedScanner.ts';
import type { FittedFormula } from '../forensics/formulaFitter.ts';
import { verifyHitWithControls, type ControlVerification } from '../forensics/controlCheck.ts';
import {
  runShardBatch,
  type WorkerCurvePayload,
  type WorkerScanRequest,
  type WorkerScanResponse,
  type WorkerVerifyRequest,
  type WorkerVerifyResponse,
} from './scan.worker.ts';

export interface PoolScanResult {
  hitsByCurve: Record<string, SeedCandidateHit[]>;
  trialsByCurve: Record<string, number>;
}

function mergeHits(target: SeedCandidateHit[], incoming: SeedCandidateHit[]): SeedCandidateHit[] {
  const dedup = (list: SeedCandidateHit[], limit: number): SeedCandidateHit[] => {
    const out: SeedCandidateHit[] = [];
    for (const hit of list) {
      const idx = out.findIndex(
        (h) =>
          h.generator === hit.generator &&
          h.seed === hit.seed &&
          h.offset === hit.offset &&
          h.filter === hit.filter
      );
      if (idx >= 0) {
        if (Math.abs(hit.r) > Math.abs(out[idx].r)) out[idx] = hit;
      } else {
        out.push(hit);
      }
    }
    out.sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
    return out.slice(0, limit);
  };

  const all = [...target, ...incoming];
  const rawBucket = dedup(
    all.filter((h) => h.filter === 'raw' || h.filter === 'cumsum'),
    8
  );
  const smoothBucket = dedup(
    all.filter((h) => h.filter !== 'raw' && h.filter !== 'cumsum'),
    4
  );
  return [...rawBucket, ...smoothBucket].sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
}

/**
 * Distribute PRNG seed scanning across browser Web Workers (with automatic
 * in-process fallback for Node/Vitest) and instant AbortSignal cancellation.
 */
export async function runSeedScanPool(
  curves: WorkerCurvePayload[],
  seeds: number[],
  generators: GeneratorId[],
  options: { fftArbitraryOffset: boolean; maxBlocks?: number; smoothBlocks?: number },
  onShardProgress?: (completedSeeds: number, totalSeeds: number) => void,
  signal?: AbortSignal
): Promise<PoolScanResult> {
  const hitsByCurve: Record<string, SeedCandidateHit[]> = {};
  const trialsByCurve: Record<string, number> = {};
  for (const c of curves) {
    hitsByCurve[c.id] = [];
    trialsByCurve[c.id] = 0;
  }

  if (curves.length === 0 || seeds.length === 0 || generators.length === 0) {
    return { hitsByCurve, trialsByCurve };
  }

  if (signal?.aborted) {
    throw new DOMException('Scan cancelled', 'AbortError');
  }

  const maxBlocks = options.maxBlocks ?? 6;
  const canUseWorkers = typeof Worker !== 'undefined' && typeof window !== 'undefined';

  // Split seeds into ~20–24 fine-grained shards so progress updates feel responsive
  const shardSize = Math.max(40, Math.ceil(seeds.length / 24));
  const shards: number[][] = [];
  for (let i = 0; i < seeds.length; i += shardSize) {
    shards.push(seeds.slice(i, i + shardSize));
  }

  // Node / Vitest synchronous fallback (yields between shards so AbortSignal cancels promptly!)
  if (!canUseWorkers) {
    let completed = 0;
    for (let si = 0; si < shards.length; si++) {
      if (signal?.aborted) {
        throw new DOMException('Scan cancelled', 'AbortError');
      }
      const res = runShardBatch({
        type: 'scan',
        shardId: si,
        curves,
        seeds: shards[si],
        generators,
        fftArbitraryOffset: options.fftArbitraryOffset,
        maxBlocks,
        smoothBlocks: options.smoothBlocks,
      });
      for (const c of curves) {
        hitsByCurve[c.id] = mergeHits(hitsByCurve[c.id], res.hitsByCurve[c.id] ?? []);
        trialsByCurve[c.id] += res.trialsByCurve[c.id] ?? 0;
      }
      completed += shards[si].length;
      onShardProgress?.(completed, seeds.length);
      await new Promise((r) => setTimeout(r, 0));
    }
    return { hitsByCurve, trialsByCurve };
  }

  // Browser Web Worker pool
  const concurrency = Math.min(Math.max(navigator.hardwareConcurrency || 4, 2), 8, shards.length);
  const workers: Worker[] = [];
  let nextShardIdx = 0;
  let completedShards = 0;
  let completedSeeds = 0;
  let settled = false;

  const terminateAll = () => {
    for (const w of workers) {
      try { w.terminate(); } catch { /* ignore */ }
    }
    workers.length = 0;
  };

  return new Promise<PoolScanResult>((resolve, reject) => {
    const onAbort = () => {
      if (settled) return;
      settled = true;
      terminateAll();
      reject(new DOMException('Scan cancelled', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const dispatchNext = (worker: Worker) => {
      if (settled || nextShardIdx >= shards.length) return;
      const si = nextShardIdx++;
      const req: WorkerScanRequest = {
        type: 'scan',
        shardId: si,
        curves,
        seeds: shards[si],
        generators,
        fftArbitraryOffset: options.fftArbitraryOffset,
        maxBlocks,
        smoothBlocks: options.smoothBlocks,
      };
      worker.postMessage(req);
    };

    try {
      for (let wi = 0; wi < concurrency; wi++) {
        const w = new Worker(new URL('./scan.worker.ts', import.meta.url), { type: 'module' });
        workers.push(w);

        w.onmessage = (ev: MessageEvent<WorkerScanResponse>) => {
          if (settled) return;
          const res = ev.data;
          for (const c of curves) {
            hitsByCurve[c.id] = mergeHits(hitsByCurve[c.id], res.hitsByCurve[c.id] ?? []);
            trialsByCurve[c.id] += res.trialsByCurve[c.id] ?? 0;
          }
          completedShards++;
          completedSeeds += shards[res.shardId].length;
          onShardProgress?.(completedSeeds, seeds.length);

          if (completedShards === shards.length) {
            settled = true;
            signal?.removeEventListener('abort', onAbort);
            terminateAll();
            resolve({ hitsByCurve, trialsByCurve });
          } else {
            dispatchNext(w);
          }
        };

        w.onerror = (err) => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener('abort', onAbort);
          terminateAll();
          reject(new Error(`Web Worker error: ${err.message || 'unknown error'}`));
        };

        dispatchNext(w);
      }
    } catch (err) {
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      terminateAll();
      reject(err);
    }
  });
}

let verifyJobSeq = 1;

/**
 * Offload control-seed verification to a dedicated Web Worker in the browser
 * so Deep Mode (5,000 controls) never freezes the UI thread and supports instant cancellation.
 */
export async function verifyHitWithControlsPool(
  y: Float64Array,
  mask: Uint8Array,
  hit: SeedCandidateHit,
  fit: FittedFormula,
  trialsEvaluated: number,
  controlCount: number,
  signal?: AbortSignal
): Promise<ControlVerification> {
  if (signal?.aborted) {
    throw new DOMException('Scan cancelled', 'AbortError');
  }

  const canUseWorkers = typeof Worker !== 'undefined' && typeof window !== 'undefined';
  if (!canUseWorkers) {
    return verifyHitWithControls(y, mask, hit, fit, trialsEvaluated, controlCount);
  }

  const jobId = verifyJobSeq++;
  let settled = false;
  const worker = new Worker(new URL('./scan.worker.ts', import.meta.url), { type: 'module' });

  const cleanup = () => {
    try { worker.terminate(); } catch { /* ignore */ }
  };

  return new Promise<ControlVerification>((resolve, reject) => {
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new DOMException('Scan cancelled', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    worker.onmessage = (ev: MessageEvent<WorkerVerifyResponse>) => {
      if (settled) return;
      if (ev.data?.type !== 'verify' || ev.data.jobId !== jobId) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      cleanup();
      resolve(ev.data.verification);
    };

    worker.onerror = (err) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      cleanup();
      reject(new Error(`Web Worker verification error: ${err.message || 'unknown error'}`));
    };

    const req: WorkerVerifyRequest = {
      type: 'verify',
      jobId,
      y,
      mask,
      hit,
      fit,
      trialsEvaluated,
      controlCount,
    };
    worker.postMessage(req);
  });
}
