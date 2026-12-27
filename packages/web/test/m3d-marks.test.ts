/**
 * 审核标记存在哪里（任务书第 4 节）：先存本机；数据库还没升级（第七份迁移没执行）就只存本机；升级以后第一次打开把本机的传上去；
 * 连不上先存本机，连上再传；一个人对一个指纹只有一条，改主意就是更新；不标也没写说明就删掉。
 */
import { describe, expect, it, vi } from 'vitest';
import { CommentsError, MSG, type ReviewMarkRow, type ReviewState } from '../src/comments/types.ts';
import { MarkStore, type MarkRemote } from '../src/review/marks.ts';

class MemStorage implements Storage {
  m = new Map<string, string>();
  get length() {
    return this.m.size;
  }
  getItem = (k: string) => this.m.get(k) ?? null;
  setItem = (k: string, v: string) => void this.m.set(k, v);
  removeItem = (k: string) => void this.m.delete(k);
  clear = () => this.m.clear();
  key = (i: number) => [...this.m.keys()][i] ?? null;
}

function remote(mode: { v: 'off' | 'down' | 'ok' }) {
  const saved = new Map<string, ReviewMarkRow>();
  const calls: string[] = [];
  const r: MarkRemote = {
    async get(fps) {
      calls.push(`get ${fps.length}`);
      if (mode.v === 'off') throw new CommentsError('off', MSG.reviewNotReady);
      if (mode.v === 'down') throw new Error('网络断了');
      const state: ReviewState = { me: 'u1', marks: [...saved.values()].filter((m) => fps.includes(m.fingerprint)).map((m) => ({ ...m, mine: true })), hints: [], stale: [] };
      return state;
    },
    async save(rows) {
      calls.push(`save ${rows.map((x) => `${x.fingerprint}=${x.verdict ?? '-'}`).join(',')}`);
      if (mode.v === 'off') throw new CommentsError('off', MSG.reviewNotReady);
      if (mode.v === 'down') throw new Error('网络断了');
      for (const x of rows) {
        if (!x.verdict && !x.note) saved.delete(x.fingerprint);
        else saved.set(x.fingerprint, x);
      }
      return [...rows];
    },
  };
  return { r, saved, calls };
}

const SRC = { kind: 'draft' as const, ref: '7' };
const meta = (record: string) => ({ record, scope: 'card' as const, source: SRC });
let t = 0;
const now = () => new Date(Date.UTC(2026, 11, 26, 0, 0, t++)).toISOString();

