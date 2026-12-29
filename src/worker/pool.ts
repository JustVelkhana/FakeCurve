import type { GeneratorId } from '../prng/index.ts';
import type { SeedCandidateHit } from '../forensics/seedScanner.ts';
import {
  runShardBatch,
  type WorkerCurvePayload,
  type WorkerShardRequest,
  type WorkerShardResponse,
} from './scan.worker.ts';

export interface PoolScanResult {
  hitsByCurve: Record<string, SeedCandidateHit[]>;
  trialsByCurve: Record<string, number>;
}

function mergeHits(target: SeedCandidateHit[], incoming: SeedCandidateHit[]): SeedCandidateHit[] {
  const all = [...target];
  for (const hit of incoming) {
    const idx = all.findIndex(
      (h) =>
        h.generator === hit.generator &&
        h.seed === hit.seed &&
        h.offset === hit.offset &&
        h.filter === hit.filter
    );
    if (idx >= 0) {
      if (Math.abs(hit.r) > Math.abs(all[idx].r)) all[idx] = hit;
    } else {
      all.push(hit);
    }
  }
  all.sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
  return all.slice(0, 12);
}

/**
 * Distribute PRNG seed scanning across browser Web Workers (with automatic
 * in-process fallback for Node/Vitest) and instant AbortSignal cancellation.
 */
export async function runSeedScanPool(
  curves: WorkerCurvePayload[],
  seeds: number[],
  generators: GeneratorId[],
  options: { fftArbitraryOffset: boolean; maxBlocks?: number },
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

  // Split seeds into ~20–32 fine-grained shards so progress updates feel responsive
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
        shardId: si,
        curves,
        seeds: shards[si],
        generators,
        fftArbitraryOffset: options.fftArbitraryOffset,
        maxBlocks,
      });
      for (const c of curves) {
        hitsByCurve[c.id] = mergeHits(hitsByCurve[c.id], res.hitsByCurve[c.id] ?? []);
        trialsByCurve[c.id] += res.trialsByCurve[c.id] ?? 0;
      }
      completed += shards[si].length;
      onShardProgress?.(completed, seeds.length);
      // Yield microtask/macrotask so AbortSignal handlers can fire cleanly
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
      const req: WorkerShardRequest = {
        shardId: si,
        curves,
        seeds: shards[si],
        generators,
        fftArbitraryOffset: options.fftArbitraryOffset,
        maxBlocks,
      };
      worker.postMessage(req);
    };

    try {
      for (let wi = 0; wi < concurrency; wi++) {
        const w = new Worker(new URL('./scan.worker.ts', import.meta.url), { type: 'module' });
        workers.push(w);

        w.onmessage = (ev: MessageEvent<WorkerShardResponse>) => {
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
