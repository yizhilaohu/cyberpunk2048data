// @vitest-environment happy-dom
/**
 * 评论的不带界面的部分：内存实现照数据库规则办事（身份、只改自己的、管理员、隐藏、一层回复、表态、限频、暂停、长度），
 * 对象的写法和名字、后端怎么选、管理列表的筛选、导出的每一格。不连网。
 */
import { readXlsx } from '@cyberpunk2048data/graph-core';
import { beforeEach, describe, expect, it } from 'vitest';
import { backendMode, DEMO_FLAG } from '../src/comments/config.ts';
import { buildXlsx, EXPORT_HEADER, exportRows, localTime } from '../src/comments/export.ts';
import { createMemoryApi, type MemoryCommentsApi } from '../src/comments/memory.ts';
import { rowTouchesEnding, rowTouchesGroup, targetDirections, targetHref, targetLabel } from '../src/comments/target.ts';
import { checkNewComment, CommentsError, displayName, LIMITS, parseTargetKey, RATE, targetKey, type CommentRow, type NewComment, type Target } from '../src/comments/types.ts';
import { threads } from '../src/components/Comments.tsx';
import { buildModel } from '../src/lib/model.ts';
import { EMPTY_ADMIN_FILTER, filterAdminRows } from '../src/pages/CommentsPages.tsx';
import { fixtureBundle } from './fixtures.ts';

const m = buildModel(fixtureBundle().index);
const ADMIN = { email: 'admin@test.local', password: 'pw' };

function draft(over: Partial<NewComment> = {}): NewComment {
  return { target: { kind: 'node', ids: ['N3'] }, type: '质疑', body: '年份依据是什么？', nickname: '', authorDirections: [], targetDirections: ['D2'], dataVersion: 'abc1234', ...over };
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return e instanceof CommentsError ? e.code : `unexpected: ${String(e)}`;
  }
}

/** 一个带假时钟的内存后端。 */
function setup(): { api: MemoryCommentsApi; clock: { t: number } } {
  const clock = { t: Date.parse('2026-12-13T10:00:00Z') };
  return { api: createMemoryApi({ now: () => clock.t, admins: [ADMIN] }), clock };
}

describe('内存实现：身份和写评论', () => {
  it('没有身份不能写也不能表态；拿到游客身份后能写，作者、状态、隐藏都从默认值开始', async () => {
    const { api } = setup();
    expect(await api.getSession()).toBeNull();
    expect(await code(api.create(draft()))).toBe('auth');
    expect(await code(api.react({ kind: 'node', ids: ['N3'] }, '合理'))).toBe('auth');
    const me = await api.ensureGuest();
    expect(me.isAnonymous).toBe(true);
    expect(me.isAdmin).toBe(false);
    expect(await api.ensureGuest()).toEqual(me); // 再要一次还是同一个身份
    const row = await api.create(draft({ nickname: '  李工 ', body: '  年份依据是什么？\n第二行  ' }));
    expect(row).toMatchObject({
      authorId: me.userId,
      targetKind: 'node',
      targetIds: ['N3'],
      targetKey: 'node:N3',
      targetDirections: ['D2'],
      parentId: null,
      type: '质疑',
      body: '年份依据是什么？\n第二行',
      nickname: '李工',
      dataVersion: 'abc1234',
      status: '待处理',
      hidden: false,
      deleted: false,
      editedAt: null,
    });
  });

  it('一组节点：编号去重、按编号排序；少于 2 个被拒绝', async () => {
    const { api } = setup();
    await api.ensureGuest();
    const row = await api.create(draft({ target: { kind: 'group', ids: ['N3', 'N1', 'N3'] }, type: '疑似重复' }));
    expect(row.targetIds).toEqual(['N1', 'N3']);
    expect(row.targetKey).toBe('group:N1,N3');
    expect(await code(api.create(draft({ target: { kind: 'group', ids: ['N3', 'N3'] } })))).toBe('invalid');
  });

  it('回复只有一层：回复跟随原评论的对象，没有类型；回复不能再被回复', async () => {
    const { api } = setup();
    await api.ensureGuest();
    const top = await api.create(draft({ target: { kind: 'ending', ids: ['D9'] }, targetDirections: [] }));
    const reply = await api.create(draft({ target: undefined, type: undefined, parentId: top.id, body: '同意' }));
    expect(reply).toMatchObject({ parentId: top.id, targetKind: 'ending', targetIds: ['D9'], targetKey: 'ending:D9', type: null });
    expect(await code(api.create(draft({ target: undefined, parentId: reply.id, body: '再回一层' })))).toBe('invalid');
    expect(await code(api.create(draft({ target: undefined, parentId: 'no-such-id', body: 'x' })))).toBe('invalid');
  });

  it('长度：内容 1–2000 字，称呼最多 24 字；空内容被拒绝', async () => {
    const { api } = setup();
    await api.ensureGuest();
    expect(await code(api.create(draft({ body: '   ' })))).toBe('invalid');
    expect(await code(api.create(draft({ body: '字'.repeat(LIMITS.body + 1) })))).toBe('invalid');
    expect(await code(api.create(draft({ body: '字'.repeat(LIMITS.body) })))).toBe('ok');
    expect(await code(api.create(draft({ nickname: '名'.repeat(LIMITS.nickname + 1) })))).toBe('invalid');
  });
});

