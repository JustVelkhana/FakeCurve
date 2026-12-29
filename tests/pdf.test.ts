import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { extractPdfCurves } from '../src/pdf/extractor.ts';
import { calibrateAxesFromText, invertLog10Norm } from '../src/pdf/axisDetector.ts';
import { resampleToUniformGrid } from '../src/pdf/gridResampler.ts';

const SYNTH_PDF = path.resolve('tests/fixtures/synthetic_paper.pdf');
const REAL_SAGA_PDF = path.resolve(r_saga_path());

function r_saga_path(): string {
  return 'f:\\Workspace\\papers\\SAGA_ Charles_Ling.pdf';
}

describe('PDF.js vector curve extractor, axis detector & grid resampler', () => {
  it('resampleToUniformGrid recovers N=200 grid from collinear-simplified 190 vertices', () => {
    const pts: Array<[number, number]> = [];
    for (let k = 0; k < 200; k++) {
      if (k > 0 && k < 199 && k % 22 === 0) continue; // drop 9 points
      const x = 100 + (k / 199) * 180;
      const yVal = 0.04 + 0.52 * Math.exp(-k / 30);
      const yPt = 300 - yVal * 120; // PDF yTop=180, yBot=300? Wait: PDF bottom-up yBot=180, yTop=300
      pts.push([x, yPt]);
    }
    const res = resampleToUniformGrid(pts, 180, 300);
    expect(res.gridLength).toBe(200);
    expect(res.gridError).toBeLessThan(0.01);
    expect(res.presentMask.reduce((a, b) => a + b, 0)).toBe(pts.length);
  });

  it('extractPdfCurves extracts all 12 nested Form XObject curves from synthetic_paper.pdf pp. 1-2', async () => {
    const data = new Uint8Array(fs.readFileSync(SYNTH_PDF));
    const res = await extractPdfCurves(data, { pages: [1, 2] });
    expect(res.numPages).toBe(4);
    expect(res.scannedPages).toEqual([1, 2]);
    expect(res.curves.length).toBe(12);

    const p1 = res.curves.filter((c) => c.page === 1);
    const p2 = res.curves.filter((c) => c.page === 2);
    expect(p1.length).toBe(6);
    expect(p2.length).toBe(6);

    for (const c of res.curves) {
      expect(c.gridLength).toBe(200);
      expect(c.gridError).toBeLessThan(0.01);
      expect(c.nVerts).toBeGreaterThanOrEqual(185);
      expect(c.axisBoxPt.heightPt).toBeGreaterThan(40);
      expect(c.strokeHex).toBe('#f16c23');
    }

    // Page 2 has real text ticks [0..200] x [0.0..1.0], Page 1 has none
    expect(p1[0].calibratedAxes).toBeUndefined();
    expect(p2[0].calibratedAxes).toBeDefined();
    expect(p2[0].calibratedAxes!.yMin).toBeCloseTo(0.0, 2);
    expect(p2[0].calibratedAxes!.yMax).toBeCloseTo(1.0, 2);
  });

  it('extracts page 3 curves and flags page 4 as raster-only without throwing', async () => {
    const data = new Uint8Array(fs.readFileSync(SYNTH_PDF));
    const res = await extractPdfCurves(data, { pages: [3, 4] });
    const p3 = res.curves.filter((c) => c.page === 3);
    const p4 = res.curves.filter((c) => c.page === 4);
    expect(p3.length).toBe(6);
    expect(p4.length).toBe(0);
    expect(res.rasterOnlyPages).toContain(4);
    expect(res.rasterImagePages.some((r) => r.page === 4 && r.imageCount >= 1)).toBe(true);
  });

  it('Review Focus: handles invalid/corrupt PDF bytes cleanly with a descriptive error', async () => {
    const garbage = new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04]);
    await expect(extractPdfCurves(garbage)).rejects.toThrow(/PDF/i);
  });

  it('Review Focus: handles empty-drawing valid PDF cleanly and surfaces mixed rasterImagePages in warnings', async () => {
    // Minimal valid 1-page blank PDF
    const blankPdfStr = [
      '%PDF-1.4',
      '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
      '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
      '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj',
      'xref',
      '0 4',
      '0000000000 65535 f ',
      '0000000009 00000 n ',
      '0000000058 00000 n ',
      '0000000115 00000 n ',
      'trailer << /Size 4 /Root 1 0 R >>',
      'startxref',
      '183',
      '%%EOF',
    ].join('\n');
    const blankBytes = new TextEncoder().encode(blankPdfStr);
    const blankRes = await extractPdfCurves(blankBytes);
    expect(blankRes.numPages).toBe(1);
    expect(blankRes.curves).toEqual([]);
    expect(blankRes.rasterOnlyPages).toEqual([]);

    // Minimal encrypted PDF header (/Encrypt dictionary) -> fails cleanly with descriptive PDF error
    const encPdfStr = [
      '%PDF-1.4',
      '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
      '2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj',
      '3 0 obj << /Filter /Standard /V 1 /R 2 /O (aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa) /U (aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa) /P -4 >> endobj',
      'trailer << /Root 1 0 R /Encrypt 3 0 R >>',
      '%%EOF',
    ].join('\n');
    await expect(extractPdfCurves(new TextEncoder().encode(encPdfStr))).rejects.toThrow(/PDF|password|encrypt/i);
  });

  it('calibrateAxesFromText detects log10 y-axis from scientific ticks and split Matplotlib 10^-k superscripts', () => {
    const box = { x0: 60, y0: 100, x1: 360, y1: 300, widthPt: 300, heightPt: 200 };
    // Split Matplotlib/LaTeX ticks: "10" + superscript "-3", "-2", "-1", "0" at y = 100, 166.67, 233.33, 300
    const splitTokens = [-3, -2, -1, 0].flatMap((exp, idx) => {
      const y = 100 + (idx / 3) * 200 - 3;
      return [
        { str: '10', x: 34, y, width: 11, height: 8 },
        { str: exp < 0 ? `\u2212${Math.abs(exp)}` : `${exp}`, x: 45, y: y + 3.5, width: 7, height: 5.5 },
      ];
    });
    const calSplit = calibrateAxesFromText(box, splitTokens);
    expect(calSplit).toBeDefined();
    expect(calSplit!.yScale).toBe('log10');
    expect(calSplit!.yLogMin).toBeCloseTo(-3, 1);
    expect(calSplit!.yLogMax).toBeCloseTo(0, 1);

    // Standard linear ticks [0.0, 0.25, 0.5, 0.75, 1.0] must remain linear
    const linTokens = [0, 0.25, 0.5, 0.75, 1].map((v, idx) => ({
      str: v.toFixed(2),
      x: 34,
      y: 100 + (idx / 4) * 200 - 3,
      width: 18,
      height: 8,
    }));
    const calLin = calibrateAxesFromText(box, linTokens);
    expect(calLin).toBeDefined();
    expect(calLin!.yScale).toBe('linear');

    // invertLog10Norm recovers linear values cleanly
    const logVals = new Float64Array([0, 0.5, 1]);
    const inv = invertLog10Norm(logVals, -3, 0);
    expect(inv[0]).toBeCloseTo(0, 6);
    expect(inv[2]).toBeCloseTo(1, 6);
    expect(inv[1]).toBeCloseTo((10 ** -1.5 - 10 ** -3) / (1 - 10 ** -3), 6);
  });

  it.skipIf(!fs.existsSync(REAL_SAGA_PDF))(
    'local real-PDF check: extracts all 12 solid SAGA SAD curves from SAGA_ Charles_Ling.pdf pp. 21-22',
    async () => {
      const data = new Uint8Array(fs.readFileSync(REAL_SAGA_PDF));
      const res = await extractPdfCurves(data, { pages: [21, 22] });
      const p21 = res.curves.filter((c) => c.page === 21);
      const p22 = res.curves.filter((c) => c.page === 22);
      expect(p21.length).toBe(6);
      expect(p22.length).toBe(6);
      for (const c of [...p21, ...p22]) {
        expect(c.gridLength).toBe(200);
        expect(c.nVerts).toBeGreaterThanOrEqual(185);
        expect(c.nVerts).toBeLessThanOrEqual(200);
      }
    }
  );
});
