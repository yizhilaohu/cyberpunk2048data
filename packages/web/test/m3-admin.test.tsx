// @vitest-environment happy-dom
/**
 * 管理页里改图的两块：管理员钥匙（生成要再输一次密码、只显示一次、列表、作废）、改图草稿（按节点分组的改前改后、局部图、
 * 检查、能不能发布、撤掉一步、丢弃、发布的结果）。接入点用一个假的客户端代替；分块的导航和演示模式的说明走整个网站。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App.tsx';
import { AdminKeysPanel, DraftPanel, draftLight } from '../src/admin/AdminGraph.tsx';
import { lightChangeList } from '../src/review/light.ts';
import { AdminError, type AdminClient, type AdminKeyRow, type ReviewReply } from '../src/admin/client.ts';
import { createMemoryApi } from '../src/comments/memory.ts';
import type { CommentsApi } from '../src/comments/types.ts';
import type { ReviewGraphNode } from '../src/lib/graph-edit.ts';
import { CG_SIDE_MAX, layoutChangeGraph, pickChangeGraph, reviewChangeGraph } from '../src/lib/change-graph.ts';
import { ToastProvider } from '../src/components/Toast.tsx';
import { Providers, click, flush, getByText, queryByText, render, typeInto, waitFor } from './dom.tsx';

let mounted: { unmount(): Promise<void> } | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function settle(n = 6) {
  for (let k = 0; k < n; k++) await flush();
}

/** 审核台是用到才载入的一块代码：等它出来。 */
const deskReady = (c: HTMLElement) => waitFor(c, '.rv-desk');

const ADMIN = { email: 'admin@example.com', password: 'demo-password' };

/** 已经以管理员登录的评论接口（内存实现），外加生成钥匙时另登录一份会话的能力。 */
async function adminApi(): Promise<CommentsApi & { sessions: string[] }> {
  const api = createMemoryApi({ admins: [ADMIN] });
  await api.signInAdmin(ADMIN.email, ADMIN.password);
  const sessions: string[] = [];
  return Object.assign(Object.create(api) as CommentsApi, api, {
    demo: false,
    sessions,
    async separateSession(email: string, password: string) {
      if (password !== ADMIN.password) throw new Error('邮箱或密码不对。');
      sessions.push(email);
      return JSON.stringify({ 'qidian.auth': '{"access_token":"x"}' });
    },
  });
}

function fakeClient(over: Partial<AdminClient> = {}): AdminClient & { calls: string[] } {
  const calls: string[] = [];
  let keys: AdminKeyRow[] = [];
  const c: AdminClient = {
    review: async () => REVIEW,
    drafts: async () => [{ id: 3, status: 'published', note: '上一份', op_count: 2, created_at: '2026-12-16T10:00:00Z', updated_at: '2026-12-16T10:00:00Z', closed_at: '2026-12-16T11:00:00Z', published_commit: 'abc1234def' }],
    undo: async (rev) => void calls.push(`undo ${rev}`),
    discard: async (rev) => void calls.push(`discard ${rev}`),
    removeChange: async (rev, targets) => (calls.push(`remove ${rev} ${targets.map((t) => t.id).join('+')}`), { rev: rev + 1, removed: [] }),
    publish: async (rev) => {
      calls.push(`publish ${rev}`);
      return { published: true, commit: 'f'.repeat(40), title: 'Update graph', files: [], ids: {}, marked: true, message: '已发布到 main。' };
    },
    revert: async () => ({ rev: 1, steps: 1 }),
    setResponses: async (rev) => (calls.push(`responses ${rev}`), rev + 1),
    setRespondsTo: async (rev) => (calls.push(`responds ${rev}`), rev + 1),
    keys: async () => keys,
    async createKey(label, dump) {
      calls.push(`create ${label} ${dump.length > 0}`);
      keys = [{ id: 1, label, created_at: '2026-12-17T09:00:00Z', last_used_at: null, revoked_at: null }];
      return `qa_${'k'.repeat(43)}`;
    },
    async revokeKey(id) {
      calls.push(`revoke ${id}`);
      keys = keys.map((k) => (k.id === id ? { ...k, revoked_at: '2026-12-17T10:00:00Z' } : k));
    },
    ...over,
  };
  return Object.assign(c, { calls });
}

