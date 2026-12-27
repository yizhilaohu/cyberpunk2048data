/**
 * 审核标记：按指纹认，不按来源认（草稿里标过，发布以后在版本页上还在；内容改过指纹就变，回到没审）。
 *
 * - 先存本机（localStorage，按管理员账号分开），再传到数据库（第七份迁移的 review_marks）。
 * - 数据库还没升级：只存本机，页面上写明「只存在这台电脑上」；升级以后第一次打开，把本机的传上去。
 * - 连不上：先存本机，隔一会儿自己再试（下次改标记、回到这个标签页、网络恢复时也马上再试）。
 * - 别的审核员的标记、数据库里的抽查意见、「你以前标过，后来又改了」的旧标记，都从数据库读（只读）。
 * 看过哪张卡（列表里变淡）只记在本机。
 */
import type { SourceKind } from '@cyberpunk2048data/graph-core';
import { CommentsError, type ReviewHintRow, type ReviewMarkRow, type ReviewState } from '../comments/types.ts';
import type { Verdict } from './model.ts';

export interface MarkData {
  verdict: Verdict | null;
  note: string;
}

export interface LocalMark extends MarkData {
  fp: string;
  /** 卡片的 key，或单条标记的记录编号。 */
  record: string;
  scope: 'card' | 'record';
  source: { kind: SourceKind; ref: string };
  /** 最后改的时间（ISO）。 */
  at: string;
  /** 还没传到数据库。 */
  dirty: boolean;
}

export interface OtherMark extends MarkData {
  label: string;
  at: string;
}

/** local 只存本机（没登录数据库或没有远端）；not-ready 数据库还没升级；offline 连不上，等会儿再传；synced 都传上去了。 */
export type SyncState = 'local' | 'not-ready' | 'offline' | 'syncing' | 'synced';

export interface MarkRemote {
  get(fps: readonly string[], records: readonly string[]): Promise<ReviewState>;
  save(marks: readonly ReviewMarkRow[]): Promise<ReviewMarkRow[]>;
}

export interface MarkStoreOptions {
  userId: string;
  storage: Storage | null;
  remote: MarkRemote | null;
  now?: () => string;
  /** 改了标记以后隔多久传（毫秒）。 */
  flushDelay?: number;
  /** 测试用：连不上以后隔多久再试（毫秒）。 */
  retryDelay?: number;
  /** 离上次读多久以后，回到这个页面时要再读一遍（毫秒）。 */
  staleAfter?: number;
  /** 演示模式：不连数据库，页面上写明。 */
  demo?: boolean;
}

const KEY = 'qidian.review.marks.v1:';
const SEEN = 'qidian.review.seen.v1:';
const SEEN_MAX = 30_000;
/** 连不上以后隔多久再试（毫秒）；试过几次还不行，就按最后一个数一直试下去。 */
const RETRY = [3_000, 8_000, 20_000, 60_000];

export class MarkStore {
  private mine = new Map<string, LocalMark>();
  private others = new Map<string, OtherMark[]>();
  private dbHints = new Map<string, ReviewHintRow[]>();
  private staleRows = new Map<string, LocalMark[]>();
  private seen: Set<string>;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private flushing: Promise<void> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  /** 最后要读的一批（指纹、记录）；没读成就记在 unread，再试的时候先把它读回来。 */
  private asked: [readonly string[], readonly string[]] | null = null;
  private unread: [readonly string[], readonly string[]] | null = null;
  private readAt = 0;
  private readonly now: () => string;
  readonly canSave: boolean;
  readonly demo: boolean;
  state: SyncState;
  /** 每变一次加一（React 用它重画）。 */
  version = 0;

  constructor(private readonly o: MarkStoreOptions) {
    this.now = o.now ?? (() => new Date().toISOString());
    this.demo = !!o.demo;
    this.state = o.remote ? 'syncing' : 'local';
    let ok = !!o.storage;
    try {
      const raw = o.storage?.getItem(KEY + o.userId);
      const list = raw ? (JSON.parse(raw) as { marks?: LocalMark[] }).marks ?? [] : [];
      for (const m of list) if (m && typeof m.fp === 'string') this.mine.set(m.fp, m);
      o.storage?.setItem(KEY + o.userId, JSON.stringify({ marks: [...this.mine.values()] }));
    } catch {
      ok = false;
    }
    this.canSave = ok;
    let seen: string[] = [];
    try {
      seen = JSON.parse(o.storage?.getItem(SEEN + o.userId) ?? '[]') as string[];
    } catch {
      seen = [];
    }
    this.seen = new Set(Array.isArray(seen) ? seen : []);
  }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private changed(): void {
    this.version++;
    for (const l of this.listeners) l();
  }

