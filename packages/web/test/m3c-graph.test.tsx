// @vitest-environment happy-dom
/**
 * 差异页的局部图（和管理页草稿审阅同一个部件）：
 * - 上下文：改动的节点、改动的线的两端、一跳邻居；两端变了的线改前改后各一行；几个版本合成；
 * - 着色：新加、删除、合并、修改、线改了的两端、上下文；改前 / 改后 / 叠加；focus 只画这些编号和邻居；
 * - 超过约 60 个节点折叠，按组、按方向筛；
 * - 页面上：用造出来的一个版本（新加节点、删除节点、合并节点、新加连线、改字段、改连线的终点），各种颜色都对。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App.tsx';
import {
  buildGraphContext,
  CG_CORE_MAX,
  CG_MAX,
  changeRecs,
  mergeContexts,
  pickChangeGraph,
  segmentsOf,
  toChangeGraph,
  type GraphContext,
} from '../src/lib/change-graph.ts';
import type { VersionDiffFile, VersionEntry } from '../src/lib/graph-edit.ts';
import { versionRecords } from '../src/lib/versions.ts';
import { resetVersionCache } from '../src/pages/VersionsPage.tsx';
import { act } from 'react';
import { Providers, click, flush, getByText, render, waitFor } from './dom.tsx';

/** SVG 元素没有 click()：发一个冒泡的点击事件。 */
const press = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent('click', { bubbles: true })));

type Rec = Record<string, unknown>;
const node = (id: string, year: number, extra: Rec = {}): Rec => ({ id, name: `节点${id}`, year, node_type: '门槛', status: '尚无迹象', group: '1 经济与分配', direction: 'ZA1', ...extra });
const edge = (id: string, from: string, relation: string, to: string, extra: Rec = {}): Rec => ({ id, from, relation, to, reason: `理由${id}`, ...extra });

// 改前：N1 前提 N2、N2 促进 N3、N4 抑制 N2、N3 互斥 N5、N5 促进 N8、N6 促进 N7（离得远）。
const before = {
  nodes: [node('N1', 2030), node('N2', 2032), node('N3', 2034), node('N4', 2031, { group: '2 科学与技术', direction: 'ZB1' }), node('N5', 2036), node('N6', 2030), node('N7', 2040), node('N8', 2045)],
  edges: [edge('E1', 'N1', '前提', 'N2'), edge('E2', 'N2', '促进', 'N3'), edge('E3', 'N4', '抑制', 'N2'), edge('E4', 'N3', '互斥', 'N5'), edge('E6', 'N5', '促进', 'N8'), edge('E5', 'N6', '促进', 'N7')],
};
// 改后：新加 N9 和 N9 促进 N2；N5 并进 N3（连着它的 E4、E6 删掉）；N2 改了注意；E2 改了理由；E3 的终点从 N2 改成 N3。
const after = {
  nodes: [node('N1', 2030), node('N2', 2032, { note: '改了' }), node('N3', 2034), node('N4', 2031, { group: '2 科学与技术', direction: 'ZB1' }), node('N6', 2030), node('N7', 2040), node('N8', 2045), node('N9', 2038)],
  edges: [edge('E1', 'N1', '前提', 'N2'), edge('E2', 'N2', '促进', 'N3', { reason: '新理由' }), edge('E3', 'N4', '抑制', 'N3'), edge('E5', 'N6', '促进', 'N7'), edge('E7', 'N9', '促进', 'N2')],
};
const diff = (c: string): VersionDiffFile => ({
  format: 1,
  commit: c,
  parent: '',
  nodes: { added: [after.nodes[7]!], removed: [before.nodes[4]!], modified: [{ id: 'N2', changes: [{ field: 'note', label: '注意', before: null, after: '改了' }] }] },
  edges: {
    added: [after.edges[4]!],
    removed: [before.edges[3]!, before.edges[4]!],
    modified: [
      { id: 'E2', changes: [{ field: 'reason', label: '一句理由', before: '理由E2', after: '新理由' }] },
      { id: 'E3', changes: [{ field: 'to', label: '终点编号', before: 'N2', after: 'N3' }] },
    ],
  },
  endings: { added: [], removed: [], modified: [] },
  tombstones: { added: [{ kind: '节点', id: 'N5', action: '合并', merged_into: 'N3' }] },
  names: { N2: '节点N2', N5: '节点N5', N9: '节点N9' },
  ends: { E7: ['N9', '促进', 'N2'], E4: ['N3', '互斥', 'N5'], E6: ['N5', '促进', 'N8'], E2: ['N2', '促进', 'N3'], E3: ['N4', '抑制', 'N3'] },
  graph: buildGraphContext(before, after, ['N9', 'N5', 'N2'], ['E7', 'E4', 'E6', 'E2', 'E3']),
});

