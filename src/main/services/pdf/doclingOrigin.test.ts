import { doclingOrigin } from './index.js';

describe('doclingOrigin (#333 audit note 6): the converter log line never carries credentials or a path', () => {
  it('keeps scheme, host and port only', () => {
    expect(doclingOrigin('http://docling:5001')).toBe('http://docling:5001');
    expect(doclingOrigin('https://user:s3cret@docling.example:8443/v1/convert?token=abc')).toBe('https://docling.example:8443');
  });

  it('returns a fixed phrase for an unparsable value', () => {
    expect(doclingOrigin('not a url')).toBe('invalid DOCLING_URL');
  });
});
