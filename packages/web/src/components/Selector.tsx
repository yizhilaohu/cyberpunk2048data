/**
 * 专业方向选择器：产业线、学科线、社会议题线三棵可多选的树，各一张卡片，内容全部来自分类表。
 * 勾父项等于勾下面全部，可以再去掉个别（父项显示部分选中）。一个搜索框同时过滤三棵树，命中的字标出来。
 * 已选项在上方汇成标签，可以逐个去掉；整组都选了就只显示一个组标签。
 */
import { useId, useMemo, useState, type ReactNode } from 'react';
import { useData } from '../data/DataContext.tsx';
import { useSelection } from '../data/SelectionContext.tsx';
import { countText, itemCounts, type ItemCount } from '../lib/counts.ts';
import { directionInfo } from '../lib/model.ts';
import {
  clearTree,
  filterTree,
  groupState,
  isLeafSelected,
  toggleGroup,
  toggleLeaf,
  type Selection,
  type Tree,
  type TreeGroup,
} from '../lib/selection.ts';
import { directionHref, skillHref } from '../router.ts';
import { Icon, type IconName } from './Icon.tsx';
import { Check, Collapse, Highlight } from './ui.tsx';

const TREE_ICON: Record<string, IconName> = { industry: 'layers', discipline: 'book', society: 'hub' };

/** 每棵树标题下的一句话：这一栏选的是方向还是技能。 */
export function treeKindNote(kind: 'direction' | 'skill'): string {
  return kind === 'direction' ? '这一栏选的是「方向」：这件事属于哪个领域。' : '这一栏选的是「技能」：判断这件事要懂哪门学问。';
}

/** 例子用的节点：名字在数据里找得到才举，找不到就不举（数据会变）。 */
const EXAMPLE_NODE = '通用机器人全球年出货量超过十万台';

/**
 * 选择器顶上的两三句话：方向和技能有什么不同。数字都按当前数据现算。
 */
export function KindExplainer() {
  const { model } = useData();
  const { trees } = useSelection();
  const b = model.bundle;
  const leaves = (t: Tree) => t.groups.reduce((a, g) => a + g.leaves.length, 0);
  const dirParts = trees.filter((t) => t.kind === 'direction').map((t) => `${t.title} ${leaves(t)} 个${t.level2}`);
  const skillTree = trees.find((t) => t.kind === 'skill');
  const ex = useMemo(() => {
    const i = b.nodes.name.indexOf(EXAMPLE_NODE);
    if (i < 0) return null;
    const d = directionInfo(model, b.nodes.direction[i]!);
    const ks = (b.nodes.skills[i] ?? []).map((k) => model.skillById.get(k)?.title ?? k);
    return d.known && ks.length ? { dir: d.title, skills: ks } : null;
  }, [model, b]);
  return (
    <div className="kind-explainer">
      <p>
        <strong>方向</strong>说的是这件事属于哪个领域（{dirParts.join('，')}），每个节点有 1 个主方向，另有 0 到 3 个副方向。
        <strong>技能</strong>说的是判断这件事要懂哪门学问
        {skillTree ? `（${skillTree.groups.length} 个学科下 ${leaves(skillTree)} 个技能）` : ''}，每个节点标了 1 到 4 个。两套分开，可以只选一种，也可以都选。
      </p>
      {ex ? (
        <p className="kind-example">
          比如「{EXAMPLE_NODE}」：主方向是「{ex.dir}」，技能是{ex.skills.map((k) => `「${k}」`).join('')}。
        </p>
      ) : null}
    </div>
  );
}

interface SelectedChip {
  key: string;
  label: string;
  sub: string;
  remove(sel: Selection): Selection;
}

/** 把选择汇成标签：整组都选了出一个组标签，否则逐个列出选了的叶子。 */
function selectedChips(sel: Selection, trees: readonly Tree[]): SelectedChip[] {
  const out: SelectedChip[] = [];
  for (const tree of trees) {
    for (const g of tree.groups) {
      const state = groupState(sel, tree.kind, g);
      if (state === 'none') continue;
      if (state === 'all' && g.leaves.length > 1) {
        out.push({ key: `${tree.id}:${g.id}`, label: g.title, sub: `整组 ${g.leaves.length} 项`, remove: (s) => toggleGroup(s, tree.kind, g) });
        continue;
      }
      for (const l of g.leaves) {
        if (!isLeafSelected(sel, tree.kind, l.id)) continue;
        out.push({ key: `${tree.id}:${l.id}`, label: l.title, sub: l.id, remove: (s) => toggleLeaf(s, tree.kind, l.id) });
      }
    }
  }
  return out;
}