const field = (key: string, label: string, before: unknown, after: unknown) => ({ key, label, before, after });
const REVIEW: ReviewReply = {
  draft: { id: 7, rev: 4, status: 'open', base_commit: 'a'.repeat(40), note: '合并重复的台阶', responds_to: ['00000000-0000-4000-8000-000000000001'], created_at: '2026-12-17T09:00:00Z', updated_at: '2026-12-17T09:30:00Z' },
  snapshot: 'a'.repeat(40),
  ops: [
    { index: 0, text: '改节点 N1：注意 （空） → 「加的」' },
    { index: 1, text: '把节点 N4 并进 N2：同一件事' },
  ],
  summary: { nodes: { added: 1, removed: 1, modified: 1 }, edges: { added: 1, removed: 0, modified: 0 }, endings: { added: 0, removed: 0, modified: 0 }, tombstones: 1 },
  nodes: [
    { id: 'N1', name: '门槛甲', state: 'modified', fields: [field('note', '注意', null, '加的')] },
    { id: 'N4', name: '挂接事件', state: 'merged', mergedInto: 'N2', reason: '同一件事', fields: [] },
    { id: 'N21', temp: '+N1', name: '新的门槛', state: 'added', fields: [field('name', '名字', null, '新的门槛')] },
  ],
  edges: [{ id: 'E20', temp: '+E1', name: 'N1 促进 N21', state: 'added', from: 'N1', to: 'N21', fields: [field('relation', '关系', null, '促进')] }],
  endings: [],
  tombstones: [{ kind: '节点', id: 'N4', action: '合并', merged_into: 'N2' }],
  ids: { '+N1': 'N21', '+E1': 'E20' },
  conflicts: [],
  effects: [{ index: 1, message: '2 条线改连到 N2' }],
  validation: { errors: [], warnings: [{ level: 'warning', rule: 'node.dead_end', id: 'N21', message: '节点 N21 新的门槛：没有去路' }], infos: 0 },
  graph: {
    nodes: [
      { id: 'N1', name: '门槛甲', year: 2035, state: 'modified' },
      { id: 'N21', name: '新的门槛', year: 2041, state: 'added' },
      { id: 'N4', name: '挂接事件', year: 2031, state: 'merged' },
      { id: 'N3', name: '台阶二', year: 2030, state: 'context' },
    ],
    edges: [
      { id: 'E20', from: 'N1', to: 'N21', relation: '促进', state: 'added' },
      { id: 'E2', from: 'N3', to: 'N1', relation: '前提', state: 'context' },
    ],
    truncated: false,
  },
  publishable: true,
  blockers: [],
  publish: { configured: true, message: '' },
};

async function mount(node: React.ReactNode, api: CommentsApi) {
  mounted = await render(
    <Providers comments={api}>
      <ToastProvider>{node}</ToastProvider>
    </Providers>,
  );
  await settle();
  return mounted as unknown as { container: HTMLElement };
}

describe('管理员钥匙', () => {
  it('再输一次密码生成：钥匙只显示一次（连同发给助手的一句话），列表里有最后使用时间；作废要确认', async () => {
    const api = await adminApi();
    const client = fakeClient();
    const { container } = await mount(<AdminKeysPanel client={client} endpoint="https://x.supabase.co/functions/v1/agent" />, api);
    expect(getByText(container, '还没有。')).toBeTruthy();
    const [label, password] = [...container.querySelectorAll('input')];
    await typeInto(label, '笔记本');
    await typeInto(password, 'wrong');
    await click(getByText(container, '生成', 'button'));
    await settle();
    expect(getByText(container, '邮箱或密码不对')).toBeTruthy();
    expect(client.calls).toEqual([]);
    await typeInto(password, ADMIN.password);
    await click(getByText(container, '生成', 'button'));
    await settle();
    expect(api.sessions).toEqual([ADMIN.email]);
    expect(client.calls).toEqual(['create 笔记本 true']);
    const fresh = container.querySelector('.admin-keys-fresh')!;
    expect(fresh.textContent).toContain(`qa_${'k'.repeat(43)}`);
    expect(fresh.textContent).toContain('只显示这一次');
    expect(fresh.textContent).toContain(`https://x.supabase.co/functions/v1/agent?key=qa_${'k'.repeat(43)}`);
    expect(getByText(container, '没用过')).toBeTruthy();
    await click(getByText(container, '我已经存好了', 'button'));
    expect(container.querySelector('.admin-keys-fresh')).toBeNull();
    expect(container.textContent).not.toContain(`qa_${'k'.repeat(43)}`);
    vi.stubGlobal('confirm', vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true));
    await click(getByText(container, '作废', 'button'));
    expect(client.calls).not.toContain('revoke 1');
    await click(getByText(container, '作废', 'button'));
    await settle();
    expect(client.calls).toContain('revoke 1');
    expect(getByText(container, '已作废')).toBeTruthy();
  });
});

