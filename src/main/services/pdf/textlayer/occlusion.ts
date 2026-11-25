// #273 P2: draw-order replay of one PDF page through a custom `mupdf.Device` (plan Phase 2; appendix §F).
// Runs only inside the text-layer child (never in the backend process). It records every text glyph in draw order
// and every paint that can hide or back it, then `hiddenReason` assigns the appendix §F code.
//
// M1 hardening: occlusion uses image bounding boxes from the CTM only. No pixel is decoded (no `toPixmap`, no sample
// access); an image with an SMask or an image mask is treated as non-covering.
//
// Coordinates here are float points in mupdf's top-left device space with the `page.getBounds()` origin already
// subtracted (R9: no y flip). The caller converts to integer tenths at its boundary.
import * as mupdf from 'mupdf';
import { HIDDEN_REASONS, replaceControlChars } from '../../recovery/types.js';

export type RectF = [number, number, number, number];

/** How one text op painted its glyphs. A text painted twice in a row (render modes 2, 4-6) has two variants. */
interface TextVariant {
  invisible: boolean;
  /** sRGB-ish 0..1 triple, or null when the colour space is not Gray/RGB/BGR/CMYK. */
  rgb: number[] | null;
  /** Op alpha times every enclosing group alpha. */
  alpha: number;
  /** Active clip bbox when the op ran (null = unclipped). */
  clip: RectF | null;
}

export interface TextOp {
  /** Draw-order index shared with `Paint.index`. */
  index: number;
  variants: TextVariant[];
}

/** A non-text paint: `cover` is set only for opaque rectangles and opaque mask-free images. */
export interface Paint {
  index: number;
  /** Effective bbox (clipped). */
  bbox: RectF;
  /** Fully opaque and fully covering its bbox. */
  cover: boolean;
  /** Fill colour of an opaque rectangle (the only paint whose colour under a glyph is known), else null. */
  rgb: number[] | null;
}

export interface ReplayGlyph {
  /** One character, control characters already replaced by a space. */
  c: string;
  /** Origin (baseline point). */
  ox: number;
  oy: number;
  /** Glyph box estimate from the advance width and a 0.8/-0.2 em ascent/descent. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  size: number;
  /** Unit vector of the text x axis in device space. */
  ux: number;
  uy: number;
  bold: boolean;
  /** Index into `PageReplay.textOps`. */
  op: number;
}

export interface PageReplay {
  glyphs: ReplayGlyph[];
  textOps: TextOp[];
  paints: Paint[];
}

const EPS = 0.01;
const OPAQUE = 1 - 1e-6;
const BOLD_NAME_RE = /bold|demi|heavy|black/i;

