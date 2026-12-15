/**
 * 文献建议和来源（第三份迁移加的）：规则和数据库一致、正文按固定格式生成、内存实现照数据库的规矩做。
 */
import { describe, expect, it } from 'vitest';
import { createMemoryApi } from '../src/comments/memory.ts';
import { asReference, checkReference, cleanReference, normalizeDoi, REFERENCE_LIMITS, referenceBody, referenceState, type Reference } from '../src/comments/reference.ts';
import { checkNewComment, LIMITS, type NewComment } from '../src/comments/types.ts';

const REF: Reference = { kind: '证据', title: 'Scaling Laws for Neural Language Models', authors: 'Kaplan 等', year: 2020, venue: 'arXiv', url: 'https://arxiv.org/abs/2001.08361', claim: '算力和数据增长带来能力的平稳提升' };

const top = (over: Partial<NewComment> = {}): NewComment => ({ target: { kind: 'node', ids: ['N3'] }, type: '补充文献', body: referenceBody(REF), nickname: '', authorDirections: [], targetDirections: [], dataVersion: 'abc', source: 'agent', reference: REF, ...over });

describe('文献建议的规则', () => {
  it('整理：去掉首尾空白和空的可选栏；DOI 去掉网址和 doi: 前缀', () => {
    expect(normalizeDoi(' https://doi.org/10.1038/nature14539 ')).toBe('10.1038/nature14539');
    expect(normalizeDoi('doi: 10.1038/nature14539')).toBe('10.1038/nature14539');
    expect(normalizeDoi('http://dx.doi.org/10.1/x')).toBe('10.1/x');
    expect(cleanReference({ kind: '证据', title: '  T ', claim: ' C ', authors: '  ', url: '', note: ' n ', doi: 'https://doi.org/10.1000/abc' })).toEqual({ kind: '证据', title: 'T', claim: 'C', note: 'n', doi: '10.1000/abc' });
  });

  it('和数据库一样的检查：必填、种类、长度、年份、网址只能 http(s)、DOI 的样子、网址出处 DOI 至少一样', () => {
    expect(checkReference(REF)).toBeNull();
    const bad: [Partial<Reference>, RegExp][] = [
      [{ title: ' ' }, /标题/],
      [{ claim: '' }, /哪句话/],
      [{ kind: '其他' as Reference['kind'] }, /种类/],
      [{ url: undefined, venue: undefined }, /至少/],
      [{ url: 'javascript:alert(1)' }, /http/],
      [{ url: 'ftp://example.org' }, /http/],
      [{ url: 'https://a b.org' }, /空格/],
      [{ year: 1200 }, /年份/],
      [{ year: 2020.5 }, /年份/],
      [{ doi: 'abc' }, /DOI/],
      [{ title: 'x'.repeat(REFERENCE_LIMITS.title + 1) }, /标题最多/],
      [{ note: 'x'.repeat(REFERENCE_LIMITS.note + 1) }, /补充说明最多/],
    ];
    for (const [over, msg] of bad) expect(checkReference({ ...REF, ...over }), JSON.stringify(over).slice(0, 60)).toMatch(msg);
    expect(checkReference({ kind: '设想出处', title: '神经漫游者', claim: '赛博空间', venue: 'Ace Books' })).toBeNull();
  });

  it('正文按固定格式：第一行写明是文献建议和种类，一栏一行，没有的栏不写；各栏都到上限时也不超过评论的字数上限', () => {
    expect(referenceBody(REF)).toBe(
      ['文献建议（证据）', '标题：Scaling Laws for Neural Language Models', '作者：Kaplan 等', '年份：2020', '出处：arXiv', '网址：https://arxiv.org/abs/2001.08361', '支持的说法：算力和数据增长带来能力的平稳提升'].join('\n'),
    );
    const L = REFERENCE_LIMITS;
    const max: Reference = { kind: '设想出处', title: 't'.repeat(L.title), claim: 'c'.repeat(L.claim), authors: 'a'.repeat(L.authors), venue: 'v'.repeat(L.venue), year: 2100, url: `https://e.org/${'u'.repeat(L.url - 14)}`, doi: `10.1000/${'d'.repeat(L.doi - 8)}`, note: 'n'.repeat(L.note) };
    expect(checkReference(max)).toBeNull();
    expect(referenceBody(max).length).toBeLessThanOrEqual(LIMITS.body);
  });

  it('从数据库读出来的结构化栏：样子对的照收，样子不对的当没有', () => {
    expect(asReference(REF)).toEqual(REF);
    expect(asReference({ ...REF, extra: 1, year: '2020' })).toEqual({ ...REF, year: undefined } as unknown as Reference);
    expect(asReference(null)).toBeNull();
    expect(asReference(['x'])).toBeNull();
    expect(asReference({ kind: '其他', title: 't', claim: 'c' })).toBeNull();
  });

  it('网页上的标记：管理员采纳以后才是「已核实采纳」', () => {
    expect(referenceState('待处理')).toBe('待核实');
    expect(referenceState('已解决')).toBe('待核实');
    expect(referenceState('已采纳')).toBe('已核实采纳');
  });

  it('发出前的检查：文献建议只能跟着「补充文献」的顶层评论；来源只认 web、agent', () => {
    expect(checkNewComment(top())).toBeNull();
    expect(checkNewComment(top({ type: '质疑' }))).toMatch(/补充文献/);
    expect(checkNewComment(top({ reference: { ...REF, url: 'ftp://x' } }))).toMatch(/http/);
    expect(checkNewComment({ ...top(), target: undefined, type: undefined, parentId: 'c1' })).toBeNull(); // 回复带的不送不存，和数据库一样
    expect(checkNewComment(top({ source: 'robot' as NewComment['source'] }))).toMatch(/来源/);
    expect(checkNewComment(top({ reference: undefined, type: '补充文献', body: '人手写的自由文字' }))).toBeNull();
  });
});

describe('内存实现：来源和文献建议照数据库的规矩', () => {
  it('写进去带来源和文献建议；回复不带文献建议；删评论时文献建议和正文一起清空；表态记下来源', async () => {
    let t = Date.parse('2026-12-15T08:00:00Z');
    const api = createMemoryApi({ now: () => t, admins: [{ email: 'a@x', password: 'p' }] });
    await api.ensureGuest();
    const c = await api.create(top());
    expect(c).toMatchObject({ source: 'agent', type: '补充文献', reference: REF });
    const r = await api.create({ parentId: c.id, body: '谢谢', nickname: '', authorDirections: [], targetDirections: [], dataVersion: 'abc', source: 'agent', reference: REF });
    expect(r.reference).toBeNull();
    expect(r.source).toBe('agent');
    await expect(api.create(top({ type: '质疑' }))).rejects.toMatchObject({ code: 'invalid' });
    const edited = await api.edit(c.id, '改了正文');
    expect(edited.reference).toEqual(REF); // 改正文不动文献建议
    await api.react({ kind: 'node', ids: ['N3'] }, '存疑', { source: 'agent' });
    t += 60_000;
    expect(await api.myActivity('2026-12-15T00:00:00Z')).toEqual({ comments: 2, reactions: 1 });
    expect(await api.myActivity('2026-12-15T09:00:00Z')).toEqual({ comments: 0, reactions: 0 });
    const gone = await api.remove(c.id);
    expect(gone).toMatchObject({ deleted: true, body: '', reference: null });
    await api.signInAdmin('a@x', 'p');
    expect((await api.reactionDetails()).map((d) => d.source)).toEqual(['agent']);
  });
});