describe('内存实现：改、删、管理员', () => {
  it('作者能改自己的评论（记下修改时间）；别人改不了也删不了', async () => {
    const { api, clock } = setup();
    const a = await api.ensureGuest();
    const row = await api.create(draft());
    clock.t += 60_000;
    const edited = await api.edit(row.id, '改过的内容');
    expect(edited.body).toBe('改过的内容');
    expect(edited.editedAt).toBe(new Date(clock.t).toISOString());
    await api.signOut();
    const b = await api.ensureGuest();
    expect(b.userId).not.toBe(a.userId);
    expect(await code(api.edit(row.id, '冒改'))).toBe('forbidden');
    expect(await code(api.remove(row.id))).toBe('forbidden');
  });

  it('删除是软删除：内容清空、标记已删除；删掉的不能再改', async () => {
    const { api } = setup();
    await api.ensureGuest();
    const row = await api.create(draft());
    const gone = await api.remove(row.id);
    expect(gone).toMatchObject({ deleted: true, body: '' });
    expect(await code(api.edit(row.id, '复活'))).toBe('forbidden');
    expect((await api.list({ targetKey: 'node:N3' })).map((r) => r.id)).toEqual([row.id]); // 行还在，界面决定怎么显示
    expect((await api.stats()).get('node:N3')?.comments ?? 0).toBe(0);
  });

  it('状态和隐藏只有管理员能改；隐藏的只有作者和管理员看得到，也不计数', async () => {
    const { api } = setup();
    const author = await api.ensureGuest();
    const row = await api.create(draft());
    expect(await code(api.setStatus(row.id, '已采纳'))).toBe('forbidden');
    expect(await code(api.setHidden(row.id, true))).toBe('forbidden');
    expect(await code(api.signInAdmin(ADMIN.email, 'wrong'))).toBe('auth');
    const admin = await api.signInAdmin(ADMIN.email, ADMIN.password);
    expect(admin).toMatchObject({ isAdmin: true, isAnonymous: false, email: ADMIN.email });
    expect((await api.setStatus(row.id, '已采纳')).status).toBe('已采纳');
    expect((await api.setHidden(row.id, true)).hidden).toBe(true);
    expect((await api.list({})).length).toBe(1); // 管理员看得到
    expect((await api.stats()).get('node:N3')?.comments ?? 0).toBe(0);
    // 管理员也改不了别人的内容
    expect(await code(api.edit(row.id, '管理员改内容'))).toBe('forbidden');
    await api.signOut();
    expect((await api.list({})).length).toBe(0); // 没身份看不到
    const other = await api.ensureGuest(); // 另一个游客
    expect(other.userId).not.toBe(author.userId);
    expect((await api.list({})).length).toBe(0);
    // 作者本人看得到自己被隐藏的评论
    api.seed([{ id: 'mine-hidden', authorId: other.userId, targetIds: ['N5'], body: '我的', hidden: true }]);
    expect((await api.list({})).map((r) => r.id)).toEqual(['mine-hidden']);
  });

  it('全站暂停：只有管理员能开；开了以后游客不能写评论和表态，管理员照常', async () => {
    const { api } = setup();
    await api.ensureGuest();
    expect(await code(api.setPaused(true))).toBe('forbidden');
    await api.signInAdmin(ADMIN.email, ADMIN.password);
    await api.setPaused(true);
    expect((await api.getSettings()).paused).toBe(true);
    expect(await code(api.create(draft()))).toBe('ok');
    await api.signOut();
    await api.ensureGuest();
    expect(await code(api.create(draft()))).toBe('paused');
    expect(await code(api.react({ kind: 'node', ids: ['N3'] }, '合理'))).toBe('paused');
  });
});