describe('上下文', () => {
  it('中心是改动的节点和改动的线的两端，加一跳邻居；离得远的不要；两端变了的线改前改后各一行', () => {
    const ctx = diff('a'.repeat(40)).graph!;
    expect(Object.keys(ctx.nodes).sort()).toEqual(['N1', 'N2', 'N3', 'N4', 'N5', 'N8', 'N9']);
    expect(ctx.nodes.N4).toEqual(['节点N4', 2031, '门槛', '尚无迹象', '2 科学与技术', 'ZB1']);
    const rows = (id: string) => ctx.edges.filter((e) => e[0] === id).map((e) => `${e[1]}>${e[3]}:${e[4]}`).sort();
    expect(rows('E3')).toEqual(['N4>N2:1', 'N4>N3:2']);
    expect(rows('E2')).toEqual(['N2>N3:3']);
    expect(rows('E7')).toEqual(['N9>N2:2']);
    expect(rows('E4')).toEqual(['N3>N5:1']);
    expect(rows('E5')).toEqual([]);
  });

  it('改动太多不带邻居、节点太多截断，都记下 truncated', () => {
    const few = buildGraphContext(before, after, ['N2', 'N3'], [], { center: 1 });
    expect(few.truncated).toBe(true);
    expect(Object.keys(few.nodes).sort()).toEqual(['N2', 'N3']);
    const small = buildGraphContext(before, after, ['N2'], [], { nodes: 2 });
    expect(small.truncated).toBe(true);
    expect(Object.keys(small.nodes)).toHaveLength(2);
    expect(small.edges.every(([, a, , b]) => small.nodes[a] && small.nodes[b])).toBe(true);
  });

  it('几个版本合成：线在不在改前看最早提到它的那份，在不在改后看最晚的', () => {
    const v1: GraphContext = { nodes: { N1: ['甲', 2030, '', '', '', ''], N2: ['乙', 2031, '', '', '', ''] }, edges: [['E9', 'N1', '促进', 'N2', 2]] };
    const v2: GraphContext = { nodes: { N3: ['丙', 2032, '', '', '', ''] }, edges: [['E9', 'N1', '促进', 'N2', 1], ['E9', 'N1', '促进', 'N3', 2]] };
    const m = mergeContexts([v1, v2]);
    // 先加（连到 N2）后改终点（连到 N3）：合起来就是新加了一条连到 N3 的线
    expect(m.edges).toEqual([['E9', 'N1', '促进', 'N3', 2]]);
    expect(Object.keys(m.nodes)).toEqual(['N1', 'N2', 'N3']);
  });
});

