/**
 * 搜索与筛选：搜名字、编号、达成标准，名字命中排前面；按类型、现状、类别、年份、组、方向筛选。
 * 筛选做成可点的标签和下拉，设了的条件在结果上方汇成可逐个去掉的标签。
 * 选了专业方向时默认只在范围内搜，一键扩到全图。结果分批显示。
 */
import { useDeferredValue, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { PageHead, ScopeBar } from '../components/Common.tsx';
import { Icon } from '../components/Icon.tsx';
import { MoreButton, NodeRow } from '../components/NodeRow.tsx';
import { Collapse, Empty, Highlight } from '../components/ui.tsx';
import { useData } from '../data/DataContext.tsx';
import { useScope, useSelection } from '../data/SelectionContext.tsx';
import { directionInfo } from '../lib/model.ts';
import { TIER_LABEL } from '../lib/relevance.ts';
import { EMPTY_FILTER, filterFromParams, filterPredicate, filterToParams, search, snippet, type NodeFilter } from '../lib/search.ts';
import { href, navigate, replaceParams, useRoute } from '../router.ts';

const PAGE = 50;

function valuesOf(vocab: string[] | undefined, present: readonly string[]): string[] {
  const out = [...(vocab ?? [])];
  for (const v of new Set(present)) if (v && !out.includes(v)) out.push(v);
  return out;
}

/** 一组可点的筛选标签（多选）。 */
function FilterChips({ label, values, chosen, onChange }: { label: string; values: string[]; chosen: string[]; onChange(next: string[]): void }) {
  return (
    <div className="filter-group" role="group" aria-label={label}>
      <span className="filter-label">{label}</span>
      <div className="chip-row">
        {values.map((v) => {
          const on = chosen.includes(v);
          return (
            <button key={v} type="button" className={`fchip${on ? ' is-on' : ''}`} aria-pressed={on} onClick={() => onChange(on ? chosen.filter((x) => x !== v) : [...chosen, v])}>
              {on ? <Icon name="check" size={12} /> : null}
              {v}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function FilterField({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="filter-group">
      <label className="filter-label" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
    </div>
  );
}

export function SearchPage() {
  const { model, searchIndex, criteria } = useData();
  const { has, tierOf, trees } = useSelection();
  const { keep, scope } = useScope();
  const route = useRoute();
  const params = route.params;
  const filter = useMemo(() => filterFromParams(params), [params]);
  const tierParam = Number(params.get('tier'));
  const tier = has && (tierParam === 1 || tierParam === 2 || tierParam === 3) ? tierParam : 0;
  const [q, setQ] = useState(params.get('q') ?? '');
  const deferredQ = useDeferredValue(q);
  const query = deferredQ.trim();
  const [shown, setShown] = useState(PAGE);
  const [filtersOpen, setFiltersOpen] = useState(() => typeof window === 'undefined' || !window.matchMedia || window.matchMedia('(min-width: 901px)').matches);
  const inputId = useId();
  const groupId = useId();
  const dirId = useId();
  const filterBodyId = useId();
  const b = model.bundle.nodes;
  const label = (k: string, fallback: string) => model.fieldLabel.get(k) ?? fallback;

  // 搜索词写回地址（不新增历史记录），分享出去的链接能复现结果。
  useEffect(() => {
    const t = setTimeout(() => {
      if ((params.get('q') ?? '') !== q) replaceParams({ q: q.trim() || null });
    }, 300);
    return () => clearTimeout(t);
  }, [q, params]);

  useEffect(() => setShown(PAGE), [deferredQ, params]);

  const setFilter = (f: NodeFilter) => {
    const p = new URLSearchParams();
    if (q.trim()) p.set('q', q.trim());
    const s = params.get('scope');
    if (s) p.set('scope', s);
    if (tier) p.set('tier', String(tier));
    filterToParams(f, p);
    navigate(href('search', p), { replace: true });
  };

  const { results, total } = useMemo(() => {
    const pf = filterPredicate(b, filter);
    const pass = (i: number) => pf(i) && (tier ? tierOf(i) === tier : keep(i));
    if (query) {
      const hits = search(searchIndex, query, pass);
      return { results: hits, total: hits.length };
    }
    const list: { node: number; where: 'name' | 'id' | 'criteria'; rank: 0 | 1 | 2 | 3 }[] = [];
    for (let i = 0; i < model.n; i++) if (pass(i)) list.push({ node: i, where: 'name', rank: 1 });
    const y = b.year;
    list.sort((a, c) => (y[a.node] ?? 9999) - (y[c.node] ?? 9999) || a.node - c.node);
    return { results: list, total: list.length };
  }, [b, filter, tier, tierOf, keep, query, searchIndex, model.n]);

  const allCount = useMemo(() => {
    if (!has || scope === 'all' || tier) return null;
    const pf = filterPredicate(b, filter);
    return query ? search(searchIndex, query, pf).length : b.id.filter((_, i) => pf(i)).length;
  }, [has, scope, tier, b, filter, query, searchIndex]);

  const vocab = model.bundle.vocab;
  const dirOptions = trees.filter((t) => t.kind === 'direction');
  const legacyPresent = [...new Set(b.direction)].filter((d) => !model.directionById.has(d)).sort();

  // 设了的条件，汇成可逐个去掉的标签。
  const active: { key: string; text: string; clear: NodeFilter }[] = [
    ...filter.types.map((v) => ({ key: `t:${v}`, text: v, clear: { ...filter, types: filter.types.filter((x) => x !== v) } })),
    ...filter.statuses.map((v) => ({ key: `s:${v}`, text: v, clear: { ...filter, statuses: filter.statuses.filter((x) => x !== v) } })),
    ...filter.categories.map((v) => ({ key: `c:${v}`, text: v, clear: { ...filter, categories: filter.categories.filter((x) => x !== v) } })),
    ...filter.groups.map((v) => ({ key: `g:${v}`, text: v, clear: { ...filter, groups: filter.groups.filter((x) => x !== v) } })),
    ...filter.directions.map((v) => ({ key: `d:${v}`, text: directionInfo(model, v).title, clear: { ...filter, directions: filter.directions.filter((x) => x !== v) } })),
    ...(filter.yearFrom !== null || filter.yearTo !== null
      ? [{ key: 'y', text: `${filter.yearFrom ?? '…'}–${filter.yearTo ?? '…'} 年`, clear: { ...filter, yearFrom: null, yearTo: null } }]
      : []),
  ];

  const filters = (
    <div className="filter-grid">
      <FilterChips label={label('node_type', '节点类型')} values={valuesOf(vocab.node_type?.values, b.type)} chosen={filter.types} onChange={(v) => setFilter({ ...filter, types: v })} />
      <FilterChips label={label('status', '现状')} values={valuesOf(vocab.status?.values, b.status)} chosen={filter.statuses} onChange={(v) => setFilter({ ...filter, statuses: v })} />
      <FilterChips label={label('category', '类别')} values={valuesOf(vocab.category?.values, b.category)} chosen={filter.categories} onChange={(v) => setFilter({ ...filter, categories: v })} />
      <div className="filter-row">
        <div className="filter-group" role="group" aria-label="年份范围">
          <span className="filter-label">年份</span>
          <div className="year-range">
            <input
              className="input input-sm"
              type="number"
              inputMode="numeric"
              aria-label="从哪一年"
              placeholder="从"
              value={filter.yearFrom ?? ''}
              onChange={(e) => setFilter({ ...filter, yearFrom: e.target.value === '' ? null : Number(e.target.value) })}
            />
            <span className="muted">–</span>
            <input
              className="input input-sm"
              type="number"
              inputMode="numeric"
              aria-label="到哪一年"
              placeholder="到"
              value={filter.yearTo ?? ''}
              onChange={(e) => setFilter({ ...filter, yearTo: e.target.value === '' ? null : Number(e.target.value) })}
            />
          </div>
        </div>
        <FilterField label={label('group', '所属组')} htmlFor={groupId}>
          <select id={groupId} className="select" value={filter.groups[0] ?? ''} onChange={(e) => setFilter({ ...filter, groups: e.target.value ? [e.target.value] : [] })}>
            <option value="">不限</option>
            {valuesOf(vocab.group?.values, b.group).map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        </FilterField>
        <FilterField label="方向（主方向或副方向）" htmlFor={dirId}>
          <select id={dirId} className="select" value={filter.directions[0] ?? ''} onChange={(e) => setFilter({ ...filter, directions: e.target.value ? [e.target.value] : [] })}>
            <option value="">不限</option>
            {dirOptions.flatMap((t) =>
              t.groups.map((g) => (
                <optgroup key={g.id} label={`${t.title} · ${g.title}`}>
                  {g.leaves.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.id} {l.title}
                    </option>
                  ))}
                </optgroup>
              )),
            )}
            {legacyPresent.length ? (
              <optgroup label="旧编号（待重新归类）">
                {legacyPresent.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </select>
        </FilterField>
      </div>
    </div>
  );

  const narrowed = allCount !== null && allCount > total;

  return (
    <div className="page page-search">
      <PageHead
        crumbs={[
          ['概览', href('')],
          [tier ? TIER_LABEL[tier as 1 | 2 | 3] : '搜索与筛选', undefined],
        ]}
        icon="search"
        title={tier ? `${TIER_LABEL[tier as 1 | 2 | 3]}的节点` : '搜索与筛选'}
      />
      <div className="selector-search search-box">
        <Icon name="search" size={18} className="selector-search-icon" />
        <label htmlFor={inputId} className="visually-hidden">
          搜索词
        </label>
        <input
          id={inputId}
          className="input input-lg"
          type="search"
          placeholder="搜名字、编号、达成标准，多个词用空格隔开"
          value={q}
          autoFocus={!tier}
          autoComplete="off"
          onChange={(e) => setQ(e.target.value)}
        />
        {q ? (
          <button type="button" className="icon-btn selector-search-clear" aria-label="清空搜索词" onClick={() => setQ('')}>
            <Icon name="x" size={16} />
          </button>
        ) : null}
      </div>
      {criteria === null ? <p className="search-hint">达成标准还在载入，现在先搜名字和编号。</p> : null}
      {tier ? (
        <p className="search-hint">
          只列{TIER_LABEL[tier as 1 | 2 | 3]}的节点。<a href={href('search', { q: q.trim() || null })}>看全部相关的</a>
        </p>
      ) : (
        <ScopeBar />
      )}

      <section className="card filter-card" aria-label="筛选">
        <div className="filter-head">
          <button type="button" className="expander-btn" aria-expanded={filtersOpen} aria-controls={filterBodyId} onClick={() => setFiltersOpen((o) => !o)}>
            <Icon name="chevron-right" size={14} className="chev" />
            <Icon name="sliders" size={14} />
            筛选
            {active.length ? <span className="filter-count num">{active.length}</span> : null}
          </button>
          {active.length ? (
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setFilter(EMPTY_FILTER)}>
              清除筛选
            </button>
          ) : null}
        </div>
        <Collapse open={filtersOpen} id={filterBodyId}>
          {filters}
        </Collapse>
      </section>

      <section className="card card-flush results-card" aria-label="结果">
        <header className="card-head results-head">
          <p className="results-count" role="status">
            {query ? (
              <>
                「<span className="results-q">{query}</span>」找到 <strong className="num">{total}</strong> 个节点
              </>
            ) : (
              <>
                共 <strong className="num">{total}</strong> 个节点
              </>
            )}
            {narrowed ? (
              <>
                ，全图有 <span className="num">{allCount}</span> 个
              </>
            ) : null}
          </p>
          {narrowed ? (
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => replaceParams({ scope: 'all' })}>
              扩到全图
              <Icon name="arrow-right" size={14} />
            </button>
          ) : null}
        </header>
        {active.length ? (
          <ul className="chip-row active-filters" aria-label="已设的筛选条件">
            {active.map((a) => (
              <li key={a.key}>
                <span className="chip chip-neutral chip-removable">
                  <span>{a.text}</span>
                  <button type="button" className="chip-x" aria-label={`去掉条件：${a.text}`} onClick={() => setFilter(a.clear)}>
                    <Icon name="x" size={12} />
                  </button>
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        {total === 0 ? (
          <div className="results-empty">
            <Empty icon="search" title={query ? `没有找到「${query}」` : '没有符合条件的节点'}>
              <ul className="empty-steps">
                {query ? <li>换个说法、少写几个字，或者直接输入节点编号（例如 N0001）。</li> : null}
                {active.length ? (
                  <li>
                    去掉一些筛选条件，或者{' '}
                    <button type="button" className="linkish" onClick={() => setFilter(EMPTY_FILTER)}>
                      清除全部筛选
                    </button>
                    。
                  </li>
                ) : null}
                {narrowed || (has && scope !== 'all' && !tier) ? (
                  <li>
                    现在只在与您相关的节点里找，可以{' '}
                    <button type="button" className="linkish" onClick={() => replaceParams({ scope: 'all' })}>
                      扩到全图
                    </button>
                    。
                  </li>
                ) : null}
              </ul>
            </Empty>
          </div>
        ) : (
          <ul className="node-list" data-peek-list="">
            {results.slice(0, shown).map((h) => {
              const i = h.node;
              const crit = h.where === 'criteria' && criteria ? criteria[i] : undefined;
              const s = crit ? snippet(crit, query) : null;
              return (
                <NodeRow
                  key={i}
                  node={i}
                  name={query ? <Highlight text={b.name[i] || b.id[i]!} query={query} /> : undefined}
                  below={
                    s ? (
                      <>
                        <span className="snippet-label">{label('criteria', '达成标准')}</span>…{s.before}
                        <mark>{s.hit}</mark>
                        {s.after}…
                      </>
                    ) : undefined
                  }
                />
              );
            })}
          </ul>
        )}
        <MoreButton shown={Math.min(shown, total)} total={total} step={PAGE} onMore={() => setShown((n) => n + PAGE)} />
      </section>
      {query && total > 0 ? <p className="search-hint">排序：编号完全一致的在最前，其次是名字里含搜索词的，再次是编号里含的，最后是只在达成标准里出现的。</p> : null}
    </div>
  );
}