function intersect(a: RectF | null, b: RectF): RectF {
  if (!a) return b;
  return [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
}

function finiteRect(r: readonly number[]): r is RectF {
  return r.length === 4 && r.every((v) => Number.isFinite(v));
}

function transformPoint(m: mupdf.Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function rectOfPoints(pts: Array<[number, number]>): RectF {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}

/** The unit square of an image, mapped by its CTM. */
function imageRect(ctm: mupdf.Matrix): RectF {
  return rectOfPoints([transformPoint(ctm, 0, 0), transformPoint(ctm, 1, 0), transformPoint(ctm, 0, 1), transformPoint(ctm, 1, 1)]);
}

/** True when the path is one axis-aligned rectangle after `ctm` (the `re` operator or an equivalent polygon). */
function isAxisRect(path: mupdf.Path, ctm: mupdf.Matrix): boolean {
  const pts: Array<[number, number]> = [];
  let subpaths = 0;
  let curve = false;
  path.walk({
    moveTo(x, y) { subpaths++; pts.push(transformPoint(ctm, x, y)); },
    lineTo(x, y) { pts.push(transformPoint(ctm, x, y)); },
    curveTo() { curve = true; },
  });
  if (curve || subpaths !== 1 || pts.length < 4 || pts.length > 5) return false;
  if (pts.length === 5 && (Math.abs(pts[4][0] - pts[0][0]) > EPS || Math.abs(pts[4][1] - pts[0][1]) > EPS)) return false;
  const xs = new Set<number>();
  const ys = new Set<number>();
  for (const [x, y] of pts.slice(0, 4)) {
    xs.add(Math.round(x * 100));
    ys.add(Math.round(y * 100));
  }
  if (xs.size !== 2 || ys.size !== 2) return false;
  // consecutive corners share exactly one coordinate (no bow-tie)
  for (let i = 0; i < 4; i++) {
    const a = pts[i], b = pts[(i + 1) % 4];
    const sameX = Math.abs(a[0] - b[0]) <= EPS, sameY = Math.abs(a[1] - b[1]) <= EPS;
    if (sameX === sameY) return false;
  }
  return true;
}

/** Device colour to an RGB triple in 0..1, or null for colour spaces whose appearance is not known here. */
function toRgb(cs: mupdf.ColorSpace | null | undefined, color: readonly number[] | null | undefined): number[] | null {
  if (!cs || !color) return null;
  let type: string;
  try {
    type = cs.getType();
  } catch {
    return null;
  }
  if (type === 'Gray' && color.length >= 1) return [color[0], color[0], color[0]];
  if (type === 'RGB' && color.length >= 3) return [color[0], color[1], color[2]];
  if (type === 'BGR' && color.length >= 3) return [color[2], color[1], color[0]];
  if (type === 'CMYK' && color.length >= 4) {
    const k = color[3];
    return [(1 - color[0]) * (1 - k), (1 - color[1]) * (1 - k), (1 - color[2]) * (1 - k)];
  }
  return null;
}

function codePointChar(u: number): string {
  if (!Number.isInteger(u) || u <= 0 || u > 0x10ffff || (u >= 0xd800 && u <= 0xdfff)) return '\uFFFD';
  return replaceControlChars(String.fromCodePoint(u));
}

function sameGlyphs(a: ReplayGlyph[], b: ReplayGlyph[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].c !== b[i].c || Math.abs(a[i].ox - b[i].ox) > EPS || Math.abs(a[i].oy - b[i].oy) > EPS) return false;
  }
  return true;
}

/**
 * Replays `page` (already loaded) through a recording device. `origin` is the `page.getBounds()` top-left corner,
 * subtracted from every coordinate. Never decodes image pixels.
 */