  private persist(): void {
    try {
      this.o.storage?.setItem(KEY + this.o.userId, JSON.stringify({ marks: [...this.mine.values()] }));
    } catch {
      // 存不下就算了：页面上会提示先导出
    }
  }

  get(fp: string | undefined): LocalMark | undefined {
    return fp ? this.mine.get(fp) : undefined;
  }

  verdict(fp: string | undefined): Verdict | null {
    return this.get(fp)?.verdict ?? null;
  }

  othersOf(fp: string | undefined): OtherMark[] {
    return fp ? (this.others.get(fp) ?? []) : [];
  }

  hintsOf(fp: string | undefined): ReviewHintRow[] {
    return fp ? (this.dbHints.get(fp) ?? []) : [];
  }

  /** 我在这条记录（卡片 key 或记录编号）上标过、指纹却不是现在这个的旧标记：「你以前标过，后来又改了」。 */
  staleOf(record: string, currentFp: string | undefined): LocalMark | undefined {
    if (currentFp && this.mine.get(currentFp)) return undefined;
    const local = [...this.mine.values()].filter((m) => m.record === record && m.fp !== currentFp && (m.verdict || m.note));
    const remote = this.staleRows.get(record) ?? [];
    return [...local, ...remote].filter((m) => m.fp !== currentFp).sort((a, b) => (a.at < b.at ? 1 : -1))[0];
  }

  isSeen(fp: string): boolean {
    return this.seen.has(fp);
  }

  markSeen(fp: string): void {
    if (this.seen.has(fp)) return;
    this.seen.add(fp);
    if (this.seen.size > SEEN_MAX) this.seen = new Set([...this.seen].slice(-SEEN_MAX));
    try {
      this.o.storage?.setItem(SEEN + this.o.userId, JSON.stringify([...this.seen]));
    } catch {
      // 不要紧
    }
  }

  /** 改一条标记（verdict、note 给了哪个改哪个）。不标也没写说明就是删掉。 */
  set(fp: string, meta: { record: string; scope: 'card' | 'record'; source: { kind: SourceKind; ref: string } }, patch: Partial<MarkData>): void {
    this.setMany([{ fp, ...meta, patch }]);
  }

  setMany(items: readonly { fp: string; record: string; scope: 'card' | 'record'; source: { kind: SourceKind; ref: string }; patch: Partial<MarkData> }[]): void {
    const at = this.now();
    for (const x of items) {
      const prev = this.mine.get(x.fp);
      const next: LocalMark = {
        fp: x.fp,
        record: x.record,
        scope: x.scope,
        source: x.source,
        verdict: x.patch.verdict !== undefined ? x.patch.verdict : (prev?.verdict ?? null),
        note: (x.patch.note !== undefined ? x.patch.note : (prev?.note ?? '')).slice(0, 500),
        at,
        dirty: true,
      };
      // 不标也没说明的也留一条（dirty），传上去时就是删掉；传完再从本机去掉。
      this.mine.set(x.fp, next);
    }
    this.persist();
    this.changed();
    this.schedule();
  }

