/**
 * 全景轨道图的画布。用 Canvas 2D 画（不加依赖）：4,649 个节点、约 900 行，SVG 要虚拟化才流畅，画布一帧全画也只要几毫秒。
 *
 * - 横轴年份，纵轴是「道」（见 lib/orbit-layout.ts）。左边一栏写带名（放大后写每行的门槛名），顶上一条年份轴，都固定不动。
 * - 缩小看密度（节点画成小方块），放大到每道 14 像素以上才写节点名。
 * - 行内的线（阶梯、门槛和挂接事件之间）一直画；跨行的线只在选中一个节点时画（它的来路和去路）。
 * - 叠加层：我的专业方向（相关的轨道高亮，其余变淡）、现状（三种颜色）。
 * - 操作：拖动平移；滚轮上下移动、Shift+滚轮左右移动；Ctrl/⌘+滚轮或双指捏合缩放；双击放大。
 *   键盘：方向键平移、加减号缩放、0 适配全部；准星（画布中心最近的节点）随平移移动，回车打开它的预览，Esc 取消选中。
 */
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { useData } from '../data/DataContext.tsx';
import type { OrbitBanding } from '../lib/bundle.ts';
import type { GraphModel } from '../lib/model.ts';
import { clampView, fitView, layoutOrbits, zoomView, YEAR_MAX, YEAR_MIN, type OrbitLayout, type OrbitView } from '../lib/orbit-layout.ts';
import { relationKey, statusKey, typeKey } from '../lib/vocab.ts';

export const GUTTER = 176;
export const AXIS = 30;
const MAX_KY = 48;
const LABEL_KY = 14;

export interface OrbitMapHandle {
  zoomBy(f: number): void;
  fit(): void;
  focusNode(i: number): void;
}

export interface OrbitMapProps {
  banding: OrbitBanding;
  /** 选中的节点（画它的跨行连线）。 */
  selected: number | null;
  onSelect(i: number | null): void;
  /** 打开预览。 */
  onOpen(i: number): void;
  /** 我的专业方向：节点是否相关；不开叠加层时为 null。 */
  mine: ((i: number) => boolean) | null;
  /** 现状叠加层。 */
  status: boolean;
  /** 打开时先定位到这个节点。 */
  initialFocus: number | null;
  onZoomChange?(z: number): void;
  handle?: Ref<OrbitMapHandle>;
}

interface Prepared {
  layout: OrbitLayout;
  /** 按上沿排好的行。 */
  rowsByTop: number[];
  rowTops: number[];
  year: Float32Array;
  lo: Float32Array;
  hi: Float32Array;
  lane: Float32Array;
  /** 行 → 两端都在这一行里的连线。 */
  rowEdges: number[][];
  /** 节点 → 同一行同一道里下一个节点的年份（写名字时用来算还有多宽），没有为 Infinity。 */
  nextYear: Float32Array;
  rowOf: Int32Array;
}

function prepare(m: GraphModel, banding: OrbitBanding): Prepared {
  const b = m.bundle.nodes;
  const rows = m.bundle.derived.orbits.rows;
  const layout = layoutOrbits(rows, banding, m.n, (i) => b.year[i] ?? YEAR_MIN);
  const year = new Float32Array(m.n);
  const lo = new Float32Array(m.n).fill(NaN);
  const hi = new Float32Array(m.n).fill(NaN);
  const lane = new Float32Array(m.n);
  const rowOf = new Int32Array(m.n).fill(-1);
  for (let i = 0; i < m.n; i++) {
    year[i] = b.year[i] ?? YEAR_MIN;
    const a = b.yearMin[i];
    const c = b.yearMax[i];
    if (a !== null && a !== undefined && c !== null && c !== undefined && c > a) {
      lo[i] = a;
      hi[i] = c;
    }
    lane[i] = layout.nodeLane[i] ?? -1;
  }
  rows.forEach((r, ri) => r.nodes.forEach((i) => (rowOf[i] = ri)));
  const rowEdges: number[][] = rows.map(() => []);
  const e = m.bundle.edges;
  for (let k = 0; k < e.from.length; k++) {
    const ra = rowOf[e.from[k]!]!;
    if (ra >= 0 && ra === rowOf[e.to[k]!]) rowEdges[ra]!.push(k);
  }
  const nextYear = new Float32Array(m.n).fill(Infinity);
  for (const r of rows) {
    const lastInLane = new Map<number, number>();
    for (const i of r.nodes) {
      const l = lane[i]!;
      const prev = lastInLane.get(l);
      if (prev !== undefined) nextYear[prev] = year[i]!;
      lastInLane.set(l, i);
    }
  }
  const rowsByTop = rows.map((_, k) => k).sort((a, c) => layout.rowTop[a]! - layout.rowTop[c]!);
  return { layout, rowsByTop, rowTops: rowsByTop.map((r) => layout.rowTop[r]!), year, lo, hi, lane, rowEdges, nextYear, rowOf };
}