export function replayPage(page: mupdf.Page, origin: [number, number]): PageReplay {
  const [ox, oy] = origin;
  const shift: mupdf.Matrix = [1, 0, 0, 1, -ox, -oy];
  const glyphs: ReplayGlyph[] = [];
  const textOps: TextOp[] = [];
  const paints: Paint[] = [];
  const clipStack: Array<RectF | null> = [];
  const groupStack: Array<{ alpha: number; normal: boolean }> = [];
  let maskDepth = 0;
  let tileDepth = 0;
  let index = 0;
  // glyphs of the last text op, to fold a text painted twice in a row (fill + stroke, fill + clip) into one op
  let lastText: { op: number; glyphs: ReplayGlyph[]; nextIndex: number } | null = null;
  const boldByFont = new Map<number, boolean>();

  const clip = (): RectF | null => (clipStack.length > 0 ? clipStack[clipStack.length - 1] : null);
  const groupAlpha = (): number => groupStack.reduce((a, g) => a * g.alpha, 1);
  const groupsNormal = (): boolean => groupStack.every((g) => g.normal);
  const pushClip = (r: RectF | null): void => {
    const cur = clip();
    clipStack.push(r && finiteRect(r) ? intersect(cur, r) : cur);
  };

  const isBold = (font: mupdf.Font): boolean => {
    const key = font.pointer as unknown as number;
    let bold = boldByFont.get(key);
    if (bold === undefined) {
      bold = font.isBold() || BOLD_NAME_RE.test(font.getName());
      boldByFont.set(key, bold);
    }
    return bold;
  };

  const readGlyphs = (text: mupdf.Text, ctm: mupdf.Matrix, op: number): ReplayGlyph[] => {
    const out: ReplayGlyph[] = [];
    const m0 = mupdf.Matrix.concat(ctm, shift);
    text.walk({
      showGlyph(font, trm, gid, unicode, wmode) {
        const m = mupdf.Matrix.concat(trm, m0);
        const size = Math.hypot(m[2], m[3]);
        const len = Math.hypot(m[0], m[1]);
        const adv = gid >= 0 ? font.advanceGlyph(gid, wmode) : 0;
        const box = wmode === 1
          ? rectOfPoints([transformPoint(m, -0.5, 0), transformPoint(m, 0.5, 0), transformPoint(m, -0.5, -adv), transformPoint(m, 0.5, -adv)])
          : rectOfPoints([transformPoint(m, 0, -0.2), transformPoint(m, adv, -0.2), transformPoint(m, 0, 0.8), transformPoint(m, adv, 0.8)]);
        const g: ReplayGlyph = {
          c: codePointChar(unicode),
          ox: m[4], oy: m[5],
          x0: box[0], y0: box[1], x1: box[2], y1: box[3],
          size,
          ux: len > 0 ? m[0] / len : 1,
          uy: len > 0 ? m[1] / len : 0,
          bold: isBold(font),
          op,
        };
        if ([g.ox, g.oy, g.x0, g.y0, g.x1, g.y1, g.size, g.ux, g.uy].every(Number.isFinite)) out.push(g);
      },
    });
    return out;
  };

  const textOp = (text: mupdf.Text, ctm: mupdf.Matrix, variant: Omit<TextVariant, 'clip' | 'alpha'> & { alpha: number }): void => {
    const myIndex = index++;
    const v: TextVariant = {
      invisible: variant.invisible || maskDepth > 0,
      rgb: variant.rgb,
      alpha: variant.alpha * groupAlpha(),
      clip: clip(),
    };
    const fresh = readGlyphs(text, ctm, textOps.length);
    if (lastText && lastText.nextIndex === myIndex && sameGlyphs(lastText.glyphs, fresh)) {
      textOps[lastText.op].variants.push(v);
      lastText.nextIndex = index;
      return;
    }
    textOps.push({ index: myIndex, variants: [v] });
    for (const g of fresh) glyphs.push(g);
    lastText = { op: textOps.length - 1, glyphs: fresh, nextIndex: index };
  };

  const addPaint = (bbox: RectF, cover: boolean, rgb: number[] | null): void => {
    const myIndex = index++;
    if (maskDepth > 0 || tileDepth > 0 || !finiteRect(bbox)) return;
    const eff = intersect(clip(), bbox);
    if (eff[0] >= eff[2] || eff[1] >= eff[3]) return;
    const opaque = cover && groupsNormal() && groupAlpha() >= OPAQUE;
    paints.push({ index: myIndex, bbox: eff, cover: opaque, rgb: opaque ? rgb : null });
  };

  const device = new mupdf.Device({
    fillText(text, ctm, cs, color, alpha) {
      textOp(text, ctm, { invisible: false, rgb: toRgb(cs, color), alpha });
    },
    strokeText(text, _stroke, ctm, cs, color, alpha) {
      textOp(text, ctm, { invisible: false, rgb: toRgb(cs, color), alpha });
    },
    clipText(text, ctm) {
      textOp(text, ctm, { invisible: true, rgb: null, alpha: 1 });
      pushClip(text.getBounds(null as unknown as mupdf.StrokeState, mupdf.Matrix.concat(ctm, shift)));
    },
    clipStrokeText(text, stroke, ctm) {
      textOp(text, ctm, { invisible: true, rgb: null, alpha: 1 });
      pushClip(text.getBounds(stroke, mupdf.Matrix.concat(ctm, shift)));
    },
    ignoreText(text, ctm) {
      textOp(text, ctm, { invisible: true, rgb: null, alpha: 1 });
    },
    fillPath(path, _evenOdd, ctm, cs, color, alpha) {
      const m = mupdf.Matrix.concat(ctm, shift);
      const rect = isAxisRect(path, m);
      addPaint(path.getBounds(null as unknown as mupdf.StrokeState, m), rect && alpha >= OPAQUE, rect ? toRgb(cs, color) : null);
    },
    fillImage(image, ctm, alpha) {
      // bbox and mask flags only; the pixels are never decoded (M1)
      let masked = true;
      try {
        masked = image.getImageMask() || image.getMask() !== null;
      } catch {
        masked = true;
      }
      addPaint(imageRect(mupdf.Matrix.concat(ctm, shift)), !masked && alpha >= OPAQUE, null);
    },
    fillImageMask(_image, ctm) {
      addPaint(imageRect(mupdf.Matrix.concat(ctm, shift)), false, null);
    },
    fillShade() {
      const c = clip();
      if (c) addPaint(c, false, null);
      else index++;
    },
    clipPath(path, _evenOdd, ctm) {
      pushClip(path.getBounds(null as unknown as mupdf.StrokeState, mupdf.Matrix.concat(ctm, shift)));
    },
    clipStrokePath(path, stroke, ctm) {
      pushClip(path.getBounds(stroke, mupdf.Matrix.concat(ctm, shift)));
    },
    clipImageMask(_image, ctm) {
      pushClip(imageRect(mupdf.Matrix.concat(ctm, shift)));
    },
    popClip() {
      clipStack.pop();
    },
    beginMask() {
      maskDepth++;
    },
    endMask() {
      if (maskDepth > 0) maskDepth--;
      // the soft mask acts as a clip until its popClip; its extent is not known without rendering it
      pushClip(null);
    },
    beginGroup(_area, _cs, _isolated, _knockout, blendmode, alpha) {
      groupStack.push({ alpha, normal: blendmode === 'Normal' });
    },
    endGroup() {
      groupStack.pop();
    },
    beginTile() {
      tileDepth++;
      return 0;
    },
    endTile() {
      if (tileDepth > 0) tileDepth--;
    },
  });
  try {
    page.run(device, mupdf.Matrix.identity);
    device.close();
  } finally {
    device.destroy();
  }
  return { glyphs, textOps, paints };
}

