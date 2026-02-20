import { PDFParse } from 'pdf-parse';
import fs from 'fs/promises';
import type { PdfConverter } from './PdfConverter.js';

export class PdfParseConverter implements PdfConverter {
  async convert(filePath: string): Promise<string> {
    const fileBuffer = await fs.readFile(filePath);
    const parser = new PDFParse({ data: fileBuffer });

    try {
      const textResult = await parser.getText();
      // Join pages with page markers for section context
      const lines = textResult.pages.map(
        (p: { num: number; text: string }) => `## Page ${p.num}\n\n${p.text}`
      );
      return lines.join('\n\n');
    } finally {
      await parser.destroy();
    }
  }
}