/** 第一个下沿大于 lane 的行在 rowsByTop 里的位置。 */
function firstRowBelow(p: Prepared, lane: number): number {
  let a = 0;
  let c = p.rowsByTop.length;
  while (a < c) {
    const mid = (a + c) >> 1;
    const r = p.rowsByTop[mid]!;
    if (p.layout.rowTop[r]! + p.layout.rowLanes[r]! <= lane) a = mid + 1;
    else c = mid;
  }
  return a;
}

interface Palette {
  surface: string;
  surface2: string;
  plane: string;
  ink: string;
  ink2: string;
  ink3: string;
  line: string;
  line2: string;
  accent: string;
  accentWash: string;
  sim: string;
  good: string;
  warn: string;
  pre: string;
  pro: string;
  inh: string;
  mut: string;
  font: string;
}

function readPalette(): Palette {
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string, f: string) => cs.getPropertyValue(n).trim() || f;
  return {
    surface: v('--surface', '#fff'),
    surface2: v('--surface-2', '#f1f1ee'),
    plane: v('--plane', '#f6f6f4'),
    ink: v('--ink', '#191919'),
    ink2: v('--ink-2', '#5f5f5f'),
    ink3: v('--ink-3', '#8a8a8a'),
    line: v('--line', '#e4e4e0'),
    line2: v('--line-2', '#c9c9c4'),
    accent: v('--accent', '#1b64be'),
    accentWash: v('--accent-wash', '#e8f1fc'),
    sim: v('--sim', '#6a4ce2'),
    good: v('--good', '#0aac23'),
    warn: v('--warn', '#fbb315'),
    pre: v('--rel-pre', '#257de0'),
    pro: v('--rel-fac', '#00b894'),
    inh: v('--rel-inh', '#f47230'),
    mut: v('--rel-mut', '#c43b8f'),
    font: v('--sans', 'system-ui, sans-serif'),
  };
}

function truncate(ctx: CanvasRenderingContext2D, text: string, width: number): string {
  if (width <= 8) return '';
  if (ctx.measureText(text).width <= width) return text;
  let a = 0;
  let c = text.length;
  while (a < c) {
    const mid = (a + c + 1) >> 1;
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= width) a = mid;
    else c = mid - 1;
  }
  return a > 0 ? `${text.slice(0, a)}…` : '';
}