describe('内存实现：表态和限频', () => {
  it('合理 / 存疑：一人一个对象一票，可改可撤；汇总只给数字', async () => {
    const { api } = setup();
    const t: Target = { kind: 'node', ids: ['N5'] };
    await api.ensureGuest();
    await api.react(t, '合理');
    expect((await api.stats()).get('node:N5')).toEqual({ comments: 0, agree: 1, doubt: 0 });
    await api.react(t, '存疑');
    expect((await api.stats()).get('node:N5')).toEqual({ comments: 0, agree: 0, doubt: 1 });
    expect((await api.myReactions()).get('node:N5')).toBe('存疑');
    await api.signOut();
    await api.ensureGuest();
    await api.react(t, '存疑');
    expect((await api.stats()).get('node:N5')).toEqual({ comments: 0, agree: 0, doubt: 2 });
    await api.react(t, null);
    expect((await api.stats()).get('node:N5')).toEqual({ comments: 0, agree: 0, doubt: 1 });
    expect((await api.myReactions()).has('node:N5')).toBe(false);
  });

  it('评论每 10 分钟最多 10 条，过了 10 分钟又能写；每天最多 60 条；管理员不受限', async () => {
    const { api, clock } = setup();
    await api.ensureGuest();
    for (let k = 0; k < RATE.comment.per10; k++) expect(await code(api.create(draft()))).toBe('ok');
    expect(await code(api.create(draft()))).toBe('rate');
    clock.t += 10 * 60_000 + 1;
    expect(await code(api.create(draft()))).toBe('ok');
    // 一天的上限：每 10 分钟写满 10 条，写到 60 条为止
    let sent = RATE.comment.per10 + 1;
    while (sent < RATE.comment.perDay) {
      clock.t += 10 * 60_000 + 1;
      for (let k = 0; k < RATE.comment.per10 && sent < RATE.comment.perDay; k++, sent++) expect(await code(api.create(draft()))).toBe('ok');
    }
    clock.t += 10 * 60_000 + 1;
    expect(await code(api.create(draft()))).toBe('rate');
    await api.signInAdmin(ADMIN.email, ADMIN.password);
    for (let k = 0; k < RATE.comment.per10 + 5; k++) expect(await code(api.create(draft()))).toBe('ok');
  });

  it('演示模式的数据存在给定的 storage 里，刷新后还在', async () => {
    const storage = window.sessionStorage;
    storage.clear();
    const a = createMemoryApi({ storage, storageKey: 'k' });
    await a.ensureGuest();
    await a.create(draft({ body: '刷新后还在吗' }));
    const b = createMemoryApi({ storage, storageKey: 'k' });
    expect((await b.list({})).map((r) => r.body)).toEqual(['刷新后还在吗']);
    expect(await b.getSession()).not.toBeNull();
  });
});

