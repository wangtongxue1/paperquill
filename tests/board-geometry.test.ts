import { describe, expect, it } from 'vitest';
import {
  arrowEnds,
  clamp,
  elBox,
  intersects,
  isDarkFill,
  normalizeBox,
  pickSnap,
  routePath,
  unionBox,
} from '../src/board-geometry';
import type { BoardEl } from '../src/types';

const shape = (patch: Partial<BoardEl> = {}): BoardEl => ({
  id: 'a', type: 'rect', x: 0, y: 0, w: 100, h: 60,
  fill: '#ffffff', stroke: '#000000', strokeWidth: 1, fontSize: 14,
  text: '', createdAt: 0, updatedAt: 0, ...patch,
} as BoardEl);

describe('board-geometry', () => {
  it('clamp 在边界内外都正确', () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-1, 0, 10)).toBe(0);
    expect(clamp(11, 0, 10)).toBe(10);
  });

  it('routePath 三种走法都从起点到终点', () => {
    expect(routePath(0, 0, 100, 20, 'straight')).toContain('L100,20');
    expect(routePath(0, 0, 100, 20, 'curve')).toContain('C');
    expect(routePath(0, 0, 100, 20, 'orthogonal')).toContain('L');
  });

  it('normalizeBox 接受反向拖拽', () => {
    expect(normalizeBox(100, 80, 20, 10)).toEqual({ x: 20, y: 10, w: 80, h: 70 });
  });

  it('intersects 判断框相交（含相切不算）', () => {
    expect(intersects({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: 5, w: 10, h: 10 })).toBe(true);
    expect(intersects({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 5, h: 5 })).toBe(false);
  });

  it('unionBox 包住所有元素', () => {
    const els = [shape(), shape({ id: 'b', x: 200, y: 100, w: 50, h: 50 })];
    expect(unionBox(els, els)).toEqual({ x: 0, y: 0, w: 250, h: 150 });
  });

  it('pickSnap 找最近吸附点并尊重容差', () => {
    expect(pickSnap(103, [0, 100, 200], 5)).toBe(100);
    expect(pickSnap(110, [0, 100, 200], 5)).toBeNull();
  });

  it('isDarkFill 只认 6 位 hex 且按亮度判断', () => {
    expect(isDarkFill('#26302b')).toBe(true);
    expect(isDarkFill('#ffffff')).toBe(false);
    expect(isDarkFill('none')).toBe(false);
  });

  it('arrowEnds 用形状边界而不是中心，连线不钻进形状', () => {
    const els = [shape(), shape({ id: 'b', type: 'rect', x: 300, y: 0, w: 100, h: 60 })];
    const arrow = shape({ id: 'ar', type: 'arrow', from: 'a', to: 'b' });
    const ends = arrowEnds(arrow, els);
    expect(ends.x1).toBeCloseTo(100);
    expect(ends.x2).toBeCloseTo(300);
  });

  it('elBox 对自由画笔按点集取包围盒', () => {
    const draw = shape({ type: 'draw', points: [10, 20, 80, 90] } as Partial<BoardEl>);
    expect(elBox(draw, [draw])).toEqual({ x: 10, y: 20, w: 70, h: 70 });
  });
});
