// #335 (plan .omc/02_plans/resolved/issue-335.md Phase 2, A5): the pixel pre-filter that keeps art and map-like crops
// away from the OCR engine. Deterministic integer and ratio math on an 8-bit gray crop (row-major, 255 = white).
// Pure: no DB, fs or engine import. A change to any threshold here bumps `OCR_VERSION`.
//
// Features: dark = v < 128; mid = 48 <= v <= 207; a row (column) is a rule when its longest dark run is at least
// ceil(w/2) (ceil(h/2)); 4-connected dark components; a component is text-like when 4 <= height <= 64 and
// 1 <= width <= 96; rowAlign = share of text-like components whose bottom row is within 2 px of at least 2 other
// text-like bottoms.

export interface PrefilterFeatures {
  width: number;
  height: number;
  inkShare: number;
  midShare: number;
  hRules: number;
  vRules: number;
  components: number;
  textLike: number;
  rowAlign: number;
}

export type PrefilterVerdict =
  | { verdict: 'art'; rule: 'tiny' | 'ink' | 'tones' | 'few_glyphs' }
  | { verdict: 'map_like'; rule: 'scattered' }
  | { verdict: 'candidate'; rule: 'ruled' | 'text_rows' };

const DARK_MAX = 127;
const MID_MIN = 48;
const MID_MAX = 207;
const TEXT_H_MIN = 4;
const TEXT_H_MAX = 64;
const TEXT_W_MIN = 1;
const TEXT_W_MAX = 96;
const ALIGN_PX = 2;
const ALIGN_NEIGHBOURS = 2;

/** Features of a `w` x `h` gray crop (`gray.length >= w * h`). */
export function prefilterFeatures(gray: Uint8Array | Uint8ClampedArray, w: number, h: number): PrefilterFeatures {
  const n = w * h;
  let ink = 0;
  let mid = 0;
  for (let i = 0; i < n; i++) {
    const v = gray[i];
    if (v <= DARK_MAX) ink++;
    if (v >= MID_MIN && v <= MID_MAX) mid++;
  }

  let hRules = 0;
  const hNeed = Math.ceil(w / 2);
  for (let y = 0; y < h; y++) {
    let run = 0;
    let best = 0;
    for (let x = 0; x < w; x++) {
      run = gray[y * w + x] <= DARK_MAX ? run + 1 : 0;
      if (run > best) best = run;
    }
    if (best >= hNeed && best > 0) hRules++;
  }
  let vRules = 0;
  const vNeed = Math.ceil(h / 2);
  for (let x = 0; x < w; x++) {
    let run = 0;
    let best = 0;
    for (let y = 0; y < h; y++) {
      run = gray[y * w + x] <= DARK_MAX ? run + 1 : 0;
      if (run > best) best = run;
    }
    if (best >= vNeed && best > 0) vRules++;
  }

  // 4-connected components with an explicit stack (no recursion).
  const seen = new Uint8Array(n);
  const stack = new Int32Array(n);
  const bottoms: number[] = [];
  let components = 0;
  for (let start = 0; start < n; start++) {
    if (seen[start] || gray[start] > DARK_MAX) continue;
    components++;
    let top = 0;
    stack[top++] = start;
    seen[start] = 1;
    let minX = w;
    let maxX = -1;
    let minY = h;
    let maxY = -1;
    while (top > 0) {
      const p = stack[--top];
      const x = p % w;
      const y = (p - x) / w;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x > 0 && !seen[p - 1] && gray[p - 1] <= DARK_MAX) { seen[p - 1] = 1; stack[top++] = p - 1; }
      if (x < w - 1 && !seen[p + 1] && gray[p + 1] <= DARK_MAX) { seen[p + 1] = 1; stack[top++] = p + 1; }
      if (y > 0 && !seen[p - w] && gray[p - w] <= DARK_MAX) { seen[p - w] = 1; stack[top++] = p - w; }
      if (y < h - 1 && !seen[p + w] && gray[p + w] <= DARK_MAX) { seen[p + w] = 1; stack[top++] = p + w; }
    }
    const cw = maxX - minX + 1;
    const ch = maxY - minY + 1;
    if (ch >= TEXT_H_MIN && ch <= TEXT_H_MAX && cw >= TEXT_W_MIN && cw <= TEXT_W_MAX) bottoms.push(maxY);
  }

  const textLike = bottoms.length;
  let aligned = 0;
  if (textLike > 0) {
    const sorted = [...bottoms].sort((a, b) => a - b);
    // Two pointers over the sorted bottoms: neighbours within ALIGN_PX, the component itself excluded.
    let lo = 0;
    let hi = 0;
    for (let i = 0; i < textLike; i++) {
      const b = sorted[i];
      while (sorted[lo] < b - ALIGN_PX) lo++;
      while (hi < textLike && sorted[hi] <= b + ALIGN_PX) hi++;
      if (hi - lo - 1 >= ALIGN_NEIGHBOURS) aligned++;
    }
  }

  return {
    width: w,
    height: h,
    inkShare: n > 0 ? ink / n : 0,
    midShare: n > 0 ? mid / n : 0,
    hRules,
    vRules,
    components,
    textLike,
    rowAlign: textLike > 0 ? aligned / textLike : 0,
  };
}

/** The verdict, rules checked in this order; only `candidate` crops reach the engine (`map_like` never does). */
export function prefilterVerdict(f: PrefilterFeatures): PrefilterVerdict {
  if (f.width < 32 || f.height < 16) return { verdict: 'art', rule: 'tiny' };
  if (f.inkShare < 0.01 || f.inkShare > 0.5) return { verdict: 'art', rule: 'ink' };
  if (f.midShare > 0.25) return { verdict: 'art', rule: 'tones' };
  if (f.textLike < 6) return { verdict: 'art', rule: 'few_glyphs' };
  if (f.rowAlign < 0.5) return { verdict: 'map_like', rule: 'scattered' };
  if (f.hRules + f.vRules >= 2) return { verdict: 'candidate', rule: 'ruled' };
  return { verdict: 'candidate', rule: 'text_rows' };
}
