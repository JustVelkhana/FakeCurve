/// <reference lib="webworker" />
import type { GeneratorId } from '../prng/index.ts';
import {
  scanSeedShardBatch,
  type BatchCurveInput,
  type SeedCandidateHit,
} from '../forensics/seedScanner.ts';
import type { FittedFormula } from '../forensics/formulaFitter.ts';
import { verifyHitWithControls, type ControlVerification } from '../forensics/controlCheck.ts';

export type WorkerCurvePayload = BatchCurveInput;

export interface WorkerScanRequest {
  type: 'scan';
  shardId: number;
  curves: WorkerCurvePayload[];
  seeds: number[];
  generators: GeneratorId[];
  fftArbitraryOffset: boolean;
  maxBlocks: number;
  smoothBlocks?: number;
}

export interface WorkerVerifyRequest {
  type: 'verify';
  jobId: number;
  y: Float64Array;
  mask: Uint8Array;
  hit: SeedCandidateHit;
  fit: FittedFormula;
  trialsEvaluated: number;
  controlCount: number;
}

export type WorkerRequest = WorkerScanRequest | WorkerVerifyRequest;

export interface WorkerScanResponse {
  type: 'scan';
  shardId: number;
  hitsByCurve: Record<string, SeedCandidateHit[]>;
  trialsByCurve: Record<string, number>;
}

export interface WorkerVerifyResponse {
  type: 'verify';
  jobId: number;
  verification: ControlVerification;
}

export type WorkerResponse = WorkerScanResponse | WorkerVerifyResponse;

export function runShardBatch(req: WorkerScanRequest): WorkerScanResponse {
  const res = scanSeedShardBatch(req.curves, req.seeds, req.generators, {
    fftArbitraryOffset: req.fftArbitraryOffset,
    maxBlocks: req.maxBlocks,
    smoothBlocks: req.smoothBlocks,
  });
  return {
    type: 'scan',
    shardId: req.shardId,
    hitsByCurve: res.hitsByCurve,
    trialsByCurve: res.trialsByCurve,
  };
}

// Web Worker message hook (active only inside a real Worker global scope)
if (
  typeof self !== 'undefined' &&
  typeof (self as unknown as DedicatedWorkerGlobalScope).postMessage === 'function' &&
  typeof window === 'undefined'
) {
  const ctx = self as unknown as DedicatedWorkerGlobalScope;
  ctx.onmessage = (ev: MessageEvent<WorkerRequest>) => {
    const msg = ev.data;
    if (msg.type === 'verify') {
      const verification = verifyHitWithControls(
        msg.y,
        msg.mask,
        msg.hit,
        msg.fit,
        msg.trialsEvaluated,
        msg.controlCount
      );
      const resp: WorkerVerifyResponse = {
        type: 'verify',
        jobId: msg.jobId,
        verification,
      };
      ctx.postMessage(resp);
      return;
    }
    ctx.postMessage(runShardBatch(msg));
  };
}
