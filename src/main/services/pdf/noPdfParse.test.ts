// #423: the pdf-parse -> pdfjs-dist -> @napi-rs/canvas chain (Brotli OOB-write advisory) stays out of the dependency tree.
import fs from 'fs';
import path from 'path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../..');

describe('no pdf-parse dependency chain (#423)', () => {
  it('package.json and package-lock.json contain 0 occurrences of pdf-parse, pdfjs-dist, @napi-rs/canvas', () => {
    for (const file of ['package.json', 'package-lock.json']) {
      const text = fs.readFileSync(path.join(root, file), 'utf8');
      for (const name of ['pdf-parse', 'pdfjs-dist', '@napi-rs/canvas']) {
        expect(text.includes(name), `${name} in ${file}`).toBe(false);
      }
    }
  });
});
