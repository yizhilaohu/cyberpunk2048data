/**
 * 轻量的修改清单：手上只有按记录列的改前改后（老的版本差异文件、几个版本合成的「比较两个版本」、老接入点给的草稿审阅），
 * 没有前后两份整图时，照同样的分卡和指纹拼一份清单，审核台照样能审。
 *
 * 和完整的清单比，少了：前后总数、体检、删线后还通不通、连带影响、引用和文献。指纹的算法一样（graph-core 的 Fingerprints），
 * 所以单条记录的标记在完整清单里也认得；卡片按同样的规矩分（新节点带它的新线、删掉的节点带连带删掉的线）。
 */
import { cardFingerprint, compareIds, Fingerprints, isPersistentNote, newTexts, parseChangeLog, removedForOrderText, removedOverOrder, type Card, type CardRecord, type ChangeList, type ChangeSource, type EdgeLite, type Hint, type NodeLite, type Rec, type RecordKind } from '@cyberpunk2048data/graph-core';
import type { GraphContext } from '../lib/change-graph.ts';
import { edgeSide } from './model.ts';

export interface LightRecord {
  kind: 'node' | 'edge' | 'ending';
  id: string;
  name: string;
  state: 'added' | 'removed' | 'modified' | 'merged';
  fields: { key: string; label: string; before: unknown; after: unknown }[];
  from?: string;
  to?: string;
  mergedInto?: string;
  reason?: string;
  temp?: string;
}

export interface LightInput {
  records: readonly LightRecord[];
  tombstones?: readonly Rec[];
  context?: GraphContext | undefined;
  names?: Record<string, string>;
  ends?: Record<string, [string, string, string]>;
  source: ChangeSource;
}

const STATE = { added: 1, modified: 2, removed: 3, merged: 3 } as const;
const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

/** 新加的、删掉的：由字段列表还原整条记录。 */
function wholeRecord(r: LightRecord): Rec {
  const out: Rec = { id: r.id };
  for (const f of r.fields) {
    const v = r.state === 'added' ? f.after : f.before;
    if (!isEmpty(v)) out[f.key] = v;
  }
  return out;
}

/** 终局的终点节点存的时候去重、按编号排（和 graph-core 的 storedForm 一样），老接入点给的是改的先后。 */
const sortedIds = (v: unknown) => (Array.isArray(v) ? [...new Set(v.map(String))].sort(compareIds) : v);
function storedRecord(r: LightRecord): LightRecord {
  if (r.kind !== 'ending') return r;
  const fields = r.fields.map((f) => (f.key === 'nodes' ? { ...f, before: sortedIds(f.before), after: sortedIds(f.after) } : f)).filter((f) => r.state !== 'modified' || JSON.stringify(f.before) !== JSON.stringify(f.after));
  return { ...r, fields };
}

