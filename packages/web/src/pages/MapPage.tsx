/**
 * 全景图：只当地图用，阅读仍靠节点页。桌面上是可拖动缩放的轨道图；窄屏（手机）上是按带汇总的密度图，点进去是该带的门槛列表。
 * 分带方式、叠加层、定位的节点都记在地址里（band、mine、status、focus）。
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Icon } from '../components/Icon.tsx';
import { MoreButton, NodeRow } from '../components/NodeRow.tsx';
import { GUTTER, OrbitMap, type OrbitMapHandle } from '../components/OrbitMap.tsx';
import { usePeek } from '../components/Peek.tsx';
import { Collapse, Seg } from '../components/ui.tsx';
import { useData } from '../data/DataContext.tsx';
import { useSelection } from '../data/SelectionContext.tsx';
import type { OrbitBanding } from '../lib/bundle.ts';
import { YEAR_MAX, YEAR_MIN } from '../lib/orbit-layout.ts';
import { href, nodeHref, replaceParams, useRoute } from '../router.ts';
import { ExploreHead } from '../components/Explore.tsx';
import { linkGroups } from '../lib/graph.ts';

const BANDINGS: { value: OrbitBanding['id']; label: string; title: string }[] = [
  { value: 'group', label: '按组', title: '门槛的所属组；时间线取它的节点里最多的组' },
  { value: 'sector', label: '按产业主线', title: '方向所属的产业主线或社会议题大类' },
  { value: 'discipline', label: '按学科', title: '门槛第一个技能所属的学科；时间线取第一个有技能的节点' },
];

export function useNarrow(query = '(max-width: 720px)'): boolean {
  const [n, setN] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const on = () => setN(mq.matches);
    on();
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, [query]);
  return n;
}

function Toggle({ on, onChange, children, disabled, title }: { on: boolean; onChange(v: boolean): void; children: React.ReactNode; disabled?: boolean; title?: string }) {
  return (
    <button type="button" className={`toggle${on ? ' is-on' : ''}`} aria-pressed={on} disabled={disabled} title={title} onClick={() => onChange(!on)}>
      <span className="toggle-track" aria-hidden="true">
        <span className="toggle-thumb" />
      </span>
      {children}
    </button>
  );
}

export function MapPage() {
  const { model } = useData();
  const { has, inMine } = useSelection();
  const { params } = useRoute();
  const peek = usePeek();
  const narrow = useNarrow();
  const bandId = (params.get('band') as OrbitBanding['id'] | null) ?? 'group';
  const banding = model.bundle.derived.orbits.banding.find((b) => b.id === bandId) ?? model.bundle.derived.orbits.banding[0]!;
  const mineOn = has && params.get('mine') === '1';
  const statusOn = params.get('status') === '1';
  const focusId = params.get('focus');
  const focus = focusId ? (model.indexOf.get(focusId) ?? null) : null;
  const [selected, setSelected] = useState<number | null>(focus);
  const [zoom, setZoom] = useState(1);
  const mapRef = useRef<OrbitMapHandle>(null);
  const mine = useMemo(() => (mineOn ? inMine : null), [mineOn, inMine]);
  const b = model.bundle.nodes;

  // 从别处带着 focus 进来（或改了地址）：选中并定位。
  const lastFocus = useRef<string | null>(focusId);
  useEffect(() => {
    if (focusId === lastFocus.current) return;
    lastFocus.current = focusId;
    if (focus !== null) {
      setSelected(focus);
      mapRef.current?.focusNode(focus);
    }
  }, [focusId, focus]);

  const onSelect = useCallback((i: number | null) => {
    setSelected(i);
    const id = i === null ? null : (model.bundle.nodes.id[i] ?? null);
    lastFocus.current = id;
    replaceParams({ focus: id });
  }, [model]);
  const onOpen = useCallback((i: number) => peek.open(model.bundle.nodes.id[i]!), [peek, model]);

  const groups = selected !== null ? linkGroups(model, selected) : null;
  const ins = groups?.ins.length ?? 0;
  const outs = groups?.outs.length ?? 0;
  const mutexCount = groups?.mutex.length ?? 0;
  const rowOf = selected !== null ? model.orbitRowOf[selected]! : -1;
  const crossIn = selected !== null ? (model.inEdges[selected] ?? []).filter((k) => model.orbitRowOf[model.bundle.edges.from[k]!] !== rowOf).length : 0;
  const crossOut = selected !== null ? (model.outEdges[selected] ?? []).filter((k) => model.orbitRowOf[model.bundle.edges.to[k]!] !== rowOf).length : 0;

  return (
    <div className="page page-map">
      <ExploreHead
        view="map"
        lead={
          narrow
            ? '手机上先看按带汇总的分布：每个带一行，柱子是每年的节点数；点开一个带看它的门槛。完整的轨道图在电脑上看。'
            : '横轴是 2026–2055 年，纵轴分带，带内每一行是一条轨道：一个门槛加它的阶梯和挂接事件，或一条方向时间线。这张图只当地图用：点一个节点先看预览，读内容还是去节点页。'
        }
      />

      <div className="map-toolbar card">
        <div className="map-tools-row">
          <span className="scope-label">
            <Icon name="layers" size={16} />
            分带
          </span>
          <Seg size="sm" label="分带方式" value={banding.id} onChange={(v) => replaceParams({ band: v === 'group' ? null : v })} options={BANDINGS.map((x) => ({ ...x, count: model.bundle.derived.orbits.banding.find((y) => y.id === x.value)?.bands.length }))} />
          <span className="map-tools-sep" aria-hidden="true" />
          <span className="scope-label">叠加</span>
          <Toggle on={mineOn} onChange={(v) => replaceParams({ mine: v ? 1 : null })} disabled={!has} title={has ? '相关的轨道高亮，其余变淡' : '先选专业方向才能用'}>
            我的专业方向
          </Toggle>
          {!has ? (
            <a className="map-tools-hint" href={href('select')}>
              先选专业方向
            </a>
          ) : null}
          <Toggle on={statusOn} onChange={(v) => replaceParams({ status: v ? 1 : null })} title="按现状给节点上色：已达成、已起步、尚无迹象">
            现状
          </Toggle>
          {!narrow ? (
            <span className="map-zoom" role="group" aria-label="缩放">
              <button type="button" className="icon-btn" aria-label="缩小" title="缩小（-）" onClick={() => mapRef.current?.zoomBy(1 / 1.6)}>
                <Icon name="zoom-out" size={16} />
              </button>
              <span className="map-zoom-level num" aria-live="polite">
                {zoom < 1.05 ? '全部' : `×${zoom < 10 ? zoom.toFixed(1) : Math.round(zoom)}`}
              </span>
              <button type="button" className="icon-btn" aria-label="放大" title="放大（+）" onClick={() => mapRef.current?.zoomBy(1.6)}>
                <Icon name="zoom-in" size={16} />
              </button>
              <button type="button" className="icon-btn" aria-label="适配全部" title="适配全部（0）" onClick={() => mapRef.current?.fit()}>
                <Icon name="fit" size={16} />
              </button>
            </span>
          ) : null}
        </div>
        {!narrow ? <MapLegend status={statusOn} mine={mineOn} /> : null}
      </div>

      {narrow ? (
        <BandList banding={banding} mine={mine} />
      ) : (
        <>
          <div className="orbit-stage card">
          {selected !== null ? (
              <div className="map-selection" role="status">
                <span className="map-sel-name">
                  <span className="mono muted">{b.id[selected]}</span> {b.name[selected]}
                </span>
                <span className="map-sel-meta">
                  来路 <span className="num">{ins}</span> · 去路 <span className="num">{outs}</span>
                  {mutexCount ? (
                    <>
                      {' '}· 互斥 <span className="num">{mutexCount}</span>
                    </>
                  ) : null}
                  <span className="muted">（图上画出跨轨道的 {crossIn + crossOut} 条）</span>
                </span>
                <span className="map-sel-actions">
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => mapRef.current?.focusNode(selected)}>
                    <Icon name="locate" size={14} />
                    定位
                  </button>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => onOpen(selected)}>
                    <Icon name="eye" size={14} />
                    预览
                  </button>
                  <a className="btn btn-sm btn-ghost" href={nodeHref(b.id[selected]!)} data-full="">
                    完整页面
                    <Icon name="arrow-right" size={14} />
                  </a>
                  <button type="button" className="icon-btn" aria-label="取消选中" title="取消选中（Esc）" onClick={() => onSelect(null)}>
                    <Icon name="x" size={16} />
                  </button>
                </span>
              </div>
            ) : null}
            <OrbitMap
              banding={banding}
              selected={selected}
              onSelect={onSelect}
              onOpen={onOpen}
              mine={mine}
              status={statusOn}
              initialFocus={focus}
              onZoomChange={setZoom}
              handle={mapRef}
            />
          </div>
          <p className="map-help">
            拖动平移 · 滚轮上下移动，按住 Shift 左右移动 · 按住 Ctrl/⌘ 滚动、双指捏合或双击缩放 · 键盘：先点一下图，方向键平移、+/− 缩放、0 适配全部、回车打开准星所指的节点
          </p>
        </>
      )}
    </div>
  );
}

function MapLegend({ status, mine }: { status: boolean; mine: boolean }) {
  return (
    <div className="map-legend" aria-label="图例">
      {status ? (
        <>
          <span className="lg-item">
            <span className="lg-dot st-done" />
            已达成
          </span>
          <span className="lg-item">
            <span className="lg-dot st-started" />
            已起步
          </span>
          <span className="lg-item">
            <span className="lg-dot st-none" />
            尚无迹象
          </span>
        </>
      ) : (
        <>
          <span className="lg-item">
            <span className="lg-shape lg-th" />
            门槛
          </span>
          <span className="lg-item">
            <span className="lg-shape lg-ms" />
            里程碑
          </span>
          <span className="lg-item">
            <span className="lg-shape lg-ev" />
            事件
          </span>
        </>
      )}
      <span className="lg-item">
        <span className="lg-range" />
        年份上下限
      </span>
      <span className="lg-item">
        <span className="lg-line lg-in" />
        轨道内的线
      </span>
      <span className="lg-item lg-sep">选中节点时：</span>
      <span className="lg-item">
        <span className="lg-line lg-pre" />
        前提
      </span>
      <span className="lg-item">
        <span className="lg-line lg-pro" />
        促进
      </span>
      <span className="lg-item">
        <span className="lg-line lg-inh" />
        抑制
      </span>
      <span className="lg-item">
        <span className="lg-line lg-mut" />
        互斥（不能同时成立）
      </span>
      {mine ? (
        <span className="lg-item">
          <span className="lg-swatch lg-mine" />
          与我相关的轨道
        </span>
      ) : null}
    </div>
  );
}

/** 窄屏的简化版：每个带一行（名字、轨道数、节点数、每年个数的小柱图），点开是该带的门槛列表。 */
function BandList({ banding, mine }: { banding: OrbitBanding; mine: ((i: number) => boolean) | null }) {
  const { model } = useData();
  const rows = model.bundle.derived.orbits.rows;
  const b = model.bundle.nodes;
  const bands = useMemo(
    () =>
      banding.bands.map((band, bi) => {
        const rs = rows.map((_, r) => r).filter((r) => banding.of[r] === bi);
        const perYear = new Array<number>(YEAR_MAX - YEAR_MIN + 1).fill(0);
        let nodes = 0;
        let mineCount = 0;
        for (const r of rs) {
          for (const i of rows[r]!.nodes) {
            nodes++;
            const y = b.year[i];
            if (y !== null && y !== undefined && y >= YEAR_MIN && y <= YEAR_MAX) perYear[y - YEAR_MIN]!++;
            if (mine?.(i)) mineCount++;
          }
        }
        return { band, rows: rs, nodes, perYear, mineCount };
      }),
    [banding, rows, b, mine],
  );
  const peak = Math.max(1, ...bands.flatMap((x) => x.perYear));
  return (
    <ul className="plain band-list">
      {bands.map((x) => (
        <BandItem key={x.band.key} {...x} peak={peak} showMine={!!mine} />
      ))}
    </ul>
  );
}