describe('审核标记存在哪里', () => {
  it('数据库还没升级：只存本机，写明；升级以后第一次打开把本机的传上去', async () => {
    const storage = new MemStorage();
    const mode = { v: 'off' as 'off' | 'down' | 'ok' };
    const { r, saved, calls } = remote(mode);
    const a = new MarkStore({ userId: 'u1', storage, remote: r, now, flushDelay: 0 });
    await a.pull(['fp1', 'fp2'], ['N1', 'N2']);
    expect(a.state).toBe('not-ready');
    a.set('fp1', meta('N1'), { verdict: 'ok' });
    a.set('fp2', meta('N2'), { verdict: 'problem', note: '年份不对' });
    await a.flush();
    expect(saved.size).toBe(0);
    expect(a.pending()).toBe(2);
    // 刷新（新的仓库对象，同一台电脑）：本机的还在
    mode.v = 'ok';
    const b = new MarkStore({ userId: 'u1', storage, remote: r, now, flushDelay: 0 });
    expect(b.verdict('fp2')).toBe('problem');
    await b.pull(['fp1', 'fp2'], ['N1', 'N2']);
    expect(b.state).toBe('synced');
    expect([...saved.keys()].sort()).toEqual(['fp1', 'fp2']);
    expect(saved.get('fp2')).toMatchObject({ verdict: 'problem', note: '年份不对', record: 'N2', scope: 'card', source_kind: 'draft', source_ref: '7' });
    expect(b.pending()).toBe(0);
    expect(calls.filter((c) => c.startsWith('save')).at(-1)).toBe('save fp1=ok,fp2=problem');
    // 别的账号在同一台电脑上：各是各的
    expect(new MarkStore({ userId: 'u2', storage, remote: null }).verdict('fp1')).toBeNull();
  });

  it('整摞 PR 一起审时标的（来源记成 #10）和单看时标的，存库时来源都写成 10：助手按来源读才不会漏', async () => {
    const { r, saved } = remote({ v: 'ok' });
    const a = new MarkStore({ userId: 'u1', storage: new MemStorage(), remote: r, now, flushDelay: 0 });
    a.set('fp1', { record: 'N1', scope: 'card', source: { kind: 'pr', ref: '#10' } }, { verdict: 'problem' });
    a.set('fp2', { record: 'N2', scope: 'card', source: { kind: 'pr', ref: '10' } }, { verdict: 'problem' });
    await a.flush();
    expect([...saved.values()].map((x) => x.source_ref)).toEqual(['10', '10']);
  });

  it('连不上：先存本机，连上再传；改主意是更新，不标也没说明就删掉', async () => {
    const storage = new MemStorage();
    const mode = { v: 'ok' as 'off' | 'down' | 'ok' };
    const { r, saved } = remote(mode);
    const s = new MarkStore({ userId: 'u1', storage, remote: r, now, flushDelay: 0 });
    await s.pull(['fp1'], ['N1']);
    mode.v = 'down';
    s.set('fp1', meta('N1'), { verdict: 'unsure' });
    await s.flush();
    expect(s.state).toBe('offline');
    expect(s.pending()).toBe(1);
    mode.v = 'ok';
    await s.flush();
    expect(s.state).toBe('synced');
    expect(saved.get('fp1')!.verdict).toBe('unsure');
    s.set('fp1', meta('N1'), { verdict: 'ok' });
    await s.flush();
    expect(saved.size).toBe(1);
    expect(saved.get('fp1')!.verdict).toBe('ok');
    s.set('fp1', meta('N1'), { verdict: null });
    await s.flush();
    expect(saved.size).toBe(0);
    expect(s.get('fp1')).toBeUndefined();
  });

  it('没有要传的时候也叫过一次上传（切走、切回标签页都会叫）：之后标的照样传上去', async () => {
    const { r, saved } = remote({ v: 'ok' });
    const s = new MarkStore({ userId: 'u1', storage: new MemStorage(), remote: r, now, flushDelay: 0 });
    await s.pull(['fp1'], ['N1']);
    await s.flush();
    s.set('fp1', meta('N1'), { verdict: 'ok' });
    await vi.waitFor(() => expect(saved.get('fp1')?.verdict).toBe('ok'));
    expect(s.pending()).toBe(0);
    // 传完以后又空跑一次，再改主意：还是传得上去
    await s.flush();
    s.set('fp1', meta('N1'), { verdict: 'problem' });
    await vi.waitFor(() => expect(saved.get('fp1')?.verdict).toBe('problem'));
  });

  it('上一批还在路上时又标了一张、又改了主意：接着传完，库里是最后的样子', async () => {
    const { r, saved, calls } = remote({ v: 'ok' });
    const gates: (() => void)[] = [];
    const slow: MarkRemote = {
      get: r.get,
      async save(rows) {
        await new Promise<void>((ok) => gates.push(ok));
        return r.save(rows);
      },
    };
    const s = new MarkStore({ userId: 'u1', storage: new MemStorage(), remote: slow, now, flushDelay: 0 });
    s.set('fp1', meta('N1'), { verdict: 'ok' });
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    s.set('fp1', meta('N1'), { verdict: 'problem', note: '年份不对' });
    s.set('fp2', meta('N2'), { verdict: 'unsure' });
    await new Promise((ok) => setTimeout(ok, 5)); // 这两张自己的定时上传都已经叫过、并进了还在路上的那一趟
    gates[0]!();
    await vi.waitFor(() => expect(gates).toHaveLength(2));
    expect(s.pending()).toBe(2);
    gates[1]!();
    await vi.waitFor(() => expect(s.pending()).toBe(0));
    expect(calls).toEqual(['save fp1=ok', 'save fp1=problem,fp2=unsure']);
    expect(saved.get('fp1')).toMatchObject({ verdict: 'problem', note: '年份不对' });
    expect(s.state).toBe('synced');
  });

  it('说明最多 500 字；本机存不了（隐私模式）时说要先导出', () => {
    const s = new MarkStore({ userId: 'u1', storage: new MemStorage(), remote: null, now });
    s.set('fp1', meta('N1'), { note: '字'.repeat(600) });
    expect(s.get('fp1')!.note).toHaveLength(500);
    const broken = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); }, removeItem: () => undefined } as unknown as Storage;
    expect(new MarkStore({ userId: 'u1', storage: broken, remote: null }).canSave).toBe(false);
  });
});
