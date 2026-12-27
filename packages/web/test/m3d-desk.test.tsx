// @vitest-environment happy-dom
/**
 * 审核台的行为（任务书第 3 节逐条）：提示写明是谁说的、只供参考；「同意，只把 E… 标成有问题」只标那条线；
 * 「没问题 = …」跟着变；整批标成没问题时跳过带提示的并说明跳过了几张；没登录管理员看不到标记栏。
 * 另测验收第 4 条：草稿里标过 → 发布（编号变了）→ 版本页上还在；改一个字 → 回到没审，注明以前标过。
 */
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildChangeList, parseCheckHints, type ChangeList, type ChangeSource, type Dataset, type Rec } from '@cyberpunk2048data/graph-core';
import { createMemoryApi } from '../src/comments/memory.ts';
import type { CommentsApi } from '../src/comments/types.ts';
import ReviewHost, { markStoreFor, resetMarkStores } from '../src/review/Host.tsx';
import { recordFp } from '../src/review/model.ts';
import { cleanDataset, edge, node, realSchema } from './fake-github.ts';
import { Providers, click, getByText, queryByText, render, waitFor } from './dom.tsx';

const schema = realSchema();
const ADMIN = { email: 'admin@example.com', password: 'demo-password' };
const clone = (ds: Dataset): Dataset => JSON.parse(JSON.stringify(ds)) as Dataset;

function before(): Dataset {
  const ds = cleanDataset();
  ds.nodes.push(node('N4', { name: '某国开始试点', year: 2030 }), node('N5', { name: '试点扩大到全国', year: 2033 }));
  ds.edges.push(edge('E3', 'N4', 'N5'));
  return ds;
}

/** 新节点 N6 带两条新线（E4 被抽查点名）；N2 年份挪了 4 年，改动记录里写着「把握低」「请负责人」；N5 只改了注意（没有提示）。 */
function after(): Dataset {
  const ds = clone(before());
  ds.nodes.push(node('N6', { name: '新的门槛', year: 2045 }));
  ds.edges.push(edge('E4', 'N1', 'N6', { reason: 'N1 让新的门槛更可能' }), edge('E5', 'N6', 'N3'));
  const n2 = ds.nodes.find((n) => n.id === 'N2')!;
  n2.year = 2039;
  n2.change_log = '时间顺序修正（2026-12-20）：挪到 2039 年；把握低，请负责人确认';
  ds.nodes.find((n) => n.id === 'N5')!.note = '只改了注意';
  return ds;
}

const DRAFT: ChangeSource = { kind: 'draft', ref: '7', title: '测试草稿', before: { label: '底图' }, after: { label: '草稿' } };
const HINTS = parseCheckHints(JSON.stringify([{ record: 'E4', grade: 'weak', reason: '理由偏弱' }]));
const listOf = (a: Dataset, source: ChangeSource = DRAFT): ChangeList => buildChangeList({ before: before(), after: a, schema, source, hints: HINTS });

