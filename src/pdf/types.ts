export interface AxisBoxPt {
  x0: number;
  y0: number; // PDF bottom-up min Y (bottom of plot)
  x1: number;
  y1: number; // PDF bottom-up max Y (top of plot)
  heightPt: number;
  widthPt: number;
}

export interface CalibratedAxes {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  yScale: 'linear' | 'log10';
  yLogMin?: number;
  yLogMax?: number;
}

export interface ExtractedCurve {
  id: string;
  page: number;
  subplotIndex: number;
  label: string;
  strokeRgb: [number, number, number];
  strokeHex: string;
  rawPoints: Array<[number, number]>;
  nVerts: number;
  gridLength: number;
  gridError: number;
  yNorm: Float64Array;
  presentMask: Uint8Array;
  axisBoxPt: AxisBoxPt;
  calibratedAxes?: CalibratedAxes;
  yScale?: 'linear' | 'log10';
  logDecades?: number;
}

export interface PdfExtractionResult {
  numPages: number;
  scannedPages: number[];
  curves: ExtractedCurve[];
  rasterOnlyPages: number[];
  rasterImagePages: Array<{ page: number; imageCount: number }>;
  warnings: string[];
}

export interface RawStrokedPath {
  points: Array<[number, number]>;
  strokeRgb: [number, number, number];
  strokeHex: string;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

export interface TextToken {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
}