/** 选择器上方的已选标签和「经所选技能带出的方向」。 */
export function SelectionSummary({ actions }: { actions?: ReactNode }) {
  const { model } = useData();
  const { sel, setSel, relevance, trees, has } = useSelection();
  const chips = useMemo(() => selectedChips(sel, trees), [sel, trees]);
  return (
    <div className="selector-summary" aria-live="polite">
      <div className="summary-head">
        <span className="summary-count">
          已选 <strong className="num">{sel.directions.length}</strong> 个方向、<strong className="num">{sel.skills.length}</strong> 个技能
        </span>
        {actions}
      </div>
      {has ? (
        <ul className="chip-row selected-chips" aria-label="已选的方向和技能">
          {chips.map((c) => (
            <li key={c.key}>
              <span className="chip chip-accent chip-removable">
                <span>{c.label}</span>
                <span className="chip-sub">{c.sub}</span>
                <button type="button" className="chip-x" aria-label={`去掉${c.label}`} title={`去掉${c.label}`} onClick={() => setSel(c.remove(sel))}>
                  <Icon name="x" size={12} />
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="summary-empty">还没有选。在下面三张卡片里勾选您熟悉的方向、学科技能或社会议题，可以多选。</p>
      )}
      {relevance.brought.length ? (
        <p className="summary-brought">
          <Icon name="link" size={14} />
          <span>
            经所选技能带出的方向：
            {relevance.brought.map((b, k) => (
              <span key={b.direction}>
                {k ? '、' : ''}
                <a href={directionHref(b.direction)}>{directionInfo(model, b.direction).title}</a>（{b.nodes}）
              </span>
            ))}
          </span>
        </p>
      ) : null}
    </div>
  );
}

function Count({ c, kind }: { c: ItemCount | undefined; kind: Tree['kind'] }) {
  return (
    <span className="count num" title={kind === 'skill' ? '节点上直接标了它的个数 · 主方向经关联表连到它的个数' : '以它为主方向或副方向的节点数'}>
      {countText(c)}
    </span>
  );
}

function GroupBlock({
  tree,
  full,
  shown,
  query,
  counts,
}: {
  tree: Tree;
  full: TreeGroup;
  shown: TreeGroup;
  query: string;
  counts: Map<string, ItemCount>;
}) {
  const { sel, setSel } = useSelection();
  const [open, setOpen] = useState(false);
  const labelId = useId();
  const listId = useId();
  const state = groupState(sel, tree.kind, full);
  const isOpen = open || query !== '';
  return (
    <li className={`tree-group${isOpen ? ' is-open' : ''}`}>
      <div className="tree-row tree-group-row">
        <button
          type="button"
          className="tree-toggle"
          aria-expanded={isOpen}
          aria-controls={listId}
          aria-label={`${isOpen ? '收起' : '展开'}${full.title}`}
          title={isOpen ? '收起' : '展开'}
          onClick={() => setOpen((o) => !o)}
        >
          <Icon name="chevron-right" size={16} />
        </button>
        <Check state={state} labelledBy={labelId} onChange={() => setSel(toggleGroup(sel, tree.kind, full))}>
          <span id={labelId} className="tree-title">
            <Highlight text={full.title} query={query} />
          </span>
          {full.titleEn ? (
            <span className="en">
              <Highlight text={full.titleEn} query={query} />
            </span>
          ) : null}
        </Check>
        <Count c={counts.get(full.id)} kind={tree.kind} />
      </div>
      <Collapse open={isOpen} id={listId}>
        <ul className="plain tree-leaves">
          {shown.leaves.map((l) => (
            <li key={l.id} className="tree-row">
              <Check state={isLeafSelected(sel, tree.kind, l.id) ? 'all' : 'none'} onChange={() => setSel(toggleLeaf(sel, tree.kind, l.id))}>
                <span className="tree-title">
                  <Highlight text={l.title} query={query} />
                </span>
                <span className="tree-id mono">
                  <Highlight text={l.id} query={query} />
                </span>
                {l.titleEn ? (
                  <span className="en">
                    <Highlight text={l.titleEn} query={query} />
                  </span>
                ) : null}
              </Check>
              <a className="tree-go" href={tree.kind === 'skill' ? skillHref(l.id) : directionHref(l.id)} aria-label={`查看${l.title}的页面`} title="查看这一项的页面">
                <Icon name="arrow-right" size={14} />
              </a>
              <Count c={counts.get(l.id)} kind={tree.kind} />
            </li>
          ))}
        </ul>
      </Collapse>
    </li>
  );
}

export function Selector({ header }: { header?: ReactNode }) {
  const { model } = useData();
  const { sel, setSel, trees } = useSelection();
  const [query, setQuery] = useState('');
  const counts = useMemo(() => itemCounts(model.bundle, trees), [model, trees]);
  // 还挂在旧编号上的节点，按旧编号的去向落在哪棵树里计数（例如 Z05 去向是产业线的方向）。数据里没有旧编号时不出现。
  const legacyByTree = useMemo(() => {
    const out = new Map<string, number>();
    for (const d of model.bundle.nodes.direction) {
      const legacy = model.legacyById.get(d);
      if (!legacy) continue;
      for (const tree of trees) {
        if (tree.groups.some((g) => g.leaves.some((l) => legacy.to.includes(l.id)))) out.set(tree.id, (out.get(tree.id) ?? 0) + 1);
      }
    }
    return out;
  }, [model, trees]);
  const noSkillTags = useMemo(() => Object.values(model.bundle.stats.skillCounts).every((c) => c === 0), [model]);
  const q = query.trim();
  const searchId = useId();

  return (
    <div className="selector">
      <div className="selector-search">
        <Icon name="search" size={18} className="selector-search-icon" />
        <label htmlFor={searchId} className="visually-hidden">
          搜索方向、学科、技能、议题
        </label>
        <input
          id={searchId}
          className="input input-lg"
          type="search"
          placeholder="搜方向、学科、技能、议题：中文名、英文名、编号都行"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoComplete="off"
        />
        {query ? (
          <button type="button" className="icon-btn selector-search-clear" aria-label="清空搜索" onClick={() => setQuery('')}>
            <Icon name="x" size={16} />
          </button>
        ) : null}
      </div>
      {header}
      <div className="tree-columns">
        {trees.map((tree) => {
          const shown = filterTree(tree, q);
          const picked = (tree.kind === 'direction' ? sel.directions : sel.skills).filter((id) =>
            tree.groups.some((g) => g.leaves.some((l) => l.id === id)),
          ).length;
          const leaves = tree.groups.reduce((s, g) => s + g.leaves.length, 0);
          return (
            <section className="tree card" key={tree.id} aria-label={tree.title}>
              <header className="tree-head">
                <span className="tree-icon" aria-hidden="true">
                  <Icon name={TREE_ICON[tree.id] ?? 'layers'} size={18} />
                </span>
                <h2>
                  {tree.title}
                  <span className="tree-path">
                    {tree.groups.length} 个{tree.level1} · {leaves} 个{tree.level2}
                  </span>
                </h2>
                {picked ? (
                  <button type="button" className="btn btn-sm btn-ghost tree-clear" onClick={() => setSel(clearTree(sel, tree))} title="清空这一栏">
                    清空<span className="num">（{picked}）</span>
                  </button>
                ) : null}
              </header>
              <p className="tree-kind">{treeKindNote(tree.kind)}</p>
              {tree.kind === 'skill' && noSkillTags ? <p className="tree-note">节点上还没有标技能；选技能时，经「方向×技能关联表」带出关联相关的节点。</p> : null}
              {legacyByTree.get(tree.id) ? <p className="tree-note">另有 {legacyByTree.get(tree.id)} 个节点的主方向还是旧编号，等重新归类后才会算进这一栏。</p> : null}
              {shown.groups.length === 0 ? <p className="tree-empty">这一栏没有匹配「{q}」的项。</p> : null}
              <ul className="plain tree-groups">
                {shown.groups.map((g) => (
                  <GroupBlock key={g.id} tree={tree} full={tree.groups.find((x) => x.id === g.id) ?? g} shown={g} query={q} counts={counts} />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}