let mounted: { unmount(): Promise<void> } | null = null;
let api: CommentsApi;
beforeEach(async () => {
  localStorage.clear();
  resetMarkStores();
  history.replaceState(null, '', '#/test');
  api = createMemoryApi({ admins: [ADMIN] });
  await api.signInAdmin(ADMIN.email, ADMIN.password);
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

async function mount(list: ChangeList, opts: { comments?: CommentsApi | null; compactMax?: number; focus?: ReadonlySet<string> } = {}) {
  mounted = await render(
    <Providers comments={opts.comments === undefined ? api : opts.comments}>
      <ReviewHost list={list} compactMax={opts.compactMax} focus={opts.focus} />
    </Providers>,
  );
  const c = (mounted as unknown as { container: HTMLElement }).container;
  await waitFor(c, '.rv-desk');
  return c;
}

const store = async () => markStoreFor((await api.getSession())!.userId, api);
const cardEl = (c: HTMLElement, text: string) => [...c.querySelectorAll<HTMLElement>('.rv-stack-item')].find((x) => x.querySelector('.rv-id')?.textContent === text)!;
const pressed = (el: HTMLElement) => [...el.querySelectorAll('.rv-mbtn[aria-pressed="true"]')].map((b) => b.textContent!.replace(/\d$/, ''));

describe('提示和标记是两回事', () => {
  it('每条提示写明是谁说的；界面上写着标的是改动本身、提示只供参考', async () => {
    const c = await mount(listOf(after()));
    expect(c.querySelector('.rv-means-note')!.textContent).toBe('标的是改动本身；黄色框里的提示有的是规则算的，有的是 AI 说的，只供参考。');
    const n2 = cardEl(c, 'N2');
    const labels = [...n2.querySelectorAll('.rv-hint b')].map((b) => b.textContent);
    expect(labels).toEqual(expect.arrayContaining(['提醒', '起草它的 AI 的意见，只供参考', '请你确认']));
    expect(n2.querySelector('.rv-hints')!.getAttribute('aria-label')).toBe('提示（只供参考，你标的是改动本身）');
    const n6 = cardEl(c, 'N6');
    expect([...n6.querySelectorAll('.rv-hint b')].map((b) => b.textContent)).toEqual(['抽查意见，只供参考']);
  });

  it('「同意，只把 E4 标成有问题」只标那条线，卡片自己的标记不动；「没问题 = …」跟着变', async () => {
    const list = listOf(after());
    const c = await mount(list);
    const n6 = cardEl(c, 'N6');
    expect(n6.querySelector('.rv-means')!.textContent).toBe('没问题 = 同意加这个节点和 2 条新线，包括抽查点名的 E4。');
    await click(getByText(n6, '同意，只把 E4 标成有问题', 'button'));
    expect(n6.querySelector('.rv-means')!.textContent).toBe('没问题 = 同意加这个节点和 1 条新线，E4 除外。');
    expect(pressed(n6)).toEqual([]);
    const card = list.cards.find((x) => x.key === 'N6')!;
    const s = await store();
    expect(s.verdict(recordFp(card, 'E4'))).toBe('problem');
    expect(s.verdict(card.fp)).toBeNull();
    // 再点一下取消
    await click(getByText(n6, 'E4 已标成有问题，点一下取消', 'button'));
    expect(s.verdict(recordFp(card, 'E4'))).toBeNull();
  });

  it('整批标成没问题：跳过带提示的卡，并说明跳过了几张；能撤回', async () => {
    history.replaceState(null, '', '#/test?b=all');
    const list = listOf(after());
    const c = await mount(list, { compactMax: 1 });
    await click(getByText(c, '都标成没问题（跳过带提示的）', 'button'));
    expect(c.textContent).toContain('1 张标成了没问题；带提示的 2 张跳过了，请单独看');
    const s = await store();
    const v = (k: string) => s.verdict(list.cards.find((x) => x.key === k)!.fp);
    expect([v('N5'), v('N2'), v('N6')]).toEqual(['ok', null, null]);
    await click(getByText(c, '撤回', 'button'));
    expect(v('N5')).toBeNull();
  });

  it('没登录管理员：看不到标记栏、别人的标记和导出', async () => {
    const c = await mount(listOf(after()), { comments: null });
    expect(c.querySelectorAll('.rv-stack-item')).toHaveLength(3);
    expect(c.querySelector('.rv-markbar')).toBeNull();
    expect(queryByText(c, '导出意见', 'button')).toBeNull();
    expect(queryByText(c, '同意，只把 E4 标成有问题', 'button')).toBeNull();
    // 提示照样看得到
    expect(c.textContent).toContain('抽查意见，只供参考');
  });

  it('挪年份的卡：写清楚挪了以后哪些线顺了、哪些线倒了', async () => {
    let c = await mount(listOf(after()));
    expect(cardEl(c, 'N2').textContent).toContain('它自己的线原来就没有倒着的，挪了以后也没有');
    await mounted!.unmount();
    const late = after();
    late.nodes.find((n) => n.id === 'N2')!.year = 2041; // 比去路 N3（2040）还晚
    c = await mount(listOf(late));
    const n2 = cardEl(c, 'N2');
    expect(n2.textContent).toContain('挪了以后有 1 条原来顺的线倒了');
    expect(n2.querySelectorAll('.rv-strip .rv-dot.bad')).toHaveLength(1);
    expect(n2.querySelector('.rv-strip-key')!.textContent).toContain('挪了以后倒着的线');
  });

  it('挪年份的卡：顺的、维持线、真的倒着三种分开画、分开说', async () => {
    const a = before();
    const n = (ds: Dataset, id: string) => ds.nodes.find((x) => x.id === id)!;
    a.nodes.push(node('N7', { name: '一直没改善', year: 2050, note: '现状本来就是这样；持续型' }));
    a.edges.push(edge('E7', 'N3', 'N7', { relation: '抑制' }), edge('E8', 'N3', 'N7', { relation: '前提' }), edge('E9', 'N1', 'N7'));
    const b = clone(a);
    Object.assign(n(b, 'N7'), { year: 2035, note: '持续型；现状本来就是这样' }); // N3 是 2040 年
    const c = await mount(buildChangeList({ before: a, after: b, schema, source: DRAFT }));
    const n7 = cardEl(c, 'N7');
    expect(n7.textContent).toContain('挪了以后有 1 条原来顺的线倒了。有 1 条是维持线，不算倒：终点是持续型');
    expect(n7.querySelectorAll('.rv-strip-row .rv-dot.keep')).toHaveLength(1);
    expect(n7.querySelectorAll('.rv-strip-row .rv-dot.bad')).toHaveLength(1);
    const titles = [...n7.querySelectorAll('.rv-strip-row[title]')].map((x) => x.getAttribute('title'));
    expect(titles).toContain('E7：维持线，不算倒：终点是持续型，从 2035 年起要一直保持；起点 2040 年才来，威胁的是它能不能保持。');
    expect(titles).toContain('E8：倒着的：起点 2040 年，比终点 2035 年晚 5 年。');
    expect(titles.find((t) => t!.startsWith('E9'))).toMatch(/^E9：顺的：起点 20\d\d 年在前，终点 2035 年在后。$/);
  });

  it('换了起点的线：换之前、换之后并排，旧的一头划掉；写清楚谁先谁后；不再单列「起点编号」', async () => {
    const a = before();
    a.nodes.push(node('N7', { name: '两国都立法', year: 2041 }), node('N8', { name: '一国先执行', year: 2029 }));
    a.edges.push(edge('E7', 'N7', 'N2', { relation: '抑制', reason: 'N7 之后才有用' }));
    const b = clone(a);
    Object.assign(b.edges.find((e) => e.id === 'E7')!, { from: 'N8', reason: 'N8 之后才有用' });
    const c = await mount(buildChangeList({ before: a, after: b, schema, source: DRAFT }));
    const e7 = cardEl(c, 'E7');
    expect([...e7.querySelectorAll('.rv-body h4')].map((h) => h.textContent)).toEqual(['起点从〈两国都立法〉换成〈一国先执行〉', '一句理由']);
    const [was, now] = [...e7.querySelectorAll<HTMLElement>('.rv-rewire-side')];
    expect(was!.querySelector('.rv-end.is-gone')!.textContent).toContain('2041N7');
    expect(was!.querySelector('.rv-end.is-gone')!.textContent).toContain('两国都立法');
    expect(was!.querySelector('.rv-order')!.textContent).toMatch(/^倒着的：起点 2041 年/);
    expect(now!.querySelector('.rv-end.is-new')!.textContent).toContain('一国先执行');
    expect(now!.querySelector('.rv-order')!.textContent).toMatch(/^顺的：起点 2029 年在前/);
    expect(e7.querySelector('.rv-means')!.textContent).toBe('没问题 = 同意把起点从 N7 换成 N8，一句理由也照这样改。');
    expect([...e7.querySelectorAll('.rv-del')].map((x) => x.textContent)).toEqual(['N7']);
    expect([...e7.querySelectorAll('.rv-ins')].map((x) => x.textContent)).toEqual(['N8']);
  });

  it('删线卡先说为什么删；年份倒着但删它另有理由的，不标红、写明不是因为年份', async () => {
    const a = before();
    a.nodes.push(node('N7', { name: '晚来的事', year: 2041 }), node('N8', { name: '早先的事', year: 2030 }));
    a.edges.push(edge('E7', 'N7', 'N8', { relation: '抑制', basis_type: '历史先例', basis: '某报告说 2019 年有过一次' }), edge('E8', 'N7', 'N8'));
    const b = clone(a);
    b.edges = b.edges.filter((e) => !['E7', 'E8'].includes(String(e.id)));
    const gone = (id: string, change_log: string) => ({ kind: '连线', id, content: 'N7 抑制 N8', action: '删除', change_log, source: '逐条复核' });
    b.tombstones.push(gone('E7', '逐条复核（2026-12-26）：和 E1 说的是同一件事；未经独立复核；原依据（历史先例）：某报告说 2019 年有过一次'), gone('E8', '逐条复核（2026-12-26）：年份颠倒，删去'));
    const c = await mount(buildChangeList({ before: a, after: b, schema, source: DRAFT }));
    const e7 = cardEl(c, 'E7');
    expect(e7.querySelector('.rv-body')!.firstElementChild!.textContent).toBe('为什么删（逐条复核）和 E1 说的是同一件事');
    expect(e7.textContent!.split('某报告说 2019 年有过一次')).toHaveLength(2); // 依据只写一遍
    const line = e7.querySelector('.rv-order')!;
    expect([line.className, line.textContent]).toEqual(['rv-order num', '年份原来也倒着（2041 → 2030），删它是因为上面的理由，不是因为年份。']);
    expect(e7.querySelector('.rv-arrow small')).toBeNull();
    expect(e7.querySelector('.rv-hints')!.textContent).not.toContain('先看能不能挪年份');
    // 就是为了年份删的：照旧标红、提醒
    const e8 = cardEl(c, 'E8');
    expect(e8.querySelector('.rv-body')!.firstElementChild!.textContent).toBe('为什么删（逐条复核）年份颠倒，删去');
    expect(e8.querySelector('.rv-order.is-late')!.textContent).toMatch(/^倒着的：起点 2041 年/);
    expect(e8.querySelector('.rv-arrow small.is-late')!.textContent).toBe('年份倒着');
    expect(e8.querySelector('.rv-hints')!.textContent).toContain('先看能不能挪年份');
  });

  it('按住 J 连翻：浏览器把换地址的请求丢了，卡片照样往前走；地址缓过来以后补上', async () => {
    const a = before();
    for (let i = 10; i < 40; i++) a.nodes.push(node(`N${i}`, { name: `旧节点${i}` }));
    const b = clone(a);
    for (const x of b.nodes) if (Number(String(x.id).slice(1)) >= 10) x.note = '改了注意';
    history.replaceState(null, '', '#/test?b=all&card=N10');
    const c = await mount(buildChangeList({ before: a, after: b, schema, source: DRAFT }), { compactMax: 1 });
    const cur = () => c.querySelector('.rv-pane-detail article')!.getAttribute('aria-label')!.split(' ')[0];
    expect(cur()).toBe('N10');
    const real = history.replaceState;
    let asked = 0;
    history.replaceState = () => void asked++; // 浏览器不理
    try {
      for (let i = 0; i < 25; i++) await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true })));
      expect(cur()).toBe('N35');
      expect(asked).toBeLessThan(5); // 合成了几次，不是翻一张写一次
    } finally {
      history.replaceState = real;
    }
    for (let i = 0; i < 60 && !location.hash.includes('card=N35'); i++) await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
    expect(location.hash).toBe('#/test?b=all&card=N35');
    expect(cur()).toBe('N35');
    // 后退、前进、点了别的链接：听地址的
    await act(async () => {
      location.hash = '#/test?b=all&card=N12';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(cur()).toBe('N12');
  });

  it('进逐条审就把这一屏挪进窗口（标记按钮在最下面，不挪看不到）；从评论的链接进来先看上面的图，不挪', async () => {
    const seen: string[] = [];
    const proto = Element.prototype;
    const real = proto.scrollIntoView;
    proto.scrollIntoView = function (this: Element, o?: boolean | ScrollIntoViewOptions) {
      if (this.classList.contains('is-reviewing')) seen.push(typeof o === 'object' ? (o.block ?? '') : '');
    };
    try {
      let c = await mount(listOf(after()), { compactMax: 1 });
      expect(seen).toEqual([]);
      await click(getByText(c, '逐条审', '.rv-tabs button'));
      expect(c.querySelector('.rv-desk.is-reviewing .rv-pane-detail > .rv-markbar')).toBeTruthy();
      expect(seen).toEqual(['end']);
      await click(getByText(c, '总览', '.rv-tabs button'));
      await click(getByText(c, '逐条审', '.rv-tabs button'));
      expect(seen).toEqual(['end', 'end']);
      await mounted!.unmount();
      seen.length = 0;
      history.replaceState(null, '', '#/test');
      c = await mount(listOf(after()), { compactMax: 1, focus: new Set(['N2']) });
      await waitFor(c, '.rv-desk.is-reviewing');
      expect(seen).toEqual([]);
      await click(getByText(c, '总览', '.rv-tabs button'));
      await click(getByText(c, '逐条审', '.rv-tabs button'));
      expect(seen).toEqual(['end']);
    } finally {
      proto.scrollIntoView = real;
    }
  });

  it('地址里的 card 接到那一张：多的时候直接打开它', async () => {
    history.replaceState(null, '', '#/test?b=all&card=N2');
    const c = await mount(listOf(after()), { compactMax: 1 });
    expect(c.querySelector('.rv-pane-detail article')!.getAttribute('aria-label')).toMatch(/^N2 /);
  });
});