describe('对象、名字、后端选择', () => {
  beforeEach(() => sessionStorage.clear());

  it('对象的规范写法：一组节点去重排序（按字符编码，和数据库 collate "C" 一样），单个对象原样', () => {
    expect(targetKey({ kind: 'group', ids: ['N10', 'N2', 'a1', 'N2', 'B7'] })).toBe('group:B7,N10,N2,a1');
    expect(targetKey({ kind: 'node', ids: ['N3'] })).toBe('node:N3');
    expect(parseTargetKey('group:N1,N3')).toEqual({ kind: 'group', ids: ['N1', 'N3'] });
    expect(parseTargetKey('bogus:N1')).toBeNull();
    expect(parseTargetKey('N1')).toBeNull();
  });

  it('称呼：填了用填的，没填显示「游客-」加身份编号后四位', () => {
    expect(displayName({ nickname: ' 李工 ', authorId: 'x' })).toBe('李工');
    expect(displayName({ nickname: '', authorId: '3f2a9c1e-0000-4000-8000-00000000beef' })).toBe('游客-BEEF');
  });

  it('发出前的本地检查', () => {
    expect(checkNewComment(draft())).toBeNull();
    expect(checkNewComment(draft({ body: '' }))).toContain('不能为空');
    expect(checkNewComment(draft({ type: undefined }))).toContain('类型');
    expect(checkNewComment(draft({ target: { kind: 'node', ids: ['N1', 'N2'] } }))).toContain('编号');
    expect(checkNewComment(draft({ target: undefined, type: undefined, parentId: 'p' }))).toBeNull();
  });

  it('对象的名字、链接和主方向', () => {
    expect(targetLabel(m, { kind: 'node', ids: ['N3'] })).toBe('台阶二');
    expect(targetLabel(m, { kind: 'edge', ids: ['E1'] })).toBe('台阶一 → 台阶二（促进）');
    expect(targetLabel(m, { kind: 'ending', ids: ['D9'] })).toBe('D9 测试终局');
    expect(targetLabel(m, { kind: 'direction', ids: ['D3'] })).toBe('世界模型');
    expect(targetLabel(m, { kind: 'group', ids: ['N1', 'N3'] })).toBe('2 个节点：门槛甲、台阶二');
    expect(targetLabel(m, { kind: 'node', ids: ['N404'] })).toBe('N404（数据里已没有）');
    expect(targetHref({ kind: 'edge', ids: ['E1'] })).toBe('#/comments?edge=E1');
    expect(targetHref({ kind: 'group', ids: ['N1', 'N3'] })).toBe('#/basket?ids=N1%2CN3');
    expect(targetDirections(m, { kind: 'edge', ids: ['E1'] })).toEqual(['D1', 'D2']);
    expect(targetDirections(m, { kind: 'group', ids: ['N2', 'N1', 'N5'] })).toEqual(['D1', 'D3']);
    expect(targetDirections(m, { kind: 'ending', ids: ['D9'] })).toEqual([]);
    // 和终局、组的关系（筛选用）
    expect(rowTouchesEnding(m, row({ targetIds: ['N11'] }), 'D9')).toBe(true);
    expect(rowTouchesEnding(m, row({ targetKind: 'ending', targetIds: ['D9'] }), 'D9')).toBe(true);
    expect(rowTouchesEnding(m, row({ targetKind: 'edge', targetIds: ['E3'] }), 'D9')).toBe(true);
    expect(rowTouchesEnding(m, row({ targetIds: ['N12'] }), 'D9')).toBe(false);
    expect(rowTouchesGroup(m, row({ targetKind: 'edge', targetIds: ['E5'] }), '2 科学与技术')).toBe(true);
    expect(rowTouchesGroup(m, row({ targetIds: ['N3'] }), '2 科学与技术')).toBe(false);
  });

  it('后端：没配置就关着；两项都配了用 Supabase；地址带 ?demo 进演示模式，?demo=off 退出', () => {
    expect(backendMode({}, '').mode).toBe('off');
    expect(backendMode({ VITE_SUPABASE_URL: 'https://x.supabase.co' }, '').mode).toBe('off');
    expect(backendMode({ VITE_SUPABASE_URL: ' https://x.supabase.co ', VITE_SUPABASE_ANON_KEY: 'k' }, '')).toEqual({ mode: 'supabase', url: 'https://x.supabase.co', key: 'k' });
    expect(backendMode({}, '?demo').mode).toBe('demo');
    expect(sessionStorage.getItem(DEMO_FLAG)).toBe('1');
    expect(backendMode({ VITE_SUPABASE_URL: 'u', VITE_SUPABASE_ANON_KEY: 'k' }, '').mode).toBe('demo'); // 这个标签页里一直是演示
    expect(backendMode({}, '?demo=off').mode).toBe('off');
    expect(sessionStorage.getItem(DEMO_FLAG)).toBeNull();
  });
});

function row(over: Partial<CommentRow>): CommentRow {
  const t = '2026-12-10T08:30:00Z';
  return {
    id: 'c1',
    authorId: '00000000-0000-4000-8000-00000000abcd',
    targetKind: 'node',
    targetIds: ['N3'],
    targetKey: 'node:N3',
    targetDirections: ['D2'],
    parentId: null,
    type: '质疑',
    body: '内容',
    nickname: '',
    authorDirections: [],
    dataVersion: 'abc1234',
    status: '待处理',
    hidden: false,
    deleted: false,
    createdAt: t,
    updatedAt: t,
    editedAt: null,
    ...over,
  };
}