export function lightChangeList(input: LightInput): ChangeList {
  const { source } = input;
  const records = input.records.map(storedRecord).filter((r) => r.state !== 'modified' || r.fields.length);
  const ctx = input.context;
  const added = records.filter((r) => r.state === 'added');
  const fps = new Fingerprints(added.map((r) => ({ kind: r.kind as RecordKind, rec: wholeRecord(r) })));
  const whole = new Map(records.filter((r) => r.state !== 'modified').map((r) => [`${r.kind}:${r.id}`, wholeRecord(r)]));
  const fpOf = (r: LightRecord): string => {
    if (r.state === 'added') return fps.addedOf(whole.get(`${r.kind}:${r.id}`)!);
    if (r.state === 'modified') return fps.modified(r.kind, r.id, r.fields.map((f) => ({ field: f.key, label: f.label, ...(isEmpty(f.before) ? {} : { before: f.before }), ...(isEmpty(f.after) ? {} : { after: f.after }) })));
    return fps.removed(r.kind, whole.get(`${r.kind}:${r.id}`)!);
  };
  const tombs = [...(input.tombstones ?? [])];
  const tombFp = (t: Rec) => fps.tombstone(t, true);
  const used = new Set<number>();
  const tombsFor = (kind: 'node' | 'edge', id: string) =>
    tombs
      .map((t, n) => ({ t, n }))
      .filter(({ t, n }) => !used.has(n) && String(t.id ?? '') === id && String(t.kind ?? '') === (kind === 'node' ? '节点' : '连线'))
      .map(({ t, n }) => (used.add(n), { kind: 'tombstone' as const, id, state: 'added' as const, fp: tombFp(t), n }));

  // 节点表、连线表：上下文里的，加上记录本身的。
  const nodes: Record<string, NodeLite> = {};
  for (const [id, row] of Object.entries(ctx?.nodes ?? {})) {
    const n: NodeLite = { name: row[0], st: 0 };
    if (row[1] !== null) n.year = row[1];
    if (row[2]) n.type = row[2];
    if (row[3]) n.status = row[3];
    if (row[4]) n.group = row[4];
    nodes[id] = n;
  }
  for (const [id, name] of Object.entries(input.names ?? {})) nodes[id] ??= { name, st: 0 };
  for (const r of records.filter((x) => x.kind === 'node')) {
    const w = r.state === 'modified' ? {} : whole.get(`node:${r.id}`)!;
    const n: NodeLite = { ...(nodes[r.id] ?? { name: r.name }), name: (typeof w.name === 'string' && w.name) || nodes[r.id]?.name || r.name, st: STATE[r.state] };
    if (typeof w.year === 'number') n.year = w.year;
    if (typeof w.criteria === 'string') n.criteria = w.criteria;
    if (typeof w.home_ending === 'string') n.home = w.home_ending;
    const yc = r.fields.find((f) => f.key === 'year');
    if (r.state === 'modified' && yc && typeof yc.before === 'number') {
      n.y0 = yc.before;
      if (typeof yc.after === 'number') n.year = yc.after;
    }
    // 是不是持续型：整条记录都在的看注意栏；改过的只有连注意栏也改了才知道，别的就不写（审核台只说「起点更晚」）。
    const nc = r.fields.find((f) => f.key === 'note');
    if (r.state !== 'modified') n.keep = isPersistentNote(typeof w.note === 'string' ? w.note : '');
    else if (nc) {
      n.keep = isPersistentNote(typeof nc.after === 'string' ? nc.after : '');
      const was = isPersistentNote(typeof nc.before === 'string' ? nc.before : '');
      if (was !== n.keep) n.keep0 = was;
    }
    if (r.temp) n.temp = r.temp;
    nodes[r.id] = n;
  }
  const edges: Record<string, EdgeLite> = {};
  for (const [id, from, rel, to, side] of ctx?.edges ?? []) {
    if (!edges[id] || side & 2) edges[id] = { from, rel, to, st: 0 };
  }
  for (const [id, e] of Object.entries(input.ends ?? {})) edges[id] ??= { from: e[0], rel: e[1], to: e[2], st: 0 };
  for (const r of records.filter((x) => x.kind === 'edge')) {
    const w = r.state === 'modified' ? {} : whole.get(`edge:${r.id}`)!;
    const cur = edges[r.id];
    const l: EdgeLite = { from: r.from ?? cur?.from ?? String(w.from ?? ''), rel: cur?.rel ?? String(w.relation ?? ''), to: r.to ?? cur?.to ?? String(w.to ?? ''), st: STATE[r.state] };
    for (const k of ['reason', 'basis_type', 'basis', 'counterexample', 'note', 'purpose', 'agent_reason'] as const) if (typeof w[k] === 'string' && w[k]) l[k] = w[k] as string;
    const rc = r.fields.find((f) => f.key === 'relation');
    if (rc && typeof rc.after === 'string') l.rel = rc.after;
    if (r.state === 'modified') {
      for (const [key, now, was] of [['from', 'from', 'from0'], ['relation', 'rel', 'rel0'], ['to', 'to', 'to0']] as const) {
        const f = r.fields.find((x) => x.key === key);
        if (!f) continue;
        if (typeof f.after === 'string') l[now] = f.after;
        l[was] = typeof f.before === 'string' ? f.before : '';
      }
    }
    if (r.temp) l.temp = r.temp;
    edges[r.id] = l;
  }

  const rec = (r: LightRecord): CardRecord => ({ kind: r.kind, id: r.id, state: r.state === 'merged' ? 'removed' : r.state, fp: fpOf(r), ...(r.temp ? { temp: r.temp } : {}) });
  const covered = new Set<string>();
  const cards: Card[] = [];
  const push = (c: Omit<Card, 'fp' | 'hints'>) => {
    for (const r of c.records) covered.add(r.kind === 'tombstone' ? `t:${r.n}` : `${r.kind}:${r.id}`);
    cards.push({ ...c, fp: cardFingerprint(c.type, c.records.map((r) => r.fp)), hints: [] });
  };
  const fieldsOf = (r: LightRecord) => r.fields.map((f) => ({ field: f.key, label: f.label, ...(isEmpty(f.before) ? {} : { before: f.before }), ...(isEmpty(f.after) ? {} : { after: f.after }) }));
  const linksOf = (id: string) => {
    const inn: string[] = [];
    const out: string[] = [];
    for (const [eid, e] of Object.entries(edges)) {
      if (e.from !== id && e.to !== id) continue;
      if (e.rel === '互斥' || e.from === id) out.push(eid);
      else inn.push(eid);
    }
    const order = (a: string, b: string) => (edges[b]!.st ? 1 : 0) - (edges[a]!.st ? 1 : 0) || (nodes[edges[a]!.from === id ? edges[a]!.to : edges[a]!.from]?.year ?? 0) - (nodes[edges[b]!.from === id ? edges[b]!.to : edges[b]!.from]?.year ?? 0);
    return { in: inn.sort(order), out: out.sort(order) };
  };
  const whyOf = (r: LightRecord) => {
    const w = r.state === 'modified' ? undefined : whole.get(`${r.kind}:${r.id}`);
    const log = r.reason ?? (r.state === 'modified' ? (() => {
      const f = r.fields.find((x) => x.key === 'change_log');
      const a = typeof f?.after === 'string' ? f.after : '';
      const b = typeof f?.before === 'string' ? f.before : '';
      return a.startsWith(b) ? a.slice(b.length) : a;
    })() : typeof w?.change_log === 'string' ? w.change_log : '');
    const why = log ? parseChangeLog(log) : {};
    const ar = r.state === 'modified' ? r.fields.find((f) => f.key === 'agent_reason')?.after : w?.agent_reason;
    if (typeof ar === 'string' && ar && !why.ai) why.ai = ar;
    if (!why.text && !why.ai) return source.note ? { note: true as const } : undefined;
    return why;
  };
  const meta = (id: string) => {
    const n = nodes[id];
    return { ...(n?.group ? { group: n.group } : {}), ...(n?.year !== undefined ? { year: n.year } : {}), ...(n?.home ? { ending: n.home } : {}) };
  };
  const nodeRecs = records.filter((r) => r.kind === 'node');
  const edgeRecs = records.filter((r) => r.kind === 'edge');
  const addedNodes = new Set(nodeRecs.filter((r) => r.state === 'added').map((r) => r.id));
  const goneNodes = new Set(nodeRecs.filter((r) => r.state === 'removed' || r.state === 'merged').map((r) => r.id));
  for (const r of nodeRecs) {
    const links = linksOf(r.id);
    const w = whole.get(`node:${r.id}`);
    if (r.state === 'added') {
      const own = edgeRecs.filter((e) => e.state === 'added' && (edges[e.id]?.from === r.id || edges[e.id]?.to === r.id));
      push({ key: r.id, type: 'node-added', anchor: r.id, title: nodes[r.id]?.name ?? r.name, summary: `${links.in.length} 条来路 · ${links.out.length} 条去路`, ...meta(r.id), record: w!, links, records: [rec(r), ...own.map(rec)], ...(whyOf(r) ? { why: whyOf(r)! } : {}) });
    } else if (r.state === 'removed' || r.state === 'merged') {
      const own = edgeRecs.filter((e) => (e.state === 'removed' || e.state === 'merged') && (edges[e.id]?.from === r.id || edges[e.id]?.to === r.id));
      const t = [...tombsFor('node', r.id), ...own.flatMap((e) => tombsFor('edge', e.id))];
      push({ key: r.id, type: 'node-removed', anchor: r.id, title: nodes[r.id]?.name ?? r.name, summary: [r.mergedInto ? `并进 ${r.mergedInto}` : '整个删掉', own.length ? `连带删了 ${own.length} 条线` : ''].filter(Boolean).join('，'), ...meta(r.id), record: w!, links, records: [rec(r), ...own.map(rec), ...t], ...(r.mergedInto ? { mergedInto: r.mergedInto } : {}), ...(whyOf(r) ? { why: whyOf(r)! } : {}) });
    } else {
      const yc = r.fields.find((f) => f.key === 'year');
      push({ key: r.id, type: yc ? 'node-year' : 'node-fields', anchor: r.id, title: nodes[r.id]?.name ?? r.name, summary: yc ? `${String(yc.before ?? '?')} → ${String(yc.after ?? '?')}` : `改了${r.fields.map((f) => f.label).join('、')}`, ...meta(r.id), fields: fieldsOf(r), links, records: [rec(r)], ...(whyOf(r) ? { why: whyOf(r)! } : {}) });
    }
  }
  const nameOf = (id: string) => nodes[id]?.name ?? id;
  const rewired = (id: string) => {
    const e = edges[id];
    const parts = [e?.from0 !== undefined ? `起点从〈${nameOf(e.from0)}〉换成〈${nameOf(e.from)}〉` : '', e?.to0 !== undefined ? `终点从〈${nameOf(e.to0)}〉换成〈${nameOf(e.to)}〉` : ''].filter(Boolean);
    if (parts.length && e?.rel0 !== undefined) parts.push(`关系从「${e.rel0 || '（空）'}」改成「${e.rel || '（空）'}」`);
    return parts.join('，');
  };
  for (const r of edgeRecs) {
    if (covered.has(`edge:${r.id}`)) continue;
    const e = edges[r.id];
    const title = e ? `${nodes[e.from]?.name ?? e.from} ${e.rel} ${nodes[e.to]?.name ?? e.to}` : r.name;
    const m = e ? { ...(nodes[e.from]?.year !== undefined ? { year: nodes[e.from]!.year! } : {}), ...(nodes[e.from]?.group ? { group: nodes[e.from]!.group! } : {}) } : {};
    const why = whyOf(r);
    if (r.state === 'added' && e && (addedNodes.has(e.from) || addedNodes.has(e.to))) continue;
    if ((r.state === 'removed' || r.state === 'merged') && e && (goneNodes.has(e.from) || goneNodes.has(e.to))) continue;
    if (r.state === 'removed' || r.state === 'merged') push({ key: r.id, type: 'edge-removed', anchor: r.id, title, summary: '删掉', ...m, record: whole.get(`edge:${r.id}`)!, records: [rec(r), ...tombsFor('edge', r.id)], ...(why ? { why } : {}) });
    else if (r.state === 'modified') {
      const rc = r.fields.find((f) => f.key === 'relation');
      push({ key: r.id, type: 'edge-modified', anchor: r.id, title, summary: rewired(r.id) || (rc ? `${String(rc.before ?? '')} → ${String(rc.after ?? '')}` : `改了${r.fields.map((f) => f.label).join('、')}`), ...m, fields: fieldsOf(r), records: [rec(r)], ...(why ? { why } : {}) });
    } else push({ key: r.id, type: 'edge-added', anchor: r.id, title, summary: '新加的线', ...m, record: whole.get(`edge:${r.id}`)!, records: [rec(r)], ...(why ? { why } : {}) });
  }
  // 两头的节点也是新的、或也删了，却没进节点卡的线（例如节点不在这批记录里）：单独一张。
  for (const r of edgeRecs) {
    if (covered.has(`edge:${r.id}`)) continue;
    push({ key: r.id, type: r.state === 'added' ? 'edge-added' : r.state === 'modified' ? 'edge-modified' : 'edge-removed', anchor: r.id, title: r.name, summary: r.state === 'added' ? '新加的线' : r.state === 'modified' ? '改过的线' : '删掉', records: [rec(r)], ...(r.state === 'modified' ? { fields: fieldsOf(r) } : { record: whole.get(`edge:${r.id}`)! }) });
  }
  for (const r of records.filter((x) => x.kind === 'ending')) {
    const f = r.fields.find((x) => x.key === 'nodes');
    const before = r.state === 'added' ? [] : Array.isArray(f?.before) ? (f.before as string[]) : [];
    const after = r.state === 'removed' ? [] : Array.isArray(f?.after) ? (f.after as string[]) : [];
    const lost = before.filter((x) => !after.includes(x));
    const gained = after.filter((x) => !before.includes(x));
    push({ key: `ending:${r.id}`, type: 'ending', anchor: r.id, title: `${r.id} ${r.name}`.trim(), summary: [lost.length ? `终点节点少了 ${lost.join('、')}` : '', gained.length ? `多了 ${gained.join('、')}` : ''].filter(Boolean).join('，') || '改了名称或家族', ending: r.id, terminals: { before, after }, ...(r.state === 'modified' ? { fields: fieldsOf(r) } : {}), records: [rec(r)] });
  }
  tombs.forEach((t, n) => {
    if (used.has(n)) return;
    push({ key: `tomb:+${n}`, type: 'tombstone', anchor: String(t.id ?? ''), title: `墓碑 ${String(t.id ?? '')}`, summary: `新加了一条「${String(t.action ?? '删除')}」`, tombs: [t], records: [{ kind: 'tombstone', id: String(t.id ?? ''), state: 'added', fp: tombFp(t), n }] });
  });

  // 能由记录本身算出的提示（和完整清单同样的写法）。
  const card = new Map(cards.map((c) => [c.key, c]));
  const hint = (key: string, h: Hint) => card.get(key)?.hints.push(h);
  for (const r of nodeRecs) {
    if (r.state === 'removed') hint(r.id, { by: 'rule', code: 'node-removed', text: `${r.id} 整个节点被删掉了` });
    const yc = r.fields.find((f) => f.key === 'year');
    if (r.state === 'modified' && yc && typeof yc.before === 'number' && typeof yc.after === 'number' && Math.abs(yc.after - yc.before) >= 3) {
      const dy = yc.after - yc.before;
      hint(r.id, { by: 'rule', code: 'year-shift', text: `年份${dy > 0 ? '推后' : '提前'}了 ${Math.abs(dy)} 年（${yc.before} → ${yc.after}）` });
    }
    const w = whole.get(`node:${r.id}`);
    if (r.state === 'added' && typeof w?.status === 'string' && w.status && w.status !== '尚无迹象') hint(r.id, { by: 'rule', code: 'status-started', text: `新节点的现状是「${w.status}」，不是「尚无迹象」：看看现状的依据站不站得住` });
  }
  for (const r of edgeRecs) {
    const rc = r.fields.find((f) => f.key === 'relation');
    if (r.state === 'modified' && rc) for (const c of cards.filter((k) => k.records.some((x) => x.id === r.id && x.kind === 'edge'))) c.hints.push({ by: 'rule', code: 'relation-changed', ...(c.anchor !== r.id ? { ref: r.id } : {}), text: `${r.id} 的关系从「${String(rc.before ?? '（空）')}」改成了「${String(rc.after ?? '（空）')}」` });
  }
  // 删之前年份倒着的线：删除理由说的是别的事的不提示；看不出终点是不是持续型的也不提示。
  const tombLog = (id: string) => String(tombs.filter((t) => t.kind === '连线' && t.id === id).at(-1)?.change_log ?? '');
  for (const r of edgeRecs.filter((x) => x.state === 'removed' || x.state === 'merged')) {
    if (!removedOverOrder(parseChangeLog(r.reason ?? tombLog(r.id)))) continue;
    const s = edgeSide(edges[r.id]!, { nodes, partial: true }, 'before');
    if (s.order !== 'late') continue;
    for (const c of cards.filter((k) => k.records.some((x) => x.id === r.id && x.kind === 'edge'))) c.hints.push({ by: 'rule', code: 'removed-for-order', ...(c.anchor !== r.id ? { ref: r.id } : {}), text: removedForOrderText(c.anchor !== r.id ? r.id : '', s.fromYear!, s.toYear!) });
  }
  for (const c of cards.filter((k) => k.type === 'ending' && k.terminals)) {
    const lost = c.terminals!.before.filter((x) => !c.terminals!.after.includes(x));
    const gained = c.terminals!.after.filter((x) => !c.terminals!.before.includes(x));
    if (c.records[0]?.state === 'modified') {
      if (lost.length) c.hints.push({ by: 'rule', code: 'ending-terminal', text: `终局 ${c.anchor} 的终点节点少了 ${lost.join('、')}` });
      if (gained.length) c.hints.push({ by: 'rule', code: 'ending-terminal', text: `终局 ${c.anchor} 的终点节点多了 ${gained.join('、')}` });
    }
  }
  for (const r of records) {
    const texts =
      r.state === 'modified'
        ? r.fields.flatMap((f) => (typeof f.after === 'string' ? newTexts(typeof f.before === 'string' ? { [f.key]: f.before } : undefined, { [f.key]: f.after }) : []))
        : r.state === 'added'
          ? newTexts(undefined, whole.get(`${r.kind}:${r.id}`)!)
          : [];
    for (const [word, by, code] of [
      ['把握低', 'drafter', 'low-confidence'],
      ['请负责人', 'ask', 'ask-owner'],
    ] as const) {
      const t = texts.find((x) => x.text.includes(word));
      if (!t) continue;
      for (const c of cards.filter((k) => k.records.some((x) => x.id === r.id && x.kind === r.kind))) c.hints.push({ by, code, ...(c.anchor !== r.id ? { ref: r.id } : {}), text: `${r.id} 的${r.fields.find((f) => f.key === t.field)?.label ?? t.field}里写着：${t.text.slice(0, 80)}` });
    }
  }

  const count = (kind: RecordKind) => {
    const xs = records.filter((r) => r.kind === kind);
    return { before: 0, after: 0, added: xs.filter((r) => r.state === 'added').length, modified: xs.filter((r) => r.state === 'modified').length, removed: xs.filter((r) => r.state === 'removed' || r.state === 'merged').length };
  };
  const zero = { before: 0, after: 0, added: 0, modified: 0, removed: 0 };
  return {
    format: 'qidian-changes',
    version: 1,
    generatedAt: '',
    source,
    counts: { nodes: count('node'), edges: count('edge'), endings: count('ending'), sources: zero, citations: zero, tombstones: { before: 0, after: 0, added: tombs.length, removed: 0 } },
    alerts: [],
    files: [],
    years: { from: 2026, to: 2055, groups: [], before: [], after: [], added: [], modified: [] },
    issues: [],
    issuesTotal: 0,
    checked: false,
    cutoff: [],
    unreviewed: 0,
    changed: records.length + tombs.length,
    partial: true,
    nodes,
    edges,
    endings: {},
    sources: {},
    citations: {},
    cards,
  };
}