describe('标记跟着改动走', () => {
  it('切走标签页又回来以后再标：照样存进数据库，页面上写着存好了', async () => {
    const list = listOf(after());
    const c = await mount(list);
    const badge = () => c.querySelector('.rv-sync')!.textContent;
    const until = async (ok: () => boolean) => {
      const end = Date.now() + 5000;
      while (!ok() && Date.now() < end) await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
    };
    await until(() => badge() === '标记已存到数据库');
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    await click(getByText(cardEl(c, 'N5'), '没问题', 'button'));
    expect(badge()).toBe('正在传 1 条');
    await until(() => badge() === '标记已存到数据库');
    expect(badge()).toBe('标记已存到数据库');
    const fp = list.cards.find((x) => x.key === 'N5')!.fp;
    expect((await api.reviewGet!([fp], [])).marks.map((m) => m.verdict)).toEqual(['ok']);
  });

  /** 发布：新节点拿到另外的编号（N6 → N9，线 E4、E5 → E8、E9），每条改过的记录的改动记录后面接一段。 */
  function published(a: Dataset): Dataset {
    const ds = clone(a);
    const ren: Record<string, string> = { N6: 'N9', E4: 'E8', E5: 'E9' };
    const sub = (v: unknown) => (typeof v === 'string' && ren[v] ? ren[v] : v);
    const fix = (r: Rec) => {
      for (const k of Object.keys(r)) r[k] = sub(r[k]);
    };
    ds.nodes.forEach(fix);
    ds.edges.forEach(fix);
    for (const r of [...ds.nodes, ...ds.edges]) if (['N9', 'E8', 'E9', 'N2', 'N5'].includes(String(r.id))) r.change_log = `${String(r.change_log ?? '')}；网站草稿 #7 发布（2026-12-26）`;
    return ds;
  }

  it('草稿里标过 → 发布（编号变了）→ 版本页上还在；改一个字 → 回到没审，注明以前标过', async () => {
    const draft = listOf(after());
    let c = await mount(draft);
    await click(cardEl(c, 'N6').querySelector('.rv-mbtn.is-problem'));
    await click(cardEl(c, 'N2').querySelector('.rv-mbtn.is-ok'));
    await mounted!.unmount();

    const pub = published(after());
    const version = listOf(pub, { kind: 'version', ref: 'c'.repeat(40), title: 'Update graph', before: { label: '上一版' }, after: { label: '这一版' } });
    expect(version.cards.map((x) => x.key).sort()).toEqual(['N2', 'N5', 'N9']);
    c = await mount(version);
    expect(pressed(cardEl(c, 'N9'))).toEqual(['有问题']);
    expect(pressed(cardEl(c, 'N2'))).toEqual(['没问题']);
    expect(pressed(cardEl(c, 'N5'))).toEqual([]);
    await mounted!.unmount();

    const edited = clone(pub);
    edited.nodes.find((n) => n.id === 'N2')!.change_log = String(edited.nodes.find((n) => n.id === 'N2')!.change_log).replace('2039', '2O39');
    edited.nodes.find((n) => n.id === 'N2')!.name = '机器人进入千家万户。';
    c = await mount(listOf(edited, { kind: 'version', ref: 'd'.repeat(40), title: '又改了', before: { label: '上一版' }, after: { label: '这一版' } }));
    const n2 = cardEl(c, 'N2');
    expect(pressed(n2)).toEqual([]);
    expect(n2.textContent).toContain('你以前标过「没问题」，后来又改了，要重看。');
    expect(pressed(cardEl(c, 'N9'))).toEqual(['有问题']);
  });
});