function BandItem({ band, rows, nodes, perYear, mineCount, peak, showMine }: { band: { key: string; title: string }; rows: number[]; nodes: number; perYear: number[]; mineCount: number; peak: number; showMine: boolean }) {
  const { model } = useData();
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(30);
  const id = useId();
  const all = model.bundle.derived.orbits.rows;
  const thresholds = rows.filter((r) => all[r]!.kind === 'th').map((r) => all[r]!.anchor);
  const timelines = rows.filter((r) => all[r]!.kind === 'tl').length;
  return (
    <li className={`card band-item${showMine && mineCount === 0 ? ' is-faded' : ''}`}>
      <button type="button" className="band-head" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
        <span className="band-title">
          <Icon name="chevron-right" size={14} className="chev" />
          {band.title}
        </span>
        <span className="band-counts">
          <span className="num">{rows.length}</span> 条轨道 · <span className="num">{nodes}</span> 个节点
          {showMine ? (
            <span className="band-mine">
              与我相关 <span className="num">{mineCount}</span>
            </span>
          ) : null}
        </span>
        <span className="band-spark" aria-hidden="true">
          {perYear.map((c, k) => (
            <span key={k} style={{ height: `${Math.max(c ? 8 : 0, (c / peak) * 100)}%` }} />
          ))}
        </span>
        <span className="band-axis num" aria-hidden="true">
          <span>{YEAR_MIN}</span>
          <span>{YEAR_MAX}</span>
        </span>
      </button>
      <Collapse open={open} id={id}>
        <div className="band-body" data-peek-list="">
          <p className="card-note">
            {thresholds.length} 个门槛{timelines ? `、${timelines} 条方向时间线` : ''}，门槛按年份列出：
          </p>
          <ul className="node-list node-list-compact">
            {thresholds.slice(0, limit).map((n) => (
              <NodeRow key={n} node={n} />
            ))}
          </ul>
          <MoreButton shown={Math.min(limit, thresholds.length)} total={thresholds.length} step={30} noun="个门槛" onMore={() => setLimit((l) => l + 30)} />
        </div>
      </Collapse>
    </li>
  );
}

export { GUTTER };