describe('改图草稿', () => {
  it('审阅：计数、说明、回应的评论、检查（只列新带来的）、局部图、按节点分组的改前改后、每一步、以前的草稿', async () => {
    const { container } = await mount(<DraftPanel client={fakeClient()} />, await adminApi());
    const text = container.textContent ?? '';
    for (const s of ['草稿 #7', '节点：新加 1，删除 1，修改 1', '说明：合并重复的台阶', '发布后回应这些评论（1 条）', '警告：节点 N21 新的门槛：没有去路', '2 条线改连到 N2', '把节点 N4 并进 N2：同一件事', '已发布（abc1234）']) expect(text).toContain(s);
    // 审核台（老接入点没给清单，由按记录的改前改后拼）：一处改动一张卡。新加的线跟着新节点在一张卡里，写明临时编号；
    // 合并写明并进谁和理由；改过的字段列改前改后。
    await deskReady(container);
    const cards = [...container.querySelectorAll('.draft-desk .rv-stack-item')];
    expect(cards).toHaveLength(3);
    const added = cards.find((c) => c.textContent!.includes('N21'))!;
    expect(added.textContent).toContain('+E1');
    expect(added.textContent).toContain('草稿里的临时编号 +N1');
    expect(added.textContent).toContain('没问题 = 同意加这个节点和 1 条新线');
    const merged = cards.find((c) => c.textContent!.includes('N4'))!;
    expect(merged.textContent).toContain('并进 N2');
    expect(merged.textContent).toContain('同一件事');
    expect(merged.textContent).toContain('没问题 = 同意把这个节点并进 N2');
    const changed = cards.find((c) => c.textContent!.includes('改了注意'))!;
    expect(changed.textContent).toContain('（空）');
    expect(changed.textContent).toContain('加的');
    // 局部图在审核台上面
    expect(container.querySelector('.change-graph')!.compareDocumentPosition(container.querySelector('.draft-desk')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 局部图是和版本差异页同一个部件（老接入点没有 context，用 nodes、edges 拼）
    expect(container.querySelector('.change-graph')).toBeTruthy();
    expect(container.querySelectorAll('.cg-wide .cg-node.is-added')).toHaveLength(1);
    expect(container.querySelectorAll('.cg-wide .cg-node.is-merged')).toHaveLength(1);
    expect(container.querySelectorAll('.cg-wide .cg-node.is-modified')).toHaveLength(1);
    expect(container.querySelectorAll('.cg-wide .cg-edge.is-added')).toHaveLength(1);
  });

  it('撤掉一步、丢弃（要确认）、发布（要确认）都带着草稿的版本号', async () => {
    const client = fakeClient();
    const { container } = await mount(<DraftPanel client={client} />, await adminApi());
    await click(getByText(container, '撤掉最后一步', 'button'));
    await settle();
    vi.stubGlobal('confirm', vi.fn(() => true));
    await click(getByText(container, '丢弃草稿', 'button'));
    await settle();
    await click(getByText(container, '发布', 'button'));
    await settle();
    expect(client.calls).toEqual(['undo 4', 'discard 4', 'publish 4']);
  });

  it('不能发布：按钮不可点，写明原因；发布还没配置时说出来；发布被拒时列出原因', async () => {
    const blocked = { ...REVIEW, publishable: false, blockers: ['校验有 1 个错误，改掉才能发布（警告不拦）。'], validation: { ...REVIEW.validation, errors: [{ level: 'error' as const, rule: 'edge.self_loop', message: '连线 E20：起点终点都是 N1' }] } };
    const a = await mount(<DraftPanel client={fakeClient({ review: async () => blocked })} />, await adminApi());
    expect((getByText(a.container, '发布', 'button') as HTMLButtonElement).disabled).toBe(true);
    expect(a.container.textContent).toContain('错误：连线 E20：起点终点都是 N1');
    expect(a.container.textContent).toContain('改掉才能发布');
    await mounted!.unmount();
    mounted = null;
    const b = await mount(<DraftPanel client={fakeClient({ review: async () => ({ ...REVIEW, publish: { configured: false, message: '发布还没配置：……' } }) })} />, await adminApi());
    expect((getByText(b.container, '发布', 'button') as HTMLButtonElement).disabled).toBe(true);
    expect(b.container.textContent).toContain('发布还没配置');
    await mounted!.unmount();
    mounted = null;
    const client = fakeClient({ publish: async () => Promise.reject(new AdminError('没有发布：草稿开始以后 main 上同一个字段也改了。', 409, 'conflict', ['第 1 步：节点 N1 的「注意」两边都改了'])) });
    const c = await mount(<DraftPanel client={client} />, await adminApi());
    vi.stubGlobal('confirm', vi.fn(() => true));
    await click(getByText(c.container, '发布', 'button'));
    await settle();
    expect(c.container.querySelector('.draft-problems')!.textContent).toContain('「注意」两边都改了');
  });

  it('没有进行中的草稿：说明草稿从哪里来', async () => {
    const { container } = await mount(<DraftPanel client={fakeClient({ review: async () => ({ ...REVIEW, draft: null, ops: [], nodes: [], edges: [] }) })} />, await adminApi());
    expect(getByText(container, '没有进行中的草稿')).toBeTruthy();
    expect(queryByText(container, '发布', 'button')).toBeNull();
  });
});

describe('局部图和分组', () => {
  it('三栏：连进来的在左、改动的在中、连出去的在右；每边先画几个，多的数一下', () => {
    const nodes: ReviewGraphNode[] = [{ id: 'N1', name: '改的', year: 2030, state: 'modified' }];
    const edges = [];
    for (let i = 0; i < CG_SIDE_MAX + 3; i++) {
      nodes.push({ id: `N${100 + i}`, name: `进${i}`, year: 2020 + i, state: 'context' });
      edges.push({ id: `E${i}`, from: `N${100 + i}`, to: 'N1', relation: '促进', state: 'context' as const });
    }
    nodes.push({ id: 'N200', name: '出', year: 2040, state: 'context' });
    edges.push({ id: 'E200', from: 'N1', to: 'N200', relation: '促进', state: 'context' as const });
    const g = reviewChangeGraph({ nodes: [{ id: 'N1', name: '改的', state: 'modified', fields: [] }], edges: [], endings: [], graph: { nodes, edges } });
    const p = pickChangeGraph(g, { view: 'overlay' });
    const l = layoutChangeGraph(p);
    expect(l.pos.get('N1')!.col).toBe('mid');
    expect(l.pos.get('N100')!.col).toBe('left');
    expect(l.pos.get('N200')!.col).toBe('right');
    expect([p.hiddenLeft, p.hiddenRight]).toEqual([3, 0]);
    expect(l.pos.has(`N${100 + CG_SIDE_MAX + 2}`)).toBe(false);
  });

  it('老接入点没给清单：拼的清单里线跟着新节点、删掉的节点那张卡；两头都没改动的线自成一张', () => {
    const r = { ...REVIEW, edges: [...REVIEW.edges, { id: 'E99', name: 'N8 促进 N9', state: 'added' as const, from: 'N8', to: 'N9', fields: [field('relation', '关系', null, '促进')] }] };
    const list = lightChangeList(draftLight(r)!);
    expect(list.partial).toBe(true);
    expect(list.cards.map((c) => [c.type, c.key, c.records.map((x) => x.id)])).toEqual([
      ['node-fields', 'N1', ['N1']],
      ['node-removed', 'N4', ['N4', 'N4']],
      ['node-added', 'N21', ['N21', 'E20']],
      ['edge-added', 'E99', ['E99']],
    ]);
    expect(list.source).toMatchObject({ kind: 'draft', ref: '7', title: '合并重复的台阶' });
    expect(draftLight({ ...REVIEW, draft: null })).toBeNull();
  });

  it('拼的清单里倒着的线被删：没写理由、理由说的是年份的提示先挪年份，理由说的是别的事的不提示', () => {
    const gone = (id: string, reason?: string) => ({ kind: 'edge' as const, id, name: id, state: 'removed' as const, from: 'N8', to: 'N9', fields: [field('from', '起点', 'N8', null), field('relation', '关系', '前提', null), field('to', '终点', 'N9', null)], ...(reason ? { reason } : {}) });
    const list = lightChangeList({
      ...draftLight(REVIEW)!,
      records: [gone('E1'), gone('E2', '年份颠倒，删去'), gone('E3', '和 E7 说的是同一件事'), gone('E4')],
      tombstones: [{ kind: '连线', id: 'E4', action: '删除', change_log: '方向说不准' }],
      context: { nodes: { N8: ['晚来的事', 2040, '', '', '', ''], N9: ['早先的事', 2035, '', '', '', ''] }, edges: [] },
    });
    expect(list.cards.filter((c) => c.hints.some((h) => h.code === 'removed-for-order')).map((c) => c.key)).toEqual(['E1', 'E2']);
  });

});

describe('管理页的分块', () => {
  it('登录后有四块，审核放第一个；演示模式下改图和钥匙两块说明要在正式网站上用', async () => {
    localStorage.setItem('qidian.onboarded.v1', '1');
    const api = createMemoryApi({ demo: true, admins: [ADMIN] });
    await api.signInAdmin(ADMIN.email, ADMIN.password);
    history.replaceState(null, '', '#/admin?tab=draft');
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}', { headers: { 'content-type': 'application/json' } }));
    mounted = await render(
      <Providers comments={api}>
        <App />
      </Providers>,
    );
    await settle(10);
    const c = (mounted as unknown as { container: HTMLElement }).container;
    const tabs = [...c.querySelectorAll('.admin-tabs a')].map((a) => a.textContent);
    expect(tabs).toEqual(['审核', '评论', '改图草稿', '管理员钥匙']);
    expect(c.querySelector('.admin-tabs a.is-on')!.textContent).toBe('改图草稿');
    expect(c.textContent).toContain('演示模式没有接入点');
  });
});