export function OrbitMap({ banding, selected, onSelect, onOpen, mine, status, initialFocus, onZoomChange, handle }: OrbitMapProps) {
  const { model } = useData();
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const prep = useMemo(() => prepare(model, banding), [model, banding]);
  const size = useRef({ w: 0, h: 0, dpr: 1 });
  const view = useRef<OrbitView | null>(null);
  const fitRef = useRef<OrbitView | null>(null);
  const dirty = useRef(true);
  const pal = useRef<Palette | null>(null);
  const [hover, setHover] = useState<{ i: number; x: number; y: number } | null>(null);
  const [focused, setFocused] = useState(false);
  const target = useRef<number | null>(null);
  const firstDraw = useRef<number | null>(null);
  const t0 = useRef(performance.now());
  const frames = useRef<number[]>([]);
  const props = useRef({ selected, mine, status, focused, hover: hover?.i ?? null });
  props.current = { selected, mine, status, focused, hover: hover?.i ?? null };

  const rowMine = useMemo(() => {
    if (!mine) return null;
    const rows = model.bundle.derived.orbits.rows;
    return rows.map((r) => r.nodes.some(mine));
  }, [model, mine]);
  const rowMineRef = useRef(rowMine);
  rowMineRef.current = rowMine;

  const invalidate = useCallback(() => {
    dirty.current = true;
  }, []);
  useEffect(invalidate, [selected, mine, status, focused, hover, rowMine, invalidate]);

  const plotW = () => Math.max(1, size.current.w - GUTTER);
  const plotH = () => Math.max(1, size.current.h - AXIS);

  const setView = useCallback(
    (v: OrbitView) => {
      const c = clampView(v, prep.layout, plotW(), plotH());
      const prev = view.current;
      view.current = c;
      dirty.current = true;
      if (onZoomChange && fitRef.current && (!prev || prev.ky !== c.ky)) onZoomChange(c.ky / fitRef.current.ky);
    },
    [prep, onZoomChange],
  );

  const centerOn = useCallback(
    (i: number, ky = 18) => {
      const fit = fitRef.current;
      if (!fit) return;
      const z = zoomView(fit, ky / fit.ky, 0, 0, fit, MAX_KY);
      setView({ ...z, x0: prep.year[i]! - plotW() / 2 / z.kx, y0: prep.lane[i]! - plotH() / 2 / z.ky });
    },
    [prep, setView],
  );

  useImperativeHandle(
    handle,
    () => ({
      zoomBy: (f: number) => {
        if (view.current && fitRef.current) setView(zoomView(view.current, f, plotW() / 2, plotH() / 2, fitRef.current, MAX_KY));
      },
      fit: () => fitRef.current && setView(fitRef.current),
      focusNode: (i: number) => centerOn(i),
    }),
    [setView, centerOn],
  );

  // 尺寸：跟着容器变；第一次有尺寸时适配全部，有要定位的节点就放大到它。
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const resize = () => {
      const r = el.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      size.current = { w: Math.floor(r.width), h: Math.floor(r.height), dpr };
      const c = canvas.current!;
      c.width = Math.floor(r.width * dpr);
      c.height = Math.floor(r.height * dpr);
      c.style.width = `${Math.floor(r.width)}px`;
      c.style.height = `${Math.floor(r.height)}px`;
      const fit = fitView(prep.layout, plotW(), plotH());
      const firstTime = !fitRef.current;
      fitRef.current = fit;
      if (firstTime || !view.current) {
        view.current = fit;
        if (initialFocus !== null && initialFocus >= 0) centerOn(initialFocus);
        else onZoomChange?.(1);
      } else setView(view.current);
      dirty.current = true;
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prep]);

  // 分带方式变了：重新适配。
  useEffect(() => {
    if (fitRef.current && view.current) {
      fitRef.current = fitView(prep.layout, plotW(), plotH());
      if (selected !== null) centerOn(selected);
      else setView(fitRef.current);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prep]);

  // 画。
  useEffect(() => {
    let raf = 0;
    let last = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (!dirty.current || !view.current) return;
      dirty.current = false;
      const t = performance.now();
      draw();
      const dt = performance.now() - t;
      if (firstDraw.current === null) {
        firstDraw.current = performance.now() - t0.current;
        canvas.current?.setAttribute('data-first-draw-ms', firstDraw.current.toFixed(1));
      }
      frames.current.push(dt);
      if (frames.current.length > 120) frames.current.shift();
      if (now - last > 500) {
        last = now;
        const f = frames.current;
        const avg = f.reduce((a, b) => a + b, 0) / Math.max(1, f.length);
        canvas.current?.setAttribute('data-draw-ms', avg.toFixed(2));
        canvas.current?.setAttribute('data-draw-max-ms', Math.max(0, ...f).toFixed(2));
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prep]);

  function draw() {
    const c = canvas.current;
    const v = view.current;
    if (!c || !v) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    pal.current ??= readPalette();
    const P = pal.current;
    const { w, h, dpr } = size.current;
    const { selected: sel, mine: mineFn, status: st, focused: foc, hover: hv } = props.current;
    const rm = rowMineRef.current;
    const L = prep.layout;
    const b = model.bundle.nodes;
    const rows = model.bundle.derived.orbits.rows;
    const sx = (y: number) => GUTTER + (y - v.x0) * v.kx;
    const sy = (l: number) => AXIS + (l - v.y0) * v.ky;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = P.surface;
    ctx.fillRect(0, 0, w, h);

    const laneTop = v.y0;
    const laneBottom = v.y0 + plotH() / v.ky;
    ctx.save();
    ctx.beginPath();
    ctx.rect(GUTTER, AXIS, w - GUTTER, h - AXIS);
    ctx.clip();

    // 带：隔一个带铺一层很浅的底色；带头一条细线。
    L.bands.forEach((band, k) => {
      if (band.bottom < laneTop || band.top > laneBottom) return;
      if (k % 2 === 1) {
        ctx.fillStyle = P.plane;
        ctx.fillRect(GUTTER, sy(band.top), w - GUTTER, (band.bottom - band.top) * v.ky);
      }
      ctx.fillStyle = P.line;
      ctx.fillRect(GUTTER, Math.round(sy(band.top)), w - GUTTER, 1);
    });

    // 年份竖线。
    for (let y = YEAR_MIN; y <= YEAR_MAX; y++) {
      const x = Math.round(sx(y)) + 0.5;
      if (x < GUTTER || x > w) continue;
      if (y % 5 !== 0 && v.kx < 28) continue;
      ctx.fillStyle = y % 5 === 0 ? `${P.line}cc` : `${P.line}77`;
      ctx.fillRect(x, AXIS, 1, h - AXIS);
    }

    const first = firstRowBelow(prep, laneTop);
    const visibleRows: number[] = [];
    for (let k = first; k < prep.rowsByTop.length; k++) {
      const r = prep.rowsByTop[k]!;
      if (L.rowTop[r]! > laneBottom) break;
      visibleRows.push(r);
    }

    // 叠加层「我的专业方向」：相关的轨道铺一层淡主色。选中节点所在的行加一层浅灰。
    for (const r of visibleRows) {
      const top = sy(L.rowTop[r]!);
      const hgt = Math.max(1, L.rowLanes[r]! * v.ky);
      if (rm && rm[r]) {
        ctx.fillStyle = P.accentWash;
        ctx.fillRect(GUTTER, top, w - GUTTER, hgt);
      }
      if (sel !== null && prep.rowOf[sel] === r) {
        ctx.fillStyle = `${P.sim}1f`;
        ctx.fillRect(GUTTER, top, w - GUTTER, hgt);
      }
      if (v.ky >= 10) {
        ctx.fillStyle = `${P.line}aa`;
        ctx.fillRect(GUTTER, Math.round(top + hgt) - 0.5, w - GUTTER, 0.5);
      }
    }

    const dim = (i: number) => (mineFn ? !mineFn(i) : false);
    const big = v.ky >= 3;
    const radius = Math.max(1.4, Math.min(5.5, v.ky * 0.3));

    // 行内的线。
    ctx.lineWidth = big ? 1.1 : 0.6;
    for (const r of visibleRows) {
      const faded = rm ? !rm[r] : false;
      // 缩小时线只是一道淡淡的轨迹，放大后才是看得清的连线。
      ctx.strokeStyle = faded ? `${P.line2}33` : big ? P.line2 : `${P.line2}66`;
      ctx.beginPath();
      for (const k of prep.rowEdges[r]!) {
        const a = model.bundle.edges.from[k]!;
        const z = model.bundle.edges.to[k]!;
        const x1 = sx(prep.year[a]!);
        const y1 = sy(prep.lane[a]!);
        const x2 = sx(prep.year[z]!);
        const y2 = sy(prep.lane[z]!);
        ctx.moveTo(x1, y1);
        if (Math.abs(y1 - y2) < 0.5) ctx.lineTo(x2, y2);
        else ctx.bezierCurveTo((x1 + x2) / 2, y1, (x1 + x2) / 2, y2, x2, y2);
      }
      ctx.stroke();
    }

    // 年份区间：淡主色的胶囊，垫在节点下面，和连线（灰色细线）区分开。
    if (v.ky >= 4) {
      const hgt = Math.max(2, Math.min(6, v.ky * 0.32));
      for (const r of visibleRows) {
        for (const i of rows[r]!.nodes) {
          if (Number.isNaN(prep.lo[i]!)) continue;
          const yy = sy(prep.lane[i]!);
          const x1 = sx(prep.lo[i]!);
          const x2 = sx(prep.hi[i]!);
          ctx.fillStyle = dim(i) ? `${P.accent}10` : `${P.accent}26`;
          ctx.beginPath();
          ctx.roundRect(x1, yy - hgt / 2, Math.max(hgt, x2 - x1), hgt, hgt / 2);
          ctx.fill();
        }
      }
    }

    // 节点。门槛：紫色圆角方块；里程碑：灰色实心圆；事件：空心圆。现状叠加层：已达成绿、已起步黄、尚无迹象灰。
    const statusColor = (s: string) => {
      const k = statusKey(s);
      return k === 'done' ? P.good : k === 'started' ? P.warn : P.line2;
    };
    for (const r of visibleRows) {
      for (const i of rows[r]!.nodes) {
        const x = sx(prep.year[i]!);
        if (x < GUTTER - 6 || x > w + 6) continue;
        const y = sy(prep.lane[i]!);
        const t = typeKey(b.type[i]!);
        const faded = dim(i);
        const color = st ? statusColor(b.status[i]!) : t === 'th' ? P.sim : t === 'ev' ? P.ink2 : P.ink3;
        ctx.globalAlpha = faded ? 0.22 : 1;
        if (!big) {
          const s = Math.max(1.6, v.ky * 0.9);
          ctx.fillStyle = color;
          ctx.fillRect(x - 1, y - s / 2, t === 'th' ? 2.6 : 2, s);
          continue;
        }
        if (t === 'th') {
          ctx.fillStyle = color;
          const s = radius * 1.8;
          ctx.beginPath();
          ctx.roundRect(x - s / 2, y - s / 2, s, s, Math.min(2, s / 4));
          ctx.fill();
        } else if (t === 'ev') {
          ctx.beginPath();
          ctx.arc(x, y, radius * 0.9, 0, Math.PI * 2);
          ctx.fillStyle = P.surface;
          ctx.fill();
          ctx.lineWidth = Math.max(1.2, radius * 0.38);
          ctx.strokeStyle = color;
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.arc(x, y, radius * 0.85, 0, Math.PI * 2);
          ctx.fillStyle = color;
          ctx.fill();
        }
      }
    }
    ctx.globalAlpha = 1;

    // 选中节点：跨行的来路和去路。
    if (sel !== null && sel >= 0) {
      const xs = sx(prep.year[sel]!);
      const ys = sy(prep.lane[sel]!);
      const ends: number[] = [];
      const drawEdge = (k: number, other: number, out: boolean) => {
        const rel = relationKey(model.bundle.edges.relation[k]!);
        const xo = sx(prep.year[other]!);
        const yo = sy(prep.lane[other]!);
        ctx.strokeStyle = rel === 'pre' ? P.pre : rel === 'inh' ? P.inh : rel === 'pro' ? P.pro : rel === 'mut' ? P.mut : P.ink3;
        ctx.lineWidth = rel === 'pre' ? 2 : 1.5;
        ctx.setLineDash(rel === 'inh' ? [5, 4] : rel === 'mut' ? [3, 3] : []);
        const [x1, y1, x2, y2] = out ? [xs, ys, xo, yo] : [xo, yo, xs, ys];
        const bend = Math.max(30, Math.abs(x2 - x1) * 0.4);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.bezierCurveTo(x1 + bend, y1, x2 - bend, y2, x2, y2);
        ctx.stroke();
        // 箭头：画在终点前；互斥不分方向，两头都画。
        ctx.setLineDash([]);
        ctx.fillStyle = ctx.strokeStyle;
        ctx.beginPath();
        ctx.moveTo(x2 - 1, y2);
        ctx.lineTo(x2 - 8, y2 - 4);
        ctx.lineTo(x2 - 8, y2 + 4);
        ctx.closePath();
        ctx.fill();
        if (rel === 'mut') {
          ctx.beginPath();
          ctx.moveTo(x1 + 1, y1);
          ctx.lineTo(x1 + 8, y1 - 4);
          ctx.lineTo(x1 + 8, y1 + 4);
          ctx.closePath();
          ctx.fill();
        }
        ends.push(other);
      };
      for (const k of model.inEdges[sel] ?? []) {
        const o = model.bundle.edges.from[k]!;
        if (prep.rowOf[o] !== prep.rowOf[sel]) drawEdge(k, o, false);
      }
      for (const k of model.outEdges[sel] ?? []) {
        const o = model.bundle.edges.to[k]!;
        if (prep.rowOf[o] !== prep.rowOf[sel]) drawEdge(k, o, true);
      }
      ctx.setLineDash([]);
      for (const o of ends) {
        ctx.beginPath();
        ctx.arc(sx(prep.year[o]!), sy(prep.lane[o]!), Math.max(4, radius + 2), 0, Math.PI * 2);
        ctx.strokeStyle = P.ink2;
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(xs, ys, Math.max(6, radius + 4), 0, Math.PI * 2);
      ctx.strokeStyle = P.ink;
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // 节点名：放大到每道 14 像素以上才写，宽度到同一道的下一个节点为止。
    if (v.ky >= LABEL_KY) {
      const size = v.ky >= 22 ? 13 : 12;
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      for (const r of visibleRows) {
        for (const i of rows[r]!.nodes) {
          const x = sx(prep.year[i]!);
          // 点在画面左边外面的不写，免得只剩半截字。
          if (x < GUTTER - 2 || x > w) continue;
          const next = prep.nextYear[i]!;
          const room = (Number.isFinite(next) ? sx(next) : w) - x - radius * 2 - 10;
          const isSel = i === sel;
          ctx.font = `${isSel ? '600 ' : ''}${size}px ${P.font}`;
          const text = truncate(ctx, b.name[i] || b.id[i]!, isSel ? 360 : Math.min(room, 260));
          if (!text) continue;
          const tx = x + radius + 5;
          const ty = sy(prep.lane[i]!) + 0.5;
          // 白色描边垫底，压在线和区间上也看得清。
          ctx.strokeStyle = P.surface;
          ctx.lineWidth = 3;
          ctx.strokeText(text, tx, ty);
          ctx.fillStyle = dim(i) ? `${P.ink3}88` : isSel ? P.ink : P.ink2;
          ctx.fillText(text, tx, ty);
        }
      }
    }

    // 准星：键盘聚焦时，离画布中心最近的节点画一个虚线圈，回车打开它。
    if (foc) {
      const tgt = nearest(GUTTER + plotW() / 2, AXIS + plotH() / 2, Infinity);
      target.current = tgt;
      if (tgt !== null) {
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.arc(sx(prep.year[tgt]!), sy(prep.lane[tgt]!), Math.max(8, radius + 6), 0, Math.PI * 2);
        ctx.strokeStyle = P.accent;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    if (hv !== null && hv !== sel) {
      ctx.beginPath();
      ctx.arc(sx(prep.year[hv]!), sy(prep.lane[hv]!), Math.max(5, radius + 3), 0, Math.PI * 2);
      ctx.strokeStyle = P.accent;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.restore();

    // 左栏：带名；放大后写每行的门槛名或时间线名。
    ctx.fillStyle = P.surface;
    ctx.fillRect(0, AXIS, GUTTER, h - AXIS);
    ctx.fillStyle = P.line;
    ctx.fillRect(GUTTER - 1, AXIS, 1, h - AXIS);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, AXIS, GUTTER - 1, h - AXIS);
    ctx.clip();
    ctx.textBaseline = 'middle';
    // 吸顶的带名占着最上面一条（带头滚出去以后），这一条里不写行名。
    const stickyBottom = AXIS + 24;
    if (v.ky >= 12) {
      ctx.font = `12px ${P.font}`;
      for (const r of visibleRows) {
        const row = rows[r]!;
        const top = sy(L.rowTop[r]!);
        const band = L.bands[L.rowBand[r] !== undefined ? L.bands.findIndex((x) => x.index === L.rowBand[r]) : -1];
        if (band && sy(band.top) + v.ky < AXIS + 12 && top + v.ky / 2 < stickyBottom) continue;
        const text = row.kind === 'th' ? b.name[row.anchor] || b.id[row.anchor]! : `时间线 · ${model.directionById.get(model.bundle.derived.timelines[row.timeline]!.key)?.title ?? model.bundle.derived.timelines[row.timeline]!.key}`;
        ctx.fillStyle = rm && !rm[r] ? P.ink3 : row.kind === 'th' ? P.ink2 : P.sim;
        ctx.fillText(truncate(ctx, text, GUTTER - 28), 18, top + v.ky / 2 + 0.5);
      }
    }
    L.bands.forEach((band, k) => {
      const top = sy(band.top);
      const bottom = sy(band.bottom);
      if (bottom < AXIS || top > h) return;
      // 带的色条：左边一条细竖线，隔一个带深浅交替。
      ctx.fillStyle = k % 2 ? P.line2 : P.ink3;
      ctx.fillRect(6, Math.max(AXIS, top + 2), 3, Math.max(1, Math.min(h, bottom) - Math.max(AXIS, top + 2)));
      const hgt = bottom - top;
      if (v.ky >= 12) {
        // 放大以后：带名写在带头那两道里，跟着带滚，到带底为止。
        const y = Math.min(Math.max(top + v.ky, AXIS + 12), bottom - 8);
        ctx.fillStyle = P.surface;
        ctx.fillRect(12, y - 10, GUTTER - 14, 20);
        ctx.font = `600 12px ${P.font}`;
        ctx.fillStyle = P.ink;
        ctx.fillText(truncate(ctx, band.title, GUTTER - 30), 16, y);
      } else if (hgt >= 13) {
        ctx.font = `${hgt >= 30 ? '600 ' : ''}12px ${P.font}`;
        ctx.fillStyle = P.ink;
        const y = Math.min(Math.max(top + Math.min(hgt / 2, 14), AXIS + 10), bottom - 6);
        ctx.fillText(truncate(ctx, band.title, GUTTER - 52), 16, y);
        ctx.font = `11px ${P.font}`;
        ctx.fillStyle = P.ink3;
        ctx.textAlign = 'right';
        ctx.fillText(String(band.rows.length), GUTTER - 10, y);
        ctx.textAlign = 'left';
      }
    });
    ctx.restore();

    // 顶上的年份轴。
    ctx.fillStyle = P.surface;
    ctx.fillRect(0, 0, w, AXIS);
    ctx.fillStyle = P.line;
    ctx.fillRect(0, AXIS - 1, w, 1);
    ctx.font = `11.5px ${P.font}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    const every = v.kx >= 34 ? 1 : v.kx >= 16 ? 2 : 5;
    for (let y = YEAR_MIN; y <= YEAR_MAX; y++) {
      const x = sx(y);
      if (x < GUTTER + 10 || x > w - 10) continue;
      const major = y % 5 === 0 || y === YEAR_MIN;
      ctx.fillStyle = major ? P.ink3 : P.line2;
      ctx.fillRect(Math.round(x), AXIS - (major ? 7 : 4), 1, major ? 7 : 4);
      if (y % every === 0 || (every === 5 && y === YEAR_MIN)) {
        ctx.fillStyle = major ? P.ink2 : P.ink3;
        ctx.fillText(String(y), x, 12);
      }
    }
    ctx.textAlign = 'left';
    ctx.font = `600 11.5px ${P.font}`;
    ctx.fillStyle = P.ink2;
    ctx.fillText(banding.label.replace(/^按/, ''), 16, 12);
  }

  /** 屏幕坐标附近最近的节点（maxDist 像素以内）。 */
  function nearest(px: number, py: number, maxDist = 9): number | null {
    const v = view.current;
    if (!v) return null;
    const laneAt = v.y0 + (py - AXIS) / v.ky;
    const reach = Math.max(maxDist === Infinity ? plotH() / 2 : maxDist, 1) / v.ky;
    const rows = model.bundle.derived.orbits.rows;
    let best: number | null = null;
    let bestD = maxDist === Infinity ? Infinity : maxDist * maxDist;
    for (let k = firstRowBelow(prep, laneAt - reach); k < prep.rowsByTop.length; k++) {
      const r = prep.rowsByTop[k]!;
      if (prep.layout.rowTop[r]! > laneAt + reach) break;
      for (const i of rows[r]!.nodes) {
        const dx = GUTTER + (prep.year[i]! - v.x0) * v.kx - px;
        const dy = AXIS + (prep.lane[i]! - v.y0) * v.ky - py;
        const d = dx * dx + dy * dy;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
    }
    return best;
  }

  // 指针：拖动平移、点击选中、悬停提示、双击放大、滚轮。
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    let drag: { x: number; y: number; v: OrbitView; moved: boolean; id: number } | null = null;
    const pts = new Map<number, { x: number; y: number }>();
    let pinch: { d: number; v: OrbitView } | null = null;
    const local = (e: { clientX: number; clientY: number }) => {
      const r = c.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const down = (e: PointerEvent) => {
      if (!view.current) return;
      c.setPointerCapture(e.pointerId);
      const p = local(e);
      pts.set(e.pointerId, p);
      if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        pinch = { d: Math.hypot(a!.x - b!.x, a!.y - b!.y), v: view.current };
        drag = null;
        return;
      }
      drag = { ...p, v: view.current, moved: false, id: e.pointerId };
    };
    const move = (e: PointerEvent) => {
      const p = local(e);
      if (pts.has(e.pointerId)) pts.set(e.pointerId, p);
      if (pinch && pts.size === 2 && fitRef.current) {
        const [a, b] = [...pts.values()];
        const d = Math.hypot(a!.x - b!.x, a!.y - b!.y);
        const cx = (a!.x + b!.x) / 2 - GUTTER;
        const cy = (a!.y + b!.y) / 2 - AXIS;
        setView(zoomView(pinch.v, d / Math.max(1, pinch.d), cx, cy, fitRef.current, MAX_KY));
        return;
      }
      if (drag && e.pointerId === drag.id) {
        const dx = p.x - drag.x;
        const dy = p.y - drag.y;
        if (!drag.moved && Math.hypot(dx, dy) > 4) drag.moved = true;
        if (drag.moved) {
          setView({ ...drag.v, x0: drag.v.x0 - dx / drag.v.kx, y0: drag.v.y0 - dy / drag.v.ky });
          setHover(null);
        }
        return;
      }
      if (e.pointerType === 'mouse') {
        const i = p.x > GUTTER && p.y > AXIS ? nearest(p.x, p.y) : null;
        setHover((h) => (i === null ? null : h && h.i === i ? h : { i, x: p.x, y: p.y }));
        c.style.cursor = i !== null ? 'pointer' : 'grab';
      }
    };
    const up = (e: PointerEvent) => {
      pts.delete(e.pointerId);
      if (pts.size < 2) pinch = null;
      if (!drag || e.pointerId !== drag.id) return;
      const p = local(e);
      if (!drag.moved && p.x > GUTTER && p.y > AXIS) {
        const i = nearest(p.x, p.y, e.pointerType === 'touch' ? 16 : 9);
        onSelect(i);
        if (i !== null) onOpen(i);
      }
      drag = null;
    };
    const wheel = (e: WheelEvent) => {
      if (!view.current || !fitRef.current) return;
      e.preventDefault();
      const p = local(e);
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? plotH() : 1;
      if (e.ctrlKey || e.metaKey) {
        const f = Math.exp(-e.deltaY * unit * 0.0025);
        setView(zoomView(view.current, f, p.x - GUTTER, p.y - AXIS, fitRef.current, MAX_KY));
      } else {
        const dx = (e.shiftKey ? e.deltaY : e.deltaX) * unit;
        const dy = e.shiftKey ? 0 : e.deltaY * unit;
        setView({ ...view.current, x0: view.current.x0 + dx / view.current.kx, y0: view.current.y0 + dy / view.current.ky });
      }
      setHover(null);
    };
    const dbl = (e: MouseEvent) => {
      if (!view.current || !fitRef.current) return;
      const p = local(e);
      setView(zoomView(view.current, e.shiftKey ? 1 / 2.5 : 2.5, p.x - GUTTER, p.y - AXIS, fitRef.current, MAX_KY));
    };
    const leave = () => setHover(null);
    c.addEventListener('pointerdown', down);
    c.addEventListener('pointermove', move);
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', wheel, { passive: false });
    c.addEventListener('dblclick', dbl);
    c.addEventListener('pointerleave', leave);
    return () => {
      c.removeEventListener('pointerdown', down);
      c.removeEventListener('pointermove', move);
      c.removeEventListener('pointerup', up);
      c.removeEventListener('pointercancel', up);
      c.removeEventListener('wheel', wheel);
      c.removeEventListener('dblclick', dbl);
      c.removeEventListener('pointerleave', leave);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prep, setView, onSelect, onOpen]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const v = view.current;
    const fit = fitRef.current;
    if (!v || !fit) return;
    const stepX = Math.max(1, 120 / v.kx);
    const stepY = Math.max(2, 90 / v.ky);
    let handled = true;
    switch (e.key) {
      case 'ArrowLeft':
        setView({ ...v, x0: v.x0 - stepX });
        break;
      case 'ArrowRight':
        setView({ ...v, x0: v.x0 + stepX });
        break;
      case 'ArrowUp':
        setView({ ...v, y0: v.y0 - stepY });
        break;
      case 'ArrowDown':
        setView({ ...v, y0: v.y0 + stepY });
        break;
      case '+':
      case '=':
        setView(zoomView(v, 1.6, plotW() / 2, plotH() / 2, fit, MAX_KY));
        break;
      case '-':
      case '_':
        setView(zoomView(v, 1 / 1.6, plotW() / 2, plotH() / 2, fit, MAX_KY));
        break;
      case '0':
        setView(fit);
        break;
      case 'Enter':
        if (target.current !== null) {
          onSelect(target.current);
          onOpen(target.current);
        }
        break;
      case 'Escape':
        if (props.current.selected !== null) onSelect(null);
        else handled = false;
        break;
      default:
        handled = false;
    }
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const hb = hover ? model.bundle.nodes : null;
  return (
    <div className="orbit-canvas-wrap" ref={wrap}>
      <canvas
        ref={canvas}
        className="orbit-canvas"
        tabIndex={0}
        role="application"
        aria-roledescription="全景轨道图"
        aria-label="全景轨道图。方向键平移，加号减号缩放，0 适配全部，回车打开准星所指节点的预览，Esc 取消选中。"
        onKeyDown={onKeyDown}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
      />
      {hover && hb ? (
        <div className="orbit-tip" style={{ left: Math.min(hover.x + 14, size.current.w - 260), top: Math.max(4, hover.y - 10) }} role="presentation">
          <span className="orbit-tip-top">
            <span className={`orbit-tip-type type-${typeKey(hb.type[hover.i]!)}`}>{hb.type[hover.i]}</span>
            <span className="num">{hb.year[hover.i]}</span>
            <span className={`status st-${statusKey(hb.status[hover.i]!)}`}>{hb.status[hover.i]}</span>
          </span>
          <span className="orbit-tip-name">{hb.name[hover.i]}</span>
          <span className="orbit-tip-id mono">{hb.id[hover.i]} · 点一下看预览</span>
        </div>
      ) : null}
    </div>
  );
}