describe('图：着色、三种看法、focus', () => {
  const f = diff('a'.repeat(40));
  const g = toChangeGraph(changeRecs(versionRecords(f)), f.graph!);

  it('每个节点、每条线的改动状态；没改但线改了的两端单独标出来', () => {
    const st = (id: string) => g.nodes.get(id)!.state + (g.nodes.get(id)!.touched ? '+touched' : '');
    expect(['N9', 'N5', 'N2', 'N3', 'N4', 'N8', 'N1'].map(st)).toEqual(['added', 'merged', 'modified', 'context+touched', 'context+touched', 'context+touched', 'context']);
    expect(g.nodes.get('N5')!.mergedInto).toBe('N3');
    expect(['E7', 'E4', 'E2', 'E3', 'E1'].map((id) => g.edges.get(id)!.state)).toEqual(['added', 'removed', 'modified', 'modified', 'context']);
    expect(g.edges.get('E2')!.fields.map((x) => x.label)).toEqual(['一句理由']);
  });

  it('叠加（默认）：全部改动在中间，邻居在两边；两端变了的线画两段（改前红、改后绿）', () => {
    const p = pickChangeGraph(g, { view: 'overlay' });
    expect(p.core.map((n) => n.id).sort()).toEqual(['N2', 'N3', 'N4', 'N5', 'N8', 'N9']);
    expect(p.left.map((n) => n.id)).toEqual(['N1']);
    expect(segmentsOf(g.edges.get('E3')!, 'overlay').map((s) => `${s.to}:${s.state}`)).toEqual(['N2:removed', 'N3:added']);
    expect(p.segments.filter((s) => s.edge.id === 'E3')).toHaveLength(2);
  });

  it('改前没有新加的，改后没有删掉和合并掉的', () => {
    const b = pickChangeGraph(g, { view: 'before' });
    expect(b.core.map((n) => n.id)).not.toContain('N9');
    expect(b.segments.map((s) => s.edge.id)).not.toContain('E7');
    expect(b.segments.find((s) => s.edge.id === 'E3')!.to).toBe('N2');
    const a = pickChangeGraph(g, { view: 'after' });
    expect(a.core.map((n) => n.id)).not.toContain('N5');
    expect(a.segments.map((s) => s.edge.id)).not.toEqual(expect.arrayContaining(['E4']));
    expect(a.segments.find((s) => s.edge.id === 'E3')!.to).toBe('N3');
  });

  it('focus：线的编号 → 画它的两端和一跳邻居；节点的编号 → 画它和邻居；图上没有的编号说出来', () => {
    const e = pickChangeGraph(g, { view: 'overlay', focus: new Set(['E2']) });
    expect(e.core.map((n) => n.id).sort()).toEqual(['N2', 'N3']);
    expect([...e.left, ...e.right].map((n) => n.id).sort()).toEqual(['N1', 'N4', 'N5', 'N9']);
    const n = pickChangeGraph(g, { view: 'overlay', focus: new Set(['N9', 'N77']) });
    expect(n.core.map((x) => x.id)).toEqual(['N9']);
    expect(n.right.map((x) => x.id)).toEqual(['N2']);
    expect(n.missing).toEqual(['N77']);
  });

  it('按组、按方向筛（选项来自全部的改动节点）', () => {
    const p = pickChangeGraph(g, { view: 'overlay', group: '2 科学与技术' });
    expect(p.core.map((n) => n.id)).toEqual(['N4']);
    expect(p.groups).toEqual(['1 经济与分配', '2 科学与技术']);
    expect(pickChangeGraph(g, { view: 'overlay', direction: 'ZB1' }).core.map((n) => n.id)).toEqual(['N4']);
  });

  it('改动很多：中间最多 CG_CORE_MAX 个，其余折叠；整张图不超过 CG_MAX 个节点', () => {
    const nodes = [node('H0', 2030)];
    const edges: Rec[] = [];
    for (let i = 1; i <= 100; i++) {
      nodes.push(node(`A${i}`, 2030 + (i % 20)));
      edges.push(edge(`EA${i}`, 'H0', '促进', `A${i}`));
      nodes.push(node(`C${i}`, 2040));
      edges.push(edge(`EC${i}`, `C${i}`, '前提', `A${i}`));
      nodes.push(node(`D${i}`, 2050));
      edges.push(edge(`ED${i}`, `A${i}`, '促进', `D${i}`));
    }
    const base = { nodes: nodes.filter((n) => !String(n.id).startsWith('A')), edges: edges.filter((e) => String(e.id).startsWith('EZ')) };
    const ctx = buildGraphContext(base, { nodes, edges }, nodes.filter((n) => String(n.id).startsWith('A')).map((n) => String(n.id)), edges.map((e) => String(e.id)));
    const recs = changeRecs(nodes.filter((n) => String(n.id).startsWith('A')).map((n) => ({ kind: 'nodes' as const, id: String(n.id), state: 'added' as const, fields: [] })));
    const big = toChangeGraph(recs, ctx);
    const p = pickChangeGraph(big, { view: 'overlay', sideMax: CG_MAX });
    expect(p.core).toHaveLength(CG_CORE_MAX);
    expect(p.hiddenCore).toBe(100 - CG_CORE_MAX);
    expect(p.core.length + p.left.length + p.right.length).toBeLessThanOrEqual(CG_MAX);
    expect(p.hiddenLeft + p.hiddenRight).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------- 页面

let mounted: { unmount(): Promise<void> } | null = null;
const realFetch = globalThis.fetch;
let files: Record<string, unknown> = {};
const sha = (c: string) => c.repeat(40).slice(0, 40);
const Z = { added: 0, removed: 0, modified: 0 };
const entry = (c: string, initial = false): VersionEntry => ({ commit: sha(c), short: sha(c).slice(0, 7), date: '2026-12-17T10:00:00Z', title: initial ? 'initial import' : '造出来的版本', body: '', initial, counts: { nodes: Z, edges: Z, endings: Z, tombstones: 0 }, nodes: [] });

async function openApp(hash: string) {
  localStorage.setItem('qidian.onboarded.v1', '1');
  history.replaceState(null, '', hash);
  mounted = await render(
    <Providers>
      <App />
    </Providers>,
  );
  for (let k = 0; k < 8; k++) await flush();
  return mounted as unknown as { container: HTMLElement };
}

beforeEach(() => {
  resetVersionCache();
  localStorage.clear();
  files = { 'data/versions/index.json': { format: 1, versions: [entry('a'), entry('e', true)] }, [`data/versions/${sha('a')}.json`]: diff(sha('a')) };
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const key = Object.keys(files).find((k) => String(input).endsWith(k));
    return key ? new Response(JSON.stringify(files[key]), { headers: { 'content-type': 'application/json' } }) : new Response('not found', { status: 404 });
  }) as typeof fetch;
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  globalThis.fetch = realFetch;
});

const wide = (c: HTMLElement) => c.querySelector('.cg-wide')!;
const ids = (c: HTMLElement, sel: string) => [...wide(c).querySelectorAll(sel)].map((g) => g.getAttribute('aria-label')!.split('：')[1]!.split(' ')[0]);

describe('差异页的局部图', () => {
  it('修改列表上方：新加绿、删除红、合并、修改黄、线改了的两端、相邻灰；连线按改动着色；图例写清楚', async () => {
    const { container } = await openApp(`#/version/${sha('a')}`);
    await waitFor(container, '.rv-desk');
    const fig = container.querySelector('.change-graph')!;
    expect(fig).toBeTruthy();
    expect(fig.compareDocumentPosition(container.querySelector('.rv-desk')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(ids(container, '.cg-node.is-added')).toEqual(['N9']);
    expect(ids(container, '.cg-node.is-merged')).toEqual(['N5']);
    expect(ids(container, '.cg-node.is-modified')).toEqual(['N2']);
    expect(ids(container, '.cg-node.is-touched').sort()).toEqual(['N3', 'N4', 'N8']);
    expect(ids(container, '.cg-node.is-context:not(.is-touched)')).toEqual(['N1']);
    expect(wide(container).querySelectorAll('.cg-edge.is-added')).toHaveLength(2); // E7，和 E3 改后的一段
    expect(wide(container).querySelectorAll('.cg-edge.is-removed')).toHaveLength(3); // E4、E6，和 E3 改前的一段
    expect(wide(container).querySelectorAll('.cg-edge.is-modified')).toHaveLength(1); // E2 只改了理由
    expect(wide(container).querySelector('.cg-edge.is-modified .cg-edge-label')!.textContent).toBe('一句理由');
    const legend = fig.querySelector('.cg-legend')!.textContent!;
    for (const s of ['新加', '删除', '合并', '修改', '线改了的两端', '相邻（没改）', '前提', '促进', '抑制', '互斥']) expect(legend).toContain(s);
    // 只改了字段的线：下面说明改了哪个字段
    expect(fig.querySelector('.cg-notes')!.textContent).toContain('E2（N2 促进 N3）：改了「一句理由」');
  });

  it('改前 / 改后 / 叠加能切换，默认叠加', async () => {
    const { container } = await openApp(`#/version/${sha('a')}`);
    const seg = [...container.querySelectorAll('.change-graph .seg button')];
    expect(seg.map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([
      ['叠加', 'true'],
      ['改前', 'false'],
      ['改后', 'false'],
    ]);
    await click(seg[1] as HTMLElement);
    expect(ids(container, '.cg-node.is-added')).toEqual([]);
    expect(ids(container, '.cg-node.is-merged')).toEqual(['N5']);
    await click(seg[2] as HTMLElement);
    expect(ids(container, '.cg-node.is-added')).toEqual(['N9']);
    expect(ids(container, '.cg-node.is-merged')).toEqual([]);
    expect(wide(container).querySelectorAll('.cg-edge.is-removed')).toHaveLength(0);
  });

  it('?focus=E2：只画两端和一跳邻居，标出来；窄屏的上下排列也有（颜色照旧）', async () => {
    const { container } = await openApp(`#/version/${sha('a')}?focus=E2`);
    expect(ids(container, '.cg-node.is-focus')).toEqual([]);
    const coreIds = [...wide(container).querySelectorAll('.cg-node')].filter((g) => g.getAttribute('transform')!.startsWith('translate(320,')).map((g) => g.getAttribute('aria-label')!.split('：')[1]!.split(' ')[0]);
    expect(coreIds.sort()).toEqual(['N2', 'N3']);
    expect(wide(container).querySelectorAll('.cg-edge.is-focus')).toHaveLength(1);
    expect(getByText(container, '标出的记录', 'text')).toBeTruthy();
    const narrow = container.querySelector('.cg-narrow')!;
    expect([...narrow.querySelectorAll('.cg-block-card')].map((b) => b.querySelector('.cg-row-meta')!.textContent!.split(' · ')[0]).sort()).toEqual(['N2', 'N3']);
    expect(narrow.querySelector('.cg-row.is-modified')).toBeTruthy();
  });

  it('点线：下面列出它的改前改后；点删掉的节点：列出删前的样子', async () => {
    const { container } = await openApp(`#/version/${sha('a')}`);
    const e3 = [...wide(container).querySelectorAll('.cg-edge.is-added')].find((g) => g.querySelector('title')!.textContent!.includes('E3'))!;
    await press(e3);
    const d = container.querySelector('.cg-detail')!;
    expect(d.textContent).toContain('E3');
    expect(d.textContent).toContain('N4 抑制 N2');
    expect(d.textContent).toContain('N4 抑制 N3');
    const n5 = [...wide(container).querySelectorAll('.cg-node.is-merged')][0]!;
    await press(n5);
    expect(container.querySelector('.cg-detail')!.textContent).toContain('已经删掉');
    expect(container.querySelector('.cg-detail')!.textContent).toContain('并进 N3');
  });

  it('老的 diff 文件没有上下文：用改动的记录拼一份，照样画', async () => {
    const f = diff(sha('a'));
    delete f.graph;
    files[`data/versions/${sha('a')}.json`] = f;
    const { container } = await openApp(`#/version/${sha('a')}`);
    expect(ids(container, '.cg-node.is-added')).toEqual(['N9']);
    expect(wide(container).querySelectorAll('.cg-edge.is-added').length).toBeGreaterThan(0);
  });
});
