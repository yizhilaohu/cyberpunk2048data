/**
 * 搜索面板：在任何页面按 `/` 或 Cmd/Ctrl+K 唤出，居中浮层，边输边出结果。
 * 上下键选、回车进入节点页、Esc 关闭；结果里命中的字标出来，命中在达成标准里时带一段上下文。
 */
import { useDeferredValue, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useData } from '../data/DataContext.tsx';
import { useSelection } from '../data/SelectionContext.tsx';
import { topByDegree } from '../lib/graph.ts';
import { directionInfo, yearText } from '../lib/model.ts';
import { search, snippet, type Hit } from '../lib/search.ts';
import { href, navigate, nodeHref } from '../router.ts';
import { tiersText } from './Common.tsx';
import { Icon } from './Icon.tsx';
import { Highlight, Kbd, Seg, TierChip, TypeChip } from './ui.tsx';

const openers = new Set<() => void>();

/** 从别处（顶栏的搜索按钮）打开搜索面板。 */
export function openSearchPalette(): void {
  for (const f of openers) f();
}

function isTyping(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (el as HTMLElement).isContentEditable;
}

export function SearchPalette() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    openers.add(show);
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((o) => !o);
      } else if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !isTyping(document.activeElement)) {
        e.preventDefault();
        setOpen(true);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      openers.delete(show);
      document.removeEventListener('keydown', onKey);
    };
  }, []);
  return open ? <PaletteDialog onClose={() => setOpen(false)} /> : null;
}

const MAX = 10;
const WIDEN_BELOW = 5;

