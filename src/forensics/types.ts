import type { ExtractedCurve, PdfExtractionResult } from '../pdf/types.ts';
import type { GeneratorId } from '../prng/index.ts';
import type { ControlVerification, VerdictLevel } from './controlCheck.ts';
import type { FittedFormula } from './formulaFitter.ts';
import type { SeedCandidateHit } from './seedScanner.ts';

export interface ScanOptions {
  pages?: number[];
  mode: 'fast' | 'deep';
  generators: GeneratorId[];
  fftArbitraryOffset: boolean;
  blindLogScan?: boolean;
}

export interface CrossCurveMatch {
  curveAId: string;
  curveBId: string;
  pageA: number;
  pageB: number;
  labelA: string;
  labelB: string;
  relation: 'identical' | 'vertical_shift' | 'affine_rescale';
  shift: number;
  scale: number;
  maxDiffAfterTransform: number;
  rmsAfterTransform: number;
  diff2Corr: number;
}

export interface AnalyzedCurve {
  curve: ExtractedCurve;
  bestHit?: SeedCandidateHit;
  fit?: FittedFormula;
  verification?: ControlVerification;
  verdict: VerdictLevel;
}

export interface FullScanReport {
  filename: string;
  scannedAtIso: string;
  elapsedMs: number;
  options: ScanOptions;
  extraction: PdfExtractionResult;
  curves: AnalyzedCurve[];
  reuseMatches: CrossCurveMatch[];
  overallVerdict: 'confirmed_synthetic' | 'suspicious' | 'no_hit';
  minimalPythonCode: string;
}
