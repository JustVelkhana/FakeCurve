import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const SYNTH_PDF = path.resolve('tests/fixtures/synthetic_paper.pdf');

describe('Browser compatibility (Safari / non-ES2026 runtimes)', () => {
  it('extracts PDF curves in browser mode when Map.prototype.getOrInsertComputed and Promise.withResolvers are absent', async () => {
    // Save originals so we restore cleanly after the test
    const origGetOrInsertComputed = (Map.prototype as unknown as Record<string, unknown>).getOrInsertComputed;
    const origGetOrInsert = (Map.prototype as unknown as Record<string, unknown>).getOrInsert;
    const origWithResolvers = (Promise as unknown as Record<string, unknown>).withResolvers;
    const origUrlParse = (URL as unknown as Record<string, unknown>).parse;
    const origToHex = (Uint8Array.prototype as unknown as Record<string, unknown>).toHex;
    const origToBase64 = (Uint8Array.prototype as unknown as Record<string, unknown>).toBase64;
    const origWindow = (globalThis as Record<string, unknown>).window;
    const origDocument = (globalThis as Record<string, unknown>).document;
    const origDOMMatrix = (globalThis as Record<string, unknown>).DOMMatrix;

    try {
      // Simulate Safari / older Chromium browser environment missing ES2025/2026 APIs
      delete (Map.prototype as unknown as Record<string, unknown>).getOrInsertComputed;
      delete (Map.prototype as unknown as Record<string, unknown>).getOrInsert;
      delete (Promise as unknown as Record<string, unknown>).withResolvers;
      delete (URL as unknown as Record<string, unknown>).parse;
      delete (Uint8Array.prototype as unknown as Record<string, unknown>).toHex;
      delete (Uint8Array.prototype as unknown as Record<string, unknown>).toBase64;
      (globalThis as Record<string, unknown>).window = {};
      (globalThis as Record<string, unknown>).document = {};
      if (typeof globalThis.DOMMatrix === 'undefined') {
        (globalThis as Record<string, unknown>).DOMMatrix = class DOMMatrix {};
      }

      const { extractPdfCurves } = await import('../src/pdf/extractor.ts');
      const data = new Uint8Array(fs.readFileSync(SYNTH_PDF));
      const res = await extractPdfCurves(data, { pages: [1] });

      expect(res.curves.length).toBe(6);
      expect(res.curves[0].gridLength).toBe(200);
      expect(typeof (Map.prototype as unknown as Record<string, unknown>).getOrInsertComputed).toBe('function');

      // Verify extractor bundles the polyfilled legacy worker rather than the un-polyfilled modern worker
      const extractorSrc = fs.readFileSync(path.resolve('src/pdf/extractor.ts'), 'utf8');
      expect(extractorSrc).toContain('pdfjs-dist/legacy/build/pdf.mjs');
      expect(extractorSrc).toContain('pdfjs-dist/legacy/build/pdf.worker.min.mjs');
      expect(extractorSrc).not.toContain("'pdfjs-dist/build/pdf.worker.min.mjs'");
    } finally {
      if (origGetOrInsertComputed !== undefined) {
        (Map.prototype as unknown as Record<string, unknown>).getOrInsertComputed = origGetOrInsertComputed;
      }
      if (origGetOrInsert !== undefined) {
        (Map.prototype as unknown as Record<string, unknown>).getOrInsert = origGetOrInsert;
      }
      if (origWithResolvers !== undefined) {
        (Promise as unknown as Record<string, unknown>).withResolvers = origWithResolvers;
      }
      if (origUrlParse !== undefined) {
        (URL as unknown as Record<string, unknown>).parse = origUrlParse;
      }
      if (origToHex !== undefined) {
        (Uint8Array.prototype as unknown as Record<string, unknown>).toHex = origToHex;
      }
      if (origToBase64 !== undefined) {
        (Uint8Array.prototype as unknown as Record<string, unknown>).toBase64 = origToBase64;
      }
      if (origWindow === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = origWindow;
      if (origDocument === undefined) delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = origDocument;
      if (origDOMMatrix === undefined) delete (globalThis as Record<string, unknown>).DOMMatrix;
      else (globalThis as Record<string, unknown>).DOMMatrix = origDOMMatrix;
    }
  });
});
