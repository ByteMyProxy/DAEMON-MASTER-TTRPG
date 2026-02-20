/**
 * Pluggable PDF-to-markdown converter interface.
 * Implementations: ClaudeDoclingConverter (primary), PdfParseConverter (fallback).
 */
export interface PdfConverter {
  /**
   * Convert a PDF or Markdown file to markdown text.
   * @param filePath Absolute path to the source file
   * @returns Markdown string
   * @throws Error on conversion failure (caller decides fallback strategy)
   */
  convert(filePath: string): Promise<string>;
}