function contains(outer: RectF, g: ReplayGlyph): boolean {
  return outer[0] <= g.x0 + EPS && outer[1] <= g.y0 + EPS && outer[2] >= g.x1 - EPS && outer[3] >= g.y1 - EPS;
}

function intersects(r: RectF, g: ReplayGlyph): boolean {
  return g.x1 >= r[0] && g.x0 <= r[2] && g.y1 >= r[1] && g.y0 <= r[3];
}

function closeColour(a: readonly number[], b: readonly number[]): boolean {
  return Math.abs(a[0] - b[0]) <= 0.02 && Math.abs(a[1] - b[1]) <= 0.02 && Math.abs(a[2] - b[2]) <= 0.02;
}

const WHITE = [1, 1, 1];
const code = (reason: (typeof HIDDEN_REASONS)[number]): number => HIDDEN_REASONS.indexOf(reason) + 1;

/**
 * The appendix §F code of one glyph (0 = visible). Rules are tested in code order and the first that applies wins.
 * A glyph painted by several variants of one op is visible when any variant is visible.
 * `pageW`/`pageH` are the CropBox size (the page box after origin subtraction).
 */
export function hiddenReason(g: ReplayGlyph, replay: PageReplay, pageW: number, pageH: number): number {
  const op = replay.textOps[g.op];
  const { paints } = replay;
  // 1 covered: a later opaque rectangle or mask-free opaque image covers the whole glyph box
  for (let i = paints.length - 1; i >= 0 && paints[i].index > op.index; i--) {
    if (paints[i].cover && contains(paints[i].bbox, g)) return code('covered');
  }
  // background colour under the glyph centre: the topmost earlier paint; white when there is none
  const cx = (g.x0 + g.x1) / 2, cy = (g.y0 + g.y1) / 2;
  let background: number[] | null = WHITE;
  for (let i = paints.length - 1; i >= 0; i--) {
    const p = paints[i];
    if (p.index > op.index) continue;
    if (cx >= p.bbox[0] && cx <= p.bbox[2] && cy >= p.bbox[1] && cy <= p.bbox[3]) {
      background = p.rgb;
      break;
    }
  }
  let first = -1;
  for (const v of op.variants) {
    let r = 0;
    if (v.invisible) r = code('render_invisible');
    else if (v.alpha <= 0) r = code('alpha_zero');
    else if (v.rgb && background && closeColour(v.rgb, background)) r = code('same_as_background');
    else if (g.size < 1) r = code('tiny');
    else if (!intersects([0, 0, pageW, pageH], g)) r = code('outside_cropbox');
    else if (v.clip && (v.clip[0] > v.clip[2] || v.clip[1] > v.clip[3] || !intersects(v.clip, g))) r = code('clipped');
    if (r === 0) return 0;
    if (first < 0) first = r;
  }
  return first < 0 ? 0 : first;
}
