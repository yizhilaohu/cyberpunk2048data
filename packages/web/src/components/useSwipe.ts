import { useEffect, type RefObject } from 'react';

export interface SwipeHandlers {
  /** 手指往左划（看下一个）。 */
  onLeft?(): void;
  /** 手指往右划（看上一个）。 */
  onRight?(): void;
  /** 手指往下划。 */
  onDown?(dy: number): void;
  /** 往下拖动的过程中（用来让抽屉跟手）；松手时传 null。 */
  onDrag?(dy: number | null): void;
  /** 只认从这些元素里开始的拖动（CSS 选择器）。 */
  only?: string;
}

/** 从这些元素里开始的拖动不算翻页（它们自己要横向滚动或拖动）。 */
const IGNORE = '[data-noswipe], input, textarea, select, [contenteditable="true"]';

/**
 * 触屏上的横划和下划。只认手指（pointerType 为 touch），鼠标拖动不触发。
 * 横划：水平移动超过 56 像素、而且明显比竖直移动大；下划：竖直往下超过 80 像素、而且明显比水平移动大。
 */
export function useSwipe(ref: RefObject<HTMLElement | null>, h: SwipeHandlers): void {
  useEffect(() => {
    // 监听挂在 document 上、事件发生时再取 ref：元素晚于这个钩子出现（例如预览面板打开以后）也能用。
    let start: { x: number; y: number; t: number; id: number } | null = null;
    let dragging = false;
    const down = (e: PointerEvent) => {
      const t = e.target as Element | null;
      const el = ref.current;
      if (!el || !(t instanceof Node) || !el.contains(t)) return;
      if (e.pointerType !== 'touch' || t?.closest?.(IGNORE)) return;
      if (h.only && !t?.closest?.(h.only)) return;
      start = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId };
      dragging = false;
    };
    const move = (e: PointerEvent) => {
      if (!start || e.pointerId !== start.id || !h.onDrag) return;
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      if (dy > 8 && dy > Math.abs(dx) * 1.2) {
        dragging = true;
        h.onDrag(dy);
      }
    };
    const up = (e: PointerEvent) => {
      if (!start || e.pointerId !== start.id) return;
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      const quick = performance.now() - start.t < 800;
      start = null;
      if (dy > 80 && dy > Math.abs(dx) * 1.2 && h.onDown) {
        // 先关，再放开跟手的位移：抽屉从手指松开的位置继续滑出去，不会先跳回原位。
        h.onDown(dy);
        if (dragging) h.onDrag?.(null);
        return;
      }
      if (dragging) h.onDrag?.(null);
      if (!quick || Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      if (dx < 0) h.onLeft?.();
      else h.onRight?.();
    };
    const cancel = () => {
      if (dragging) h.onDrag?.(null);
      start = null;
      dragging = false;
    };
    document.addEventListener('pointerdown', down);
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', cancel);
    return () => {
      document.removeEventListener('pointerdown', down);
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', cancel);
    };
  }, [ref, h]);
}