function PaletteDialog({ onClose }: { onClose(): void }) {
  const { model, searchIndex, criteria } = useData();
  const { has, inMine, tiers } = useSelection();
  const [q, setQ] = useState('');
  const [mine, setMine] = useState(has);
  const [active, setActive] = useState(0);
  const deferred = useDeferredValue(q);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const b = model.bundle.nodes;

  // 打开时记住原来的焦点，关上时还回去；背后的页面不滚动。
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    inputRef.current?.focus();
    return () => {
      document.body.style.overflow = overflow;
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  const keep = useMemo(() => (has && mine ? inMine : undefined), [has, mine, inMine]);
  const query = deferred.trim();
  const { hits, total } = useMemo(() => {
    if (!query) return { hits: [] as Hit[], total: 0 };
    const all = search(searchIndex, query, keep);
    return { hits: all.slice(0, MAX), total: all.length };
  }, [query, searchIndex, keep]);
  const suggestions = useMemo(() => (query ? [] : topByDegree(model, keep ?? (() => true), 6)), [query, model, keep]);
  const items = query ? hits.map((h) => h.node) : suggestions;
  // 「与我相关」里结果太少（不到 5 条）时，直接告诉访客全图有多少条，免得以为图里没有。
  const wholeTotal = useMemo(() => (query && keep && total < WIDEN_BELOW ? search(searchIndex, query).length : 0), [query, keep, total, searchIndex]);
  const widen = wholeTotal > total;
  const slots = items.length + (widen ? 1 : 0);

  // 结果换了就回到第一条；结果比原来少时不越界。
  const act = slots ? Math.min(active, slots - 1) : 0;
  const widenNow = () => {
    setMine(false);
    setActive(0);
  };

  const go = (node: number) => {
    onClose();
    navigate(nodeHref(b.id[node]!));
  };
  const goSearchPage = () => {
    onClose();
    navigate(href('search', { q: q.trim() || null, scope: has && !mine ? 'all' : null }));
  };

  const onInputKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (slots === 0) return;
      setActive((a) => (Math.min(a, slots - 1) + (e.key === 'ArrowDown' ? 1 : -1) + slots) % slots);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const n = items[act];
      if (n !== undefined) go(n);
      else if (widen) widenNow();
      else if (q.trim()) goSearchPage();
    }
  };

  // Esc 关闭；Tab 只在面板里转。
  const onDialogKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === 'Tab') {
      const f = [...(dialogRef.current?.querySelectorAll<HTMLElement>('input, button, a[href]') ?? [])].filter((x) => x.getClientRects().length > 0);
      if (f.length === 0) return;
      const first = f[0]!;
      const last = f[f.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  useEffect(() => {
    document.getElementById(`${listId}-${act}`)?.scrollIntoView({ block: 'nearest' });
  }, [act, listId]);

  const hitsByNode = new Map(hits.map((h) => [h.node, h]));

  return (
    <div className="palette-layer" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={dialogRef} className="palette" role="dialog" aria-modal="true" aria-label="搜索节点" onKeyDown={onDialogKey}>
        <div className="palette-input">
          <Icon name="search" size={20} />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded={slots > 0}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={slots ? `${listId}-${act}` : undefined}
            aria-label="搜索节点"
            placeholder="搜节点：名字、编号、达成标准里的词"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setActive(0);
            }}
            onKeyDown={onInputKey}
            spellCheck={false}
            autoComplete="off"
          />
          <Kbd>Esc</Kbd>
        </div>
        {has ? (
          <div className="palette-scope">
            <Seg
              size="sm"
              label="搜索范围"
              value={mine ? 'mine' : 'all'}
              onChange={(v) => {
                setMine(v === 'mine');
                setActive(0);
              }}
              options={[
                { value: 'mine', label: '与我相关' },
                { value: 'all', label: '全图' },
              ]}
            />
            <span className="muted small">{mine ? `只搜${tiersText(tiers)}的节点（在「我的方向」里改）` : `在全部 ${model.n} 个节点里搜`}</span>
          </div>
        ) : null}
        <div className="palette-results">
          {!query ? <div className="palette-group-title">{has && mine ? '与我相关的枢纽节点' : '枢纽节点'}</div> : null}
          {query && items.length === 0 && !widen ? (
            <div className="palette-empty">
              <Icon name="search" size={22} />
              <div>
                <div className="empty-title">没有找到「{query}」</div>
                <div className="empty-body">
                  换个说法、少写几个字，或者直接输入编号（例如 N0001）。
                  {has && mine ? (
                    <>
                      {' '}
                      <button
                        type="button"
                        className="linkish"
                        onClick={() => {
                          setMine(false);
                          setActive(0);
                        }}
                      >
                        在全图里搜
                      </button>
                    </>
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}
          <ul className="palette-list" id={listId} role="listbox" aria-label="搜索结果">
            {items.map((n, k) => {
              const h = hitsByNode.get(n);
              const sn = h?.where === 'criteria' && criteria ? snippet(criteria[n] ?? '', query, 26) : null;
              const dir = directionInfo(model, b.direction[n]!);
              return (
                <li key={n} id={`${listId}-${k}`} role="option" aria-selected={k === act} onMouseMove={() => k !== act && setActive(k)}>
                  <a
                    href={nodeHref(b.id[n]!)}
                    data-full=""
                    tabIndex={-1}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                      e.preventDefault();
                      go(n);
                    }}
                  >
                    <span className="palette-row">
                      <TypeChip type={b.type[n]!} />
                      <span className="palette-name">
                        <Highlight text={b.name[n] || b.id[n]!} query={query} />
                      </span>
                      <TierChip node={n} staticChip />
                      <span className="palette-code mono">
                        <Highlight text={b.id[n]!} query={query} />
                      </span>
                    </span>
                    <span className="palette-context">
                      {sn ? (
                        <>
                          …{sn.before}
                          <mark>{sn.hit}</mark>
                          {sn.after}…
                        </>
                      ) : (
                        <>
                          <span className="num">{yearText(model, n)}</span> · {dir.known ? dir.title : dir.id}
                        </>
                      )}
                    </span>
                  </a>
                </li>
              );
            })}
            {widen ? (
              <li id={`${listId}-${items.length}`} role="option" aria-selected={act === items.length} className="palette-widen-row" onMouseMove={() => act !== items.length && setActive(items.length)}>
                <button type="button" className="palette-widen" tabIndex={-1} onClick={widenNow}>
                  <Icon name="search" size={16} />
                  <span>
                    {items.length === 0 ? (
                      <>与我相关的节点里没有「{query}」，</>
                    ) : (
                      <>
                        与我相关的只有 <span className="num">{total}</span> 条，
                      </>
                    )}
                    全图有 <strong className="num">{wholeTotal}</strong> 条
                  </span>
                  <span className="palette-widen-go">
                    在全图里搜
                    <Icon name="arrow-right" size={14} />
                  </span>
                </button>
              </li>
            ) : null}
          </ul>
        </div>
        <div className="palette-foot">
          <span className="palette-keys">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd> 选择 <Kbd>↵</Kbd> 打开
          </span>
          <button type="button" className="linkish" onClick={goSearchPage}>
            {query ? `在搜索页看全部 ${total} 条` : '去搜索页按条件筛选'}
            <Icon name="arrow-right" size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}
