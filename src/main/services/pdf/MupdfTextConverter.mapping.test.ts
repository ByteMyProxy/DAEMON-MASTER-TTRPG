// #423: MupdfTextConverter maps each page-text child outcome (the child runner mocked at its module boundary).
import fs from 'fs';
import path from 'path';
import { MdOverCapError } from './errors.js';

const runPageTextChild = vi.fn();
vi.mock('./pagetext.child.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./pagetext.child.js')>()),
  runPageTextChild: (...args: unknown[]) => runPageTextChild(...args),
}));

const { MupdfTextConverter } = await import('./MupdfTextConverter.js');

const pdf = path.join(process.env.UPLOAD_TEMP_DIR as string, 'mapping.pdf');
fs.writeFileSync(pdf, '%PDF-1.7\n');

describe('MupdfTextConverter reply mapping (#423)', () => {
  it("over_cap (pages or text) -> MdOverCapError (base class, which convertAndCompose maps to 'over_cap')", async () => {
    for (const reason of ['pages', 'text'] as const) {
      runPageTextChild.mockResolvedValueOnce({ status: 'over_cap', reason });
      const err = await new MupdfTextConverter().convert(pdf).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(MdOverCapError);
      expect((err as Error).message).toBe('converted markdown exceeds MAX_INDEX_MD_BYTES');
    }
  });

  it("failed (timeout, rss, crash, protocol, queue_timeout) and rejected -> 'PDF text extraction failed'", async () => {
    for (const reply of [
      ...['timeout', 'rss', 'crash', 'protocol', 'queue_timeout'].map((reason) => ({ status: 'failed', reason })),
      { status: 'rejected' },
    ]) {
      runPageTextChild.mockResolvedValueOnce(reply);
      await expect(new MupdfTextConverter().convert(pdf)).rejects.toThrow(/^PDF text extraction failed$/);
    }
  });

  it('the child request is the resolved path with PAGETEXT_MAX_PAGES 5000 and PAGETEXT_MAX_TEXT_BYTES 32 MiB', async () => {
    runPageTextChild.mockResolvedValueOnce({ status: 'ok', pages: [{ page: 1, text: 'x' }] });
    await new MupdfTextConverter().convert(pdf);
    expect(runPageTextChild).toHaveBeenLastCalledWith({ pdfPath: pdf, maxPages: 5000, maxTextBytes: 32 * 1024 * 1024 });
  });
});
