/**
 * 图的索引：按编号查节点、连线、终局，按节点查来路和去路、查它属于哪些终局。
 * 派生栏、校验器都用它。编号重复时只收第一条，重复的编号列在 duplicateIds 里（规矩见 model.ts）。
 *
 * 互斥线不是路：它只说两个节点不能在 2055 年前都达成，没有方向。所以来路、去路（out、in）里没有互斥线，
 * 凡是沿线走的计算（能否走到终点节点、孤立、死路、通向）都自动不把它当路；互斥线另放在 exclusions 里。
 */
import { compareIds } from './ids.ts';
import { getId, getList, getStr, type GraphState, type Rec } from './model.ts';

/** 第四种关系。 */
export const EXCLUSION = '互斥';

export function isExclusion(edge: Rec): boolean {
  return getStr(edge, 'relation') === EXCLUSION;
}

export class GraphIndex {
  readonly nodeById = new Map<string, Rec>();
  readonly edgeById = new Map<string, Rec>();
  readonly endingById = new Map<string, Rec>();
  /** 节点编号 → 以它为起点的连线（不含互斥线），按连线编号排序。 */
  readonly out = new Map<string, Rec[]>();
  /** 节点编号 → 以它为终点的连线（不含互斥线），按连线编号排序。 */
  readonly in = new Map<string, Rec[]>();
  /** 节点编号 → 一端是它的互斥线，按连线编号排序。 */
  readonly exclusions = new Map<string, Rec[]>();
  /** 节点编号 → 它所在的终局，按终局编号排序。 */
  readonly endingsOfNode = new Map<string, Rec[]>();
  /** 出现不止一次的编号（只有第一条进了索引）。 */
  readonly duplicateIds: { node: string[]; edge: string[]; ending: string[] } = { node: [], edge: [], ending: [] };

  constructor(readonly graph: GraphState) {
    const dup = (list: string[], id: string) => {
      if (!list.includes(id)) list.push(id);
    };
    for (const n of graph.nodes) {
      const id = getId(n);
      if (this.nodeById.has(id)) dup(this.duplicateIds.node, id);
      else this.nodeById.set(id, n);
    }
    // 排序是稳定的：同编号的连线保持原先后，第一条仍是第一条。
    const edges = [...graph.edges].sort((a, b) => compareIds(getId(a), getId(b)));
    for (const e of edges) {
      const id = getId(e);
      if (this.edgeById.has(id)) {
        dup(this.duplicateIds.edge, id);
        continue;
      }
      this.edgeById.set(id, e);
      const from = getStr(e, 'from') ?? '';
      const to = getStr(e, 'to') ?? '';
      if (isExclusion(e)) {
        push(this.exclusions, from, e);
        if (to !== from) push(this.exclusions, to, e);
        continue;
      }
      push(this.out, from, e);
      push(this.in, to, e);
    }
    const endings = [...graph.endings].sort((a, b) => compareIds(getId(a), getId(b)));
    for (const d of endings) {
      const id = getId(d);
      if (this.endingById.has(id)) {
        dup(this.duplicateIds.ending, id);
        continue;
      }
      this.endingById.set(id, d);
      for (const n of new Set(getList(d, 'nodes'))) push(this.endingsOfNode, n, d);
    }
  }

  outEdges(nodeId: string): readonly Rec[] {
    return this.out.get(nodeId) ?? EMPTY;
  }

  inEdges(nodeId: string): readonly Rec[] {
    return this.in.get(nodeId) ?? EMPTY;
  }

  /** 一端是这个节点的互斥线。 */
  exclusionEdges(nodeId: string): readonly Rec[] {
    return this.exclusions.get(nodeId) ?? EMPTY;
  }

  endingsOf(nodeId: string): readonly Rec[] {
    return this.endingsOfNode.get(nodeId) ?? EMPTY;
  }

  /** 终点节点：至少属于一个终局。 */
  isTerminal(nodeId: string): boolean {
    return this.endingsOfNode.has(nodeId);
  }

  nodeName(nodeId: string): string | undefined {
    const n = this.nodeById.get(nodeId);
    return n ? getStr(n, 'name') : undefined;
  }
}

const EMPTY: readonly Rec[] = Object.freeze([]);

function push(m: Map<string, Rec[]>, k: string, v: Rec): void {
  const l = m.get(k);
  if (l) l.push(v);
  else m.set(k, [v]);
}
