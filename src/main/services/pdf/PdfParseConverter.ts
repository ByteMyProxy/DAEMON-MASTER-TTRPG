import { PDFParse } from 'pdf-parse';
import fs from 'fs/promises';
import type { ConvertOptions, PdfConverter } from './PdfConverter.js';
import type { ConversionResult } from './ConversionResult.js';

export class PdfParseConverter implements PdfConverter {
  readonly kind = 'pdf-parse' as const;
  // #273: recovery options are ignored (no picture regions from this converter).
  async convert(filePath: string, _opts?: ConvertOptions): Promise<ConversionResult> {
    const fileBuffer = await fs.readFile(filePath);
    const parser = new PDFParse({ data: fileBuffer });

    try {
      const textResult = await parser.getText();
      // Join pages with page markers for section context
      const lines = textResult.pages.map(
        (p: { num: number; text: string }) => `## Page ${p.num}\n\n${p.text}`
      );
      return { markdown: lines.join('\n\n'), imagePageAnalysis: [] };
    } finally {
      await parser.destroy();
    }
  }
}