describe('整理成串、管理筛选、导出', () => {
  it('顶层评论新的在前、回复旧的在前；删掉的顶层评论有回复时留个位置，没回复就不显示', () => {
    const rows = [
      row({ id: 'a', createdAt: '2026-12-01T00:00:00Z' }),
      row({ id: 'b', createdAt: '2026-12-03T00:00:00Z', deleted: true, body: '' }),
      row({ id: 'b2', parentId: 'b', type: null, createdAt: '2026-12-05T00:00:00Z' }),
      row({ id: 'b1', parentId: 'b', type: null, createdAt: '2026-12-04T00:00:00Z' }),
      row({ id: 'b3', parentId: 'b', type: null, createdAt: '2026-12-06T00:00:00Z', deleted: true, body: '' }),
      row({ id: 'c', createdAt: '2026-12-02T00:00:00Z', deleted: true, body: '' }),
    ];
    const t = threads(rows);
    expect(t.map((x) => x.top.id)).toEqual(['b', 'a']);
    expect(t[0]!.replies.map((r) => r.id)).toEqual(['b1', 'b2']);
  });

  it('管理列表的筛选：对象方向、组、终局、类型和状态（回复跟原评论）、时间、评论者方向、隐藏', () => {
    const rows = [
      row({ id: 'n3', targetIds: ['N3'], targetDirections: ['D2'], type: '质疑', createdAt: '2026-12-01T04:00:00Z', authorDirections: ['D3'] }),
      row({ id: 'n11', targetIds: ['N11'], targetKey: 'node:N11', targetDirections: ['D4'], type: '年份偏早', status: '已采纳', createdAt: '2026-12-05T04:00:00Z', authorDirections: ['K1'] }),
      row({ id: 'r', parentId: 'n11', type: null, targetIds: ['N11'], targetKey: 'node:N11', targetDirections: ['D4'], createdAt: '2026-12-06T04:00:00Z' }),
      row({ id: 'n7', targetIds: ['N7'], targetKey: 'node:N7', targetDirections: ['Z01'], hidden: true, createdAt: '2026-12-08T04:00:00Z' }),
      row({ id: 'end', targetKind: 'ending', targetIds: ['D9'], targetKey: 'ending:D9', targetDirections: [], createdAt: '2026-12-09T04:00:00Z' }),
    ];
    const ids = (f: Partial<typeof EMPTY_ADMIN_FILTER>) => filterAdminRows(m, rows, { ...EMPTY_ADMIN_FILTER, ...f }).map((r) => r.id);
    expect(ids({})).toEqual(['n3', 'n11', 'r', 'n7', 'end']);
    expect(ids({ dir: 'D4' })).toEqual(['n11', 'r']);
    expect(ids({ group: '2 科学与技术' })).toEqual(['n7']);
    expect(ids({ ending: 'D9' })).toEqual(['n11', 'r', 'end']);
    expect(ids({ type: '年份偏早' })).toEqual(['n11', 'r']);
    expect(ids({ status: '已采纳' })).toEqual(['n11', 'r']);
    expect(ids({ from: '2026-12-05', to: '2026-12-08' })).toEqual(['n11', 'r', 'n7']);
    expect(ids({ author: 'K1' })).toEqual(['n11']);
    expect(ids({ hidden: 'only' })).toEqual(['n7']);
    expect(ids({ hidden: 'none' })).toEqual(['n3', 'n11', 'r', 'end']);
  });

  it('导出：一行一条评论，表头和每一格都对；真的写成 xlsx 再读回来也一样', async () => {
    const rows = [
      row({ id: 'c1', nickname: '李工', authorDirections: ['D3', 'K1'], body: '第一行\n第二行', status: '已采纳' }),
      row({ id: 'c2', parentId: 'c1', type: null, body: '同意', authorId: '00000000-0000-4000-8000-0000000000ff' }),
      row({ id: 'c3', targetKind: 'group', targetIds: ['N1', 'N3'], targetKey: 'group:N1,N3', targetDirections: ['D1', 'D2'], type: '疑似重复', deleted: true, body: '', hidden: true }),
    ];
    const table = exportRows(m, rows);
    expect(table[0]).toEqual([...EXPORT_HEADER]);
    expect(table[1]).toEqual(['c1', '节点', 'N3', '台阶二', '控制', '质疑', '第一行\n第二行', '', '李工', '世界模型、强化学习', '已采纳', '', '', localTime('2026-12-10T08:30:00Z'), 'abc1234']);
    expect(table[2]!.slice(0, 9)).toEqual(['c2', '节点', 'N3', '台阶二', '控制', '回复', '同意', 'c1', '游客-00FF']);
    expect(table[3]!.slice(0, 7)).toEqual(['c3', '一组节点', 'N1、N3', '2 个节点：门槛甲、台阶二', '本体、控制', '疑似重复', '（已删除）']);
    expect(table[3]!.slice(11, 13)).toEqual(['是', '是']);
    expect(localTime('2026-12-10T08:30:00Z')).toMatch(/^2026-12-10 \d\d:30$/);

    const back = readXlsx(await buildXlsx(m, rows));
    expect(back.sheets[0]!.name).toBe('评论');
    expect(back.sheets[0]!.freeze).toEqual({ rows: 1, columns: 0 });
    const norm = (t: (string | null)[][]) => t.map((r) => r.map((c) => (c === '' ? null : c)));
    expect(norm(back.sheets[0]!.rows)).toEqual(norm(table));
  });
});
