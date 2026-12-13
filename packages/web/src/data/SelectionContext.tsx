/**
 * 「我的专业方向」：选择存在本机（localStorage），全站共用；相关度在这里算一次，各页面直接读。
 */
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { directionInfo, skillTitle } from '../lib/model.ts';
import { computeRelevance, formatTiers, inTiers, parseTiers, type RelevanceResult, type Scope, type TierSet } from '../lib/relevance.ts';
import { whyRelevant, whyText, type Why } from '../lib/why.ts';
import {
  EMPTY_SELECTION,
  buildTrees,
  decodeSelection,
  encodeSelection,
  selectionSize,
  type Selection,
  type Tree,
} from '../lib/selection.ts';
import { replaceParams, useRoute } from '../router.ts';
import { useData } from './DataContext.tsx';

const KEY_SELECTION = 'qidian.selection.v1';
const KEY_ONBOARDED = 'qidian.onboarded.v1';
const KEY_TIERS = 'qidian.tiers.v1';

function load(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function save(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // 隐私模式等情况下存不了，只在这次打开里有效。
  }
}

export interface SelectionValue {
  sel: Selection;
  setSel(next: Selection): void;
  trees: Tree[];
  relevance: RelevanceResult;
  /** 选了至少一个方向或技能。 */
  has: boolean;
  /** 选择的链接参数（不带问号）。 */
  encoded: string;
  /** 看过选择器（选完或跳过）。 */
  onboarded: boolean;
  markOnboarded(): void;
  /** 重新显示起步页（清掉「来过」的记号）。 */
  resetOnboarded(): void;
  tierOf(i: number): number;
  /** 「我的方向」页上开着的档位，默认只有直接相关；存在本机。 */
  tiers: TierSet;
  setTiers(next: TierSet): void;
  /** 节点在开着的档位里。 */
  inMine(i: number): boolean;
  /** 为什么相关（结构和一句话）。 */
  whyOf(i: number): { why: Why; text: string };
}

const SelectionContext = createContext<SelectionValue | null>(null);

export function useSelection(): SelectionValue {
  const v = useContext(SelectionContext);
  if (!v) throw new Error('useSelection 要在 SelectionProvider 里用');
  return v;
}

export function SelectionProvider({ children }: { children: ReactNode }) {
  const { model } = useData();
  const trees = useMemo(() => buildTrees(model.bundle.taxonomy), [model]);
  const [sel, setSelState] = useState<Selection>(() => {
    const stored = load(KEY_SELECTION);
    return stored ? decodeSelection(new URLSearchParams(stored), trees) : EMPTY_SELECTION;
  });
  const [onboarded, setOnboarded] = useState(() => load(KEY_ONBOARDED) === '1' || load(KEY_SELECTION) !== null);

  const setSel = useCallback(
    (next: Selection) => {
      setSelState(next);
      save(KEY_SELECTION, selectionSize(next) ? encodeSelection(next, trees) : null);
    },
    [trees],
  );
  const markOnboarded = useCallback(() => {
    setOnboarded(true);
    save(KEY_ONBOARDED, '1');
  }, []);
  const resetOnboarded = useCallback(() => {
    setOnboarded(false);
    save(KEY_ONBOARDED, null);
  }, []);
  const [tiers, setTiersState] = useState<TierSet>(() => parseTiers(load(KEY_TIERS)));
  const setTiers = useCallback((next: TierSet) => {
    const t = parseTiers(formatTiers(next));
    setTiersState(t);
    save(KEY_TIERS, formatTiers(t));
  }, []);

  const relevance = useMemo(() => {
    const b = model.bundle;
    return computeRelevance(
      { direction: b.nodes.direction, secondary: b.nodes.secondary, skills: b.nodes.skills, edgeFrom: b.edges.from, edgeTo: b.edges.to, edgeRel: b.edges.relation },
      b.affinity,
      { directions: new Set(sel.directions), skills: new Set(sel.skills) },
    );
  }, [model, sel]);

  const tierOf = useCallback((i: number) => relevance.tier[i] ?? 0, [relevance]);
  const inMine = useCallback((i: number) => inTiers(relevance.tier[i] ?? 0, tiers), [relevance, tiers]);
  const whyOf = useCallback(
    (i: number) => {
      const b = model.bundle;
      const why = whyRelevant(
        { direction: b.nodes.direction, secondary: b.nodes.secondary, skills: b.nodes.skills, edgeFrom: b.edges.from, edgeTo: b.edges.to, edgeRel: b.edges.relation, inEdges: model.inEdges, outEdges: model.outEdges },
        b.affinity,
        { directions: new Set(sel.directions), skills: new Set(sel.skills) },
        relevance.tier,
        i,
      );
      const text = whyText(why, {
        direction: (id) => {
          const d = directionInfo(model, id);
          return d.known ? d.title : id;
        },
        skill: (id) => skillTitle(model, id),
        node: (n) => b.nodes.name[n] || b.nodes.id[n]!,
      });
      return { why, text };
    },
    [model, sel, relevance],
  );
  const value = useMemo<SelectionValue>(
    () => ({
      sel,
      setSel,
      trees,
      relevance,
      has: selectionSize(sel) > 0,
      encoded: encodeSelection(sel, trees),
      onboarded,
      markOnboarded,
      resetOnboarded,
      tierOf,
      tiers,
      setTiers,
      inMine,
      whyOf,
    }),
    [sel, setSel, trees, relevance, onboarded, markOnboarded, resetOnboarded, tierOf, tiers, setTiers, inMine, whyOf],
  );
  return <SelectionContext.Provider value={value}>{children}</SelectionContext.Provider>;
}

/**
 * 当前页面的范围：地址里写了 scope=all 就是全图；否则有专业方向时按「我的方向」页开着的档位收窄（默认只有直接相关）。
 * 旧链接里的 scope=core / wide 一律当作「与我相关」。
 */
export function useScope(): { scope: Scope; setScope(s: Scope): void; keep(i: number): boolean; active: boolean } {
  const { params } = useRoute();
  const { has, inMine } = useSelection();
  const scope: Scope = !has || params.get('scope') === 'all' ? 'all' : 'mine';
  const keep = useCallback((i: number) => scope === 'all' || inMine(i), [scope, inMine]);
  return {
    scope,
    setScope: (s) => replaceParams({ scope: s === 'mine' ? null : s, page: null }),
    keep,
    active: has && scope !== 'all',
  };
}