  private schedule(): void {
    if (!this.o.remote || this.state === 'not-ready') return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), this.o.flushDelay ?? 800);
  }

  /** 读一批指纹上的标记（我的、别人的）、抽查意见和旧标记；第一次连上时顺带把本机还没传的都传上去。 */
  async pull(fps: readonly string[], records: readonly string[]): Promise<void> {
    if (!this.o.remote || this.state === 'not-ready') return;
    const ask: [readonly string[], readonly string[]] = [fps, records];
    this.asked = ask;
    // 开始读的时候已经传上去的：读完库里却没有，就是在别的设备上取消了。读的路上才标、才传的不算。
    const settled = fps.map((fp) => this.mine.get(fp)).filter((m): m is LocalMark => !!m && !m.dirty);
    try {
      const r = await this.o.remote.get(fps, records);
      if (this.asked === ask) this.unread = null;
      this.readAt = Date.now();
      this.others.clear();
      this.dbHints.clear();
      this.staleRows.clear();
      for (const m of r.marks) {
        if (m.mine) {
          const local = this.mine.get(m.fingerprint);
          if (!local || Date.parse(local.at) <= Date.parse(m.updated_at)) this.mine.set(m.fingerprint, fromRow(m));
        } else {
          const l = this.others.get(m.fingerprint) ?? [];
          l.push({ label: m.reviewer_label ?? '另一位审核员', verdict: m.verdict, note: m.note, at: m.updated_at });
          this.others.set(m.fingerprint, l);
        }
      }
      const found = new Set(r.marks.filter((m) => m.mine).map((m) => m.fingerprint));
      for (const m of settled) if (!found.has(m.fp) && this.mine.get(m.fp) === m) this.mine.delete(m.fp);
      for (const h of r.hints) {
        const l = this.dbHints.get(h.fingerprint) ?? [];
        l.push(h);
        this.dbHints.set(h.fingerprint, l);
      }
      for (const m of r.stale) {
        const l = this.staleRows.get(m.record) ?? [];
        l.push(fromRow(m));
        this.staleRows.set(m.record, l);
      }
      this.done();
      this.persist();
      this.changed();
      if ([...this.mine.values()].some((m) => m.dirty)) await this.flush();
    } catch (e) {
      if (this.asked === ask) this.unread = ask;
      this.fail(e);
    }
  }

  /**
   * 回到这个页面、网络恢复、约好的再试：上次没读成的先读，读成了接着传。
   * 离上次读有一阵了也再读一遍：可能在另一台设备上标过。
   */
  resume(): Promise<void> {
    const u = this.unread ?? (Date.now() - this.readAt >= (this.o.staleAfter ?? 60_000) ? this.asked : null);
    return u ? this.pull(u[0], u[1]) : this.flush();
  }

  /** 把本机还没传的标记传上去。正在传的时候再叫一次，等的是同一趟；那一趟会把路上新标的也接着传完。 */
  flush(): Promise<void> {
    if (!this.o.remote || this.state === 'not-ready') return Promise.resolve();
    this.flushing ??= this.upload();
    return this.flushing;
  }

  private async upload(): Promise<void> {
    // 先让 flush() 把 flushing 记上再往下走。没有待传的时候下面当场就跑完，flushing 会清在记上之前，
    // 从此一直占着，后面标的都传不上去（切走再切回标签页就会这样空跑一次）。
    await null;
    const dirty = () => [...this.mine.values()].filter((m) => m.dirty).slice(0, 2000);
    try {
      for (let part = dirty(); part.length; part = dirty()) {
        // 时间以库里记的为准：两台设备的钟可能不一样快，比谁更新时要按同一个钟。
        const kept = new Map((await this.o.remote!.save(part.map(toRow))).map((x) => [x.fingerprint, x.updated_at]));
        for (const m of part) {
          // 路上又改过的已经换成了新的一条，还算没传，下一轮接着传。
          if (this.mine.get(m.fp) !== m) continue;
          if (!m.verdict && !m.note) this.mine.delete(m.fp);
          else this.mine.set(m.fp, { ...m, at: kept.get(m.fp) ?? m.at, dirty: false });
        }
        this.done();
        this.persist();
        this.changed();
      }
      // 传得上去说明网通了：之前没读成的顺便读回来（别处标过的、别的审核员标的）。
      const u = this.unread;
      this.unread = null;
      if (u) void this.pull(u[0], u[1]);
    } catch (e) {
      this.fail(e);
    } finally {
      this.flushing = null;
    }
  }

  /** 连上了：之前约好的再试不用了。 */
  private done(): void {
    this.state = 'synced';
    this.failures = 0;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
  }

  private fail(e: unknown): void {
    this.state = e instanceof CommentsError && e.code === 'off' ? 'not-ready' : 'offline';
    this.changed();
    if (this.state !== 'offline' || this.retry) return;
    const wait = RETRY[Math.min(this.failures++, RETRY.length - 1)]!;
    this.retry = setTimeout(() => {
      this.retry = null;
      void this.resume();
    }, this.o.retryDelay ?? wait);
  }

  /** 本机还没传上去的有几条。 */
  pending(): number {
    return [...this.mine.values()].filter((m) => m.dirty && (m.verdict || m.note)).length;
  }
}

/** 来源编号存库时的写法：PR 一律只写数字（整摞一起审时卡片上记的是「#10」），助手按来源读意见才不会漏。 */
const refOf = (s: LocalMark['source']) => (s.kind === 'pr' ? s.ref.replace(/^#/, '') : s.ref).slice(0, 200);

function toRow(m: LocalMark): ReviewMarkRow {
  return { fingerprint: m.fp, record: m.record.slice(0, 120), scope: m.scope, verdict: m.verdict, note: m.note, source_kind: m.source.kind, source_ref: refOf(m.source), updated_at: m.at };
}

function fromRow(r: ReviewMarkRow): LocalMark {
  return { fp: r.fingerprint, record: r.record, scope: r.scope, source: { kind: r.source_kind, ref: r.source_ref }, verdict: r.verdict, note: r.note, at: r.updated_at, dirty: false };
}
