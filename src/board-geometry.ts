/** 画板纯几何模块：从 BoardDialog 抽出，可脱离 React / DOM 单测。
 *  文字测量在无 document 的环境（node 单测）里退化为字宽估算。
 */
import type { BoardEl } from './types';

export const W = 1680;
export const H = 1040;
export const GRID = 20;
export const MIN_W = 24;
export const MIN_H = 20;
export const FONT_STACK = '"Microsoft YaHei","PingFang SC",system-ui,sans-serif';

export type Dir = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
export type Route = NonNullable<BoardEl['route']>;
export interface Box { x: number; y: number; w: number; h: number }

export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/* --------------------------- 文字测量 ---------------------------
 * 旧版按「字数 × 字号」估算换行，中英文混排时一行能有 30% 误差，
 * 方框里的字会顶到边上。这里用离屏 canvas 真量，并按文本 + 宽度做缓存。 */

let measureCtx: CanvasRenderingContext2D | null = null;
const wrapCache = new Map<string, string[]>();

function ctxOf(): CanvasRenderingContext2D | null {
  if (!measureCtx && typeof document !== 'undefined') measureCtx = document.createElement('canvas').getContext('2d');
  return measureCtx;
}

export function wrapLines(text: string, maxW: number, fs: number): string[] {
  if (!text) return [];
  const key = `${fs}:${Math.round(maxW)}:${text}`;
  const hit = wrapCache.get(key);
  if (hit) return hit;
  const ctx = ctxOf();
  const out: string[] = [];
  for (const raw of text.split('\n')) {
    if (!ctx) {
      const per = Math.max(1, Math.floor(maxW / (fs * 0.95)));
      for (let i = 0; i < raw.length; i += per) out.push(raw.slice(i, i + per));
      continue;
    }
    ctx.font = `${fs}px ${FONT_STACK}`;
    let line = '';
    for (const ch of raw) {
      const next = line + ch;
      if (line && ctx.measureText(next).width > maxW) { out.push(line); line = ch; }
      else line = next;
    }
    out.push(line);
  }
  if (wrapCache.size > 800) wrapCache.clear();
  wrapCache.set(key, out);
  return out;
}

export function measureW(text: string, fs: number): number {
  const ctx = ctxOf();
  if (!ctx) return text.length * fs * 0.95;
  ctx.font = `${fs}px ${FONT_STACK}`;
  return ctx.measureText(text).width;
}

export function isDarkFill(fill?: string): boolean {
  if (!fill || fill === 'none') return false;
  const m = /^#([0-9a-f]{6})$/i.exec(fill.trim());
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255; const g = (n >> 8) & 255; const b = n & 255;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.5;
}

/* --------------------------- 几何 --------------------------- */

/** 从形状中心朝目标方向的边界点，连线才不会钻进形状里。 */
export function edgePoint(el: BoardEl, tx: number, ty: number): [number, number] {
  const cx = el.x + el.w / 2;
  const cy = el.y + el.h / 2;
  const dx = tx - cx;
  const dy = ty - cy;
  if (dx === 0 && dy === 0) return [cx, cy];
  const sx = dx === 0 ? Infinity : (el.w / 2) / Math.abs(dx);
  const sy = dy === 0 ? Infinity : (el.h / 2) / Math.abs(dy);
  const s = Math.min(sx, sy);
  return [cx + dx * s, cy + dy * s];
}

export function elById(els: BoardEl[], id?: string | null): BoardEl | undefined {
  return id ? els.find((e) => e.id === id) : undefined;
}

/** 连线的两个端点：接在形状上就用形状边界，自由端点用 x2/y2。 */
export function arrowEnds(el: BoardEl, els: BoardEl[]): { x1: number; y1: number; x2: number; y2: number } {
  const a = elById(els, el.from);
  const b = elById(els, el.to);
  const p1 = a ? { x: a.x + a.w / 2, y: a.y + a.h / 2 } : { x: el.x, y: el.y };
  const p2 = b ? { x: b.x + b.w / 2, y: b.y + b.h / 2 } : { x: el.x2 ?? el.x + 120, y: el.y2 ?? el.y };
  const [x1, y1] = a ? edgePoint(a, p2.x, p2.y) : [p1.x, p1.y];
  const [x2, y2] = b ? edgePoint(b, p1.x, p1.y) : [p2.x, p2.y];
  return { x1, y1, x2, y2 };
}

export function routePath(x1: number, y1: number, x2: number, y2: number, route?: Route): string {
  const dx = Math.abs(x2 - x1);
  const dy = Math.abs(y2 - y1);
  if (route === 'straight') return `M${x1},${y1} L${x2},${y2}`;
  if (route === 'curve') {
    if (dx >= dy) {
      const mx = (x1 + x2) / 2;
      return `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
    }
    const my = (y1 + y2) / 2;
    return `M${x1},${y1} C${x1},${my} ${x2},${my} ${x2},${y2}`;
  }
  // 折线：主方向不同，先走横还是先走竖要换一下，否则会出现「绕一大圈」的走法。
  if (dx >= dy) {
    const mx = (x1 + x2) / 2;
    return `M${x1},${y1} L${mx},${y1} L${mx},${y2} L${x2},${y2}`;
  }
  const my = (y1 + y2) / 2;
  return `M${x1},${y1} L${x1},${my} L${x2},${my} L${x2},${y2}`;
}

export function elBox(el: BoardEl, els: BoardEl[]): Box {
  if (el.type === 'arrow') {
    const { x1, y1, x2, y2 } = arrowEnds(el, els);
    return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
  }
  if (el.type === 'draw') {
    const pts = el.points || [];
    if (pts.length < 2) return { x: el.x, y: el.y, w: 0, h: 0 };
    let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
    for (let i = 0; i < pts.length; i += 2) {
      minX = Math.min(minX, pts[i]); maxX = Math.max(maxX, pts[i]);
      minY = Math.min(minY, pts[i + 1]); maxY = Math.max(maxY, pts[i + 1]);
    }
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  }
  return { x: el.x, y: el.y, w: el.w, h: el.h };
}

export function unionBox(items: BoardEl[], els: BoardEl[]): Box | null {
  if (!items.length) return null;
  let x1 = Infinity; let y1 = Infinity; let x2 = -Infinity; let y2 = -Infinity;
  for (const el of items) {
    const b = elBox(el, els);
    x1 = Math.min(x1, b.x); y1 = Math.min(y1, b.y);
    x2 = Math.max(x2, b.x + b.w); y2 = Math.max(y2, b.y + b.h);
  }
  return { x: x1, y: y1, w: Math.max(1, x2 - x1), h: Math.max(1, y2 - y1) };
}

export function intersects(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function normalizeBox(x1: number, y1: number, x2: number, y2: number): Box {
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
}

/** 找最近的吸附目标；返回 null 表示这个方向没有可贴的线。 */
export function pickSnap(v: number, targets: number[], tol: number): number | null {
  let best: number | null = null;
  let bd = tol;
  for (const t of targets) {
    const d = Math.abs(t - v);
    if (d <= bd) { bd = d; best = t; }
  }
  return best;
}

export function guideTargets(others: BoardEl[], els: BoardEl[]) {
  const v: number[] = [0, W / 2, W];
  const h: number[] = [0, H / 2, H];
  for (const o of others) {
    if (o.type === 'arrow') continue;
    const b = elBox(o, els);
    v.push(b.x, b.x + b.w / 2, b.x + b.w);
    h.push(b.y, b.y + b.h / 2, b.y + b.h);
  }
  return { v, h };
}
