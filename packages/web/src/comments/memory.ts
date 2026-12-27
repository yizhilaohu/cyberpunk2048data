/**
 * 评论接口的内存实现：测试和本地演示用。规则照数据库（supabase/migrations/）写一遍：
 * 要有身份才能写、只能改自己的、状态和隐藏只有管理员能改、隐藏的只有作者和管理员看得到、一层回复、
 * 长度上限、次数限制（平时关着）、全站暂停、来源和文献建议写进去以后改不了（删评论时文献建议一起清空）。
 * 演示模式下数据存在 sessionStorage 里，只在这个标签页有效。
 */
import { cleanReference } from './reference.ts';
import {
  checkNewComment,
  CommentsError,
  LIMITS,
  MSG,
  nicknameReserved,
  RATE,
  targetKey,
  type CommentRow,
  type CommentsApi,
  type CommentSource,
  type CommentStatus,
  ACKABLE,
  type ListQuery,
  type MyComment,
  type NewComment,
  type RateKind,
  type ReactionDetail,
  type ReactionValue,
  type ReviewMarkRow,
  type SegmentSnapshot,
  type Session,
  type Settings,
  type Stats,
  type Target,
} from './types.ts';

export interface MemoryOptions {
  /** 现在几点（毫秒），测试里可以换成假的钟。 */
  now?: () => number;
  /** 管理员账号：邮箱、密码。 */
  admins?: { email: string; password: string }[];
  /** 数据存到哪里（演示模式用 sessionStorage）；不给就只在内存里。 */
  storage?: Storage;
  storageKey?: string;
  demo?: boolean;
}

interface State {
  comments: CommentRow[];
  reactions: Record<string, Record<string, ReactionValue>>;
  /** 表态记下的快照：成员（只有段有）、数据版本、指纹、第一次和最后一次的时间。 */
  reactionSnap?: Record<string, Record<string, { members: string[]; dataVersion: string; fp?: string; createdAt?: string; updatedAt?: string; source?: CommentSource }>>;
  log: { user: string; kind: RateKind; at: number }[];
  settings: Settings;
  session: Session | null;
  adminIds: Record<string, string>;
  seq: number;
  /** 每个身份上次标记看过动静的时刻。 */
  seen?: Record<string, string>;
  /** 审核台的标记（第七份迁移；演示时存在这里）。 */
  reviewMarks?: (ReviewMarkRow & { reviewer: string })[];
}

export interface MemoryCommentsApi extends CommentsApi {
  /** 直接放进几条评论（演示的示例数据、测试的准备），不经过权限和限频。 */
  seed(rows: Partial<CommentRow>[]): void;
  /** 数据快照（测试用）。 */
  snapshot(): { comments: CommentRow[]; settings: Settings };
  /** 某人对某个对象的表态记下的快照（测试用）。 */
  reactionSnapshot(userId: string, key: string): SegmentSnapshot | null;
}

function uuid(seq: number): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  const hex = (seq * 2654435761 + Date.now()).toString(16).padStart(12, '0').slice(-12);
  return `00000000-0000-4000-8000-${hex}`;
}

export function createMemoryApi(opts: MemoryOptions = {}): MemoryCommentsApi {
  const now = opts.now ?? (() => Date.now());
  const accounts = opts.admins ?? [];
  const listeners = new Set<(s: Session | null) => void>();
  let state: State = {
    comments: [],
    reactions: {},
    log: [],
    settings: { paused: false, inviteOnly: false, rateLimited: false },
    session: null,
    adminIds: {},
    seq: 0,
  };
  if (opts.storage && opts.storageKey) {
    try {
      const raw = opts.storage.getItem(opts.storageKey);
      if (raw) state = { ...state, ...(JSON.parse(raw) as State) };
    } catch {
      /* 读不出来就从空的开始 */
    }
  }
  const save = () => {
    if (!opts.storage || !opts.storageKey) return;
    try {
      opts.storage.setItem(opts.storageKey, JSON.stringify(state));
    } catch {
      /* 存不了就算了 */
    }
  };
  const iso = () => new Date(now()).toISOString();
  const nextId = () => uuid(++state.seq);
  const setSession = (s: Session | null) => {
    state.session = s;
    save();
    for (const l of listeners) l(s);
  };
  const me = () => state.session;
  const isAdmin = () => !!state.session?.isAdmin;
  const canWrite = () => !!me() && (isAdmin() || (!state.settings.paused && !state.settings.inviteOnly));
  const requireWriter = (what: string) => {
    if (!me()) throw new CommentsError('auth', `要先有身份才能${what}。`);
    if (!canWrite()) throw new CommentsError('paused', '评论现在暂停了，过一阵再来。');
  };
  const checkRate = (kind: RateKind) => {
    if (isAdmin() || !state.settings.rateLimited) return;
    const uid = me()!.userId;
    const t = now();
    const mine = state.log.filter((e) => e.user === uid && e.kind === kind && e.at > t - 86_400_000);
    const r = RATE[kind];
    if (mine.filter((e) => e.at > t - 600_000).length >= r.per10) throw new CommentsError('rate', `${r.what}太频繁了：每 10 分钟最多 ${r.per10} 次，请过一会儿再试。`);
    if (mine.length >= r.perDay) throw new CommentsError('rate', `今天的${r.what}次数到上限了（每天 ${r.perDay} 次），明天再来。`);
    state.log.push({ user: uid, kind, at: t });
  };
  const visible = (c: CommentRow) => !c.hidden || c.authorId === me()?.userId || isAdmin();
  const find = (id: string) => {
    const c = state.comments.find((x) => x.id === id);
    if (!c || !visible(c)) throw new CommentsError('forbidden', '找不到这条评论。');
    return c;
  };
  const copy = (c: CommentRow): CommentRow => ({
    ...c,
    targetIds: [...c.targetIds],
    targetDirections: [...c.targetDirections],
    authorDirections: [...c.authorDirections],
    members: [...(c.members ?? [])],
    tags: [...(c.tags ?? [])],
    flaggedIds: [...(c.flaggedIds ?? [])],
    byAdmin: !!c.byAdmin,
    targetFp: c.targetFp ?? '',
    source: c.source ?? '',
    reference: c.reference ? { ...c.reference } : null,
    statusAt: c.statusAt ?? null,
    resolvedCommit: c.resolvedCommit ?? '',
    resolvedFocus: [...(c.resolvedFocus ?? [])],
    authorAck: c.authorAck ?? '',
    authorAckAt: c.authorAckAt ?? null,
  });

  const api: MemoryCommentsApi = {
    kind: 'memory',
    demo: !!opts.demo,
    async getSession() {
      return me();
    },
    onSessionChange(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    async ensureGuest() {
      if (state.session) return state.session;
      const s: Session = { userId: nextId(), isAdmin: false, isAnonymous: true };
      setSession(s);
      return s;
    },
    async signInAdmin(email, password) {
      const a = accounts.find((x) => x.email === email.trim() && x.password === password);
      if (!a) throw new CommentsError('auth', '邮箱或密码不对。');
      const id = (state.adminIds[a.email] ??= nextId());
      const s: Session = { userId: id, isAdmin: true, isAnonymous: false, email: a.email };
      setSession(s);
      return s;
    },
    async signOut() {
      setSession(null);
    },
    async accessToken() {
      return null;
    },
    async getSettings() {
      return { ...state.settings };
    },
    async setPaused(paused) {
      if (!isAdmin()) throw new CommentsError('forbidden', '只有管理员能改全站开关。');
      state.settings = { ...state.settings, paused };
      save();
    },
    async setRateLimited(on) {
      if (!isAdmin()) throw new CommentsError('forbidden', '只有管理员能改全站开关。');
      state.settings = { ...state.settings, rateLimited: on };
      save();
    },
    async stats() {
      const m = new Map<string, Stats>();
      const get = (k: string) => {
        let s = m.get(k);
        if (!s) m.set(k, (s = { comments: 0, agree: 0, doubt: 0 }));
        return s;
      };
      for (const c of state.comments) if (!c.hidden && !c.deleted) get(c.targetKey).comments++;
      for (const per of Object.values(state.reactions)) for (const [k, v] of Object.entries(per)) get(k)[v === '合理' ? 'agree' : 'doubt']++;
      // 一段被选的原因：每个原因几个人选了（同一个人多次只算一次）。
      const seen = new Map<string, Set<string>>();
      for (const c of state.comments) {
        if (c.targetKind !== 'segment' || c.parentId || c.hidden || c.deleted) continue;
        for (const t of c.tags) {
          const k = `${c.targetKey}\u0000${t}`;
          let who = seen.get(k);
          if (!who) seen.set(k, (who = new Set()));
          if (who.has(c.authorId)) continue;
          who.add(c.authorId);
          const st = get(c.targetKey);
          st.reasons = { ...(st.reasons ?? {}), [t]: (st.reasons?.[t] ?? 0) + 1 };
        }
      }
      return m;
    },
    async list(q: ListQuery) {
      let rows = state.comments.filter(visible);
      if (q.targetKey) rows = rows.filter((c) => c.targetKey === q.targetKey);
      if (q.targetKeys) rows = rows.filter((c) => q.targetKeys!.includes(c.targetKey));
      if (q.inGroupWith) rows = rows.filter((c) => c.targetKind === 'group' && c.targetIds.includes(q.inGroupWith!));
      rows = [...rows].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      if (q.limit) rows = rows.slice(0, q.limit);
      return rows.map(copy);
    },
    async create(c: NewComment) {
      requireWriter('评论');
      const problem = checkNewComment(c);
      if (problem) throw new CommentsError('invalid', problem);
      if (!isAdmin() && nicknameReserved(c.nickname)) throw new CommentsError('invalid', MSG.nickReserved);
      let target: Target;
      let dirs = c.targetDirections.slice(0, LIMITS.targetDirections);
      let fp = (c.targetFp ?? '').slice(0, 16);
      if (c.parentId) {
        const p = state.comments.find((x) => x.id === c.parentId);
        if (!p || !visible(p) || p.parentId) throw new CommentsError('invalid', '只能回复一条评论，回复不能再被回复。');
        target = { kind: p.targetKind, ids: p.targetIds };
        dirs = p.targetDirections;
        fp = p.targetFp;
      } else target = c.target!;
      const segTop = !c.parentId && target.kind === 'segment';
      checkRate('comment');
      const ids = target.kind === 'group' ? [...new Set(target.ids)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)) : [...target.ids];
      const t = iso();
      const row: CommentRow = {
        id: nextId(),
        authorId: me()!.userId,
        targetKind: target.kind,
        targetIds: ids,
        targetKey: targetKey({ kind: target.kind, ids }),
        targetDirections: [...dirs],
        parentId: c.parentId ?? null,
        type: c.parentId ? null : c.type!,
        body: c.body.trim(),
        nickname: c.nickname.trim(),
        authorDirections: [...c.authorDirections],
        dataVersion: c.dataVersion.slice(0, 64),
        status: '待处理',
        hidden: false,
        deleted: false,
        createdAt: t,
        updatedAt: t,
        editedAt: null,
        members: segTop ? [...(c.members ?? [])] : [],
        tags: segTop ? [...new Set(c.tags ?? [])].sort() : [],
        flaggedIds: segTop ? [...new Set(c.flaggedIds ?? [])].sort() : [],
        byAdmin: isAdmin(),
        targetFp: fp,
        source: c.source ?? '',
        reference: c.reference && !c.parentId ? cleanReference(c.reference) : null,
      };
      state.comments.push(row);
      save();
      return copy(row);
    },
    async edit(id, body) {
      if (!me()) throw new CommentsError('auth', '要先有身份才能改评论。');
      const c = find(id);
      if (c.authorId !== me()!.userId) throw new CommentsError('forbidden', '只能改自己的评论。');
      if (c.deleted) throw new CommentsError('forbidden', '已删除的评论不能再改。');
      const b = body.trim();
      if (!b) throw new CommentsError('invalid', '内容不能为空。');
      if (b.length > LIMITS.body) throw new CommentsError('invalid', `内容最多 ${LIMITS.body} 个字，现在 ${b.length} 个。`);
      if (b !== c.body) {
        checkRate('edit');
        c.body = b;
        c.editedAt = iso();
      }
      c.updatedAt = iso();
      save();
      return copy(c);
    },
    async remove(id) {
      if (!me()) throw new CommentsError('auth', '要先有身份才能删评论。');
      const c = find(id);
      if (c.authorId !== me()!.userId) throw new CommentsError('forbidden', '只能删自己的评论。');
      if (!c.deleted) {
        c.deleted = true;
        c.body = '';
        c.reference = null;
        c.editedAt = iso();
        c.updatedAt = iso();
        save();
      }
      return copy(c);
    },
    async setStatus(id, status: CommentStatus) {
      if (!isAdmin()) throw new CommentsError('forbidden', '只有管理员能改状态和隐藏。');
      const c = find(id);
      if (c.status !== status) c.statusAt = iso();
      c.status = status;
      c.updatedAt = iso();
      save();
      return copy(c);
    },
    async setHidden(id, hidden) {
      if (!isAdmin()) throw new CommentsError('forbidden', '只有管理员能改状态和隐藏。');
      const c = find(id);
      c.hidden = hidden;
      c.updatedAt = iso();
      save();
      return copy(c);
    },
    async myReactions() {
      const s = me();
      return new Map(Object.entries(s ? (state.reactions[s.userId] ?? {}) : {}));
    },
    async react(target, value, meta) {
      requireWriter('表态');
      if (target.kind === 'segment' && value && !meta?.members?.length) throw new CommentsError('invalid', '对一段表态要带上这一段的成员（1–60 个）。');
      if ((meta?.dataVersion ?? '').length > 64 || (meta?.fp ?? '').length > 16) throw new CommentsError('invalid', '数据版本或指纹太长。');
      if (meta?.source !== undefined && !['', 'web', 'agent'].includes(meta.source)) throw new CommentsError('invalid', '来源只能是 web 或 agent。');
      checkRate('reaction');
      const uid = me()!.userId;
      const per = (state.reactions[uid] ??= {});
      const snaps = ((state.reactionSnap ??= {})[uid] ??= {});
      const k = targetKey(target);
      if (value) {
        const t = iso();
        per[k] = value;
        snaps[k] = { members: target.kind === 'segment' ? [...meta!.members!] : [], dataVersion: meta?.dataVersion ?? '', fp: meta?.fp ?? '', createdAt: snaps[k]?.createdAt ?? t, updatedAt: t, source: meta?.source ?? '' };
      } else {
        delete per[k];
        delete snaps[k];
      }
      save();
    },
    async reactionDetails() {
      if (!isAdmin()) throw new CommentsError('forbidden', '只有管理员能看表态明细。');
      const out: ReactionDetail[] = [];
      let seq = 0;
      for (const [uid, per] of Object.entries(state.reactions))
        for (const [k, v] of Object.entries(per)) {
          const snap = state.reactionSnap?.[uid]?.[k];
          out.push({
            seq: ++seq,
            targetKey: k,
            targetKind: k.slice(0, k.indexOf(':')) as ReactionDetail['targetKind'],
            value: v,
            voter: `游客-${uid.replace(/-/g, '').slice(-4).toUpperCase()}`,
            createdAt: snap?.createdAt ?? '',
            updatedAt: snap?.updatedAt ?? '',
            dataVersion: snap?.dataVersion ?? '',
            targetFp: snap?.fp ?? '',
            members: snap?.members ?? [],
            source: snap?.source ?? '',
          });
        }
      return out;
    },
    async getMany(ids) {
      const want = new Set(ids);
      return state.comments.filter((c) => want.has(c.id) && visible(c)).map(copy);
    },
    async resolve(id, r) {
      if (!isAdmin()) throw new CommentsError('forbidden', '只有管理员能记下回应。');
      const c = find(id);
      if (c.parentId) throw new CommentsError('invalid', '回应只记在顶层评论上。');
      const t = iso();
      if (c.status !== r.status) c.statusAt = t;
      if (r.commit && r.commit !== (c.resolvedCommit ?? '')) {
        c.authorAck = '';
        c.authorAckAt = null;
      }
      c.status = r.status;
      c.resolvedCommit = r.commit;
      c.resolvedFocus = [...r.focus];
      c.updatedAt = t;
      save();
      return copy(c);
    },
    async ack(id, value) {
      if (!me()) throw new CommentsError('auth', '要先有身份。');
      const c = find(id);
      if (c.authorId !== me()!.userId) throw new CommentsError('forbidden', '只有评论的作者本人能确认。');
      if (c.parentId) throw new CommentsError('invalid', '只能对顶层评论确认（回复没有状态）。');
      if (c.deleted) throw new CommentsError('forbidden', '已删除的评论不能确认。');
      if (!ACKABLE.includes(c.status)) throw new CommentsError('invalid', `这条评论现在是「${c.status}」：只有「已采纳」或「已解决」的评论能确认。`);
      requireWriter('确认');
      checkRate('edit');
      const t = iso();
      c.authorAck = value;
      c.authorAckAt = t;
      if (value === 'disputed') {
        c.status = '待处理';
        c.statusAt = t;
      }
      c.updatedAt = t;
      save();
      return { status: c.status, authorAck: c.authorAck, authorAckAt: c.authorAckAt };
    },
    async myComments(q = {}) {
      const s = me();
      if (!s) return [];
      const since = q.since ?? null;
      const out: MyComment[] = [];
      for (const c of state.comments) {
        if (c.authorId !== s.userId || c.parentId || c.deleted) continue;
        const replies = state.comments.filter((r) => r.parentId === c.id && !r.deleted && visible(r)).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
        const fresh = since ? replies.filter((r) => r.authorId !== s.userId && r.createdAt > since).slice(0, 10) : [];
        const changed = !!since && !!c.statusAt && c.statusAt > since && c.statusAt !== c.authorAckAt;
        if (q.onlyChanged && !changed && !fresh.length) continue;
        const last = replies[0];
        out.push({
          id: c.id,
          targetKind: c.targetKind,
          targetIds: [...c.targetIds],
          targetKey: c.targetKey,
          type: c.type,
          body: c.body.slice(0, 300),
          status: c.status,
          statusAt: c.statusAt ?? null,
          authorAck: c.authorAck ?? '',
          authorAckAt: c.authorAckAt ?? null,
          resolvedCommit: c.resolvedCommit ?? '',
          resolvedFocus: [...(c.resolvedFocus ?? [])],
          members: [...(c.members ?? [])],
          nickname: c.nickname,
          createdAt: c.createdAt,
          replyCount: replies.length,
          lastReply: last ? { id: last.id, body: last.body.slice(0, 300), byAdmin: !!last.byAdmin, nickname: last.nickname, createdAt: last.createdAt, mine: last.authorId === s.userId } : null,
          newReplies: fresh.map((r) => ({ id: r.id, body: r.body.slice(0, 300), byAdmin: !!r.byAdmin, nickname: r.nickname, createdAt: r.createdAt })),
          statusChanged: changed,
          lastActivity: [c.createdAt, c.statusAt ?? '', last?.createdAt ?? ''].sort().at(-1)!,
        });
      }
      return out.sort((a, b) => (a.lastActivity < b.lastActivity ? 1 : a.lastActivity > b.lastActivity ? -1 : a.id < b.id ? -1 : 1)).slice(0, Math.min(Math.max(q.limit ?? 50, 1), 200));
    },
    async updatesSeen() {
      const s = me();
      return s ? (state.seen?.[s.userId] ?? null) : null;
    },
    async reviewGet(fps, records) {
      const s = me();
      if (!s?.isAdmin) throw new CommentsError('forbidden', '只有管理员能做这件事。');
      const want = new Set(fps);
      const recs = new Set(records);
      const all = state.reviewMarks ?? [];
      const label = (r: string) => (r === s.userId ? '我' : `管理员 ${r.slice(0, 4)}`);
      return {
        me: s.userId,
        marks: all.filter((m) => want.has(m.fingerprint)).map((m) => ({ ...m, reviewer_label: label(m.reviewer), mine: m.reviewer === s.userId })),
        hints: [],
        stale: all.filter((m) => m.reviewer === s.userId && recs.has(m.record) && !want.has(m.fingerprint)),
      };
    },
    async reviewSave(marks) {
      const s = me();
      if (!s?.isAdmin) throw new CommentsError('forbidden', '只有管理员能做这件事。');
      const all = (state.reviewMarks ??= []);
      const nowIso = iso();
      for (const m of marks) {
        const at = m.updated_at && m.updated_at < nowIso ? m.updated_at : nowIso;
        const i = all.findIndex((x) => x.reviewer === s.userId && x.fingerprint === m.fingerprint);
        if (i >= 0 && all[i]!.updated_at > at) continue;
        if (!m.verdict && !m.note) {
          if (i >= 0) all.splice(i, 1);
          continue;
        }
        const row = { ...m, note: m.note.slice(0, 500), updated_at: at, reviewer: s.userId };
        if (i >= 0) all[i] = row;
        else all.push(row);
      }
      save();
      const fps = new Set(marks.map((m) => m.fingerprint));
      return all.filter((x) => x.reviewer === s.userId && fps.has(x.fingerprint)).map(({ reviewer: _r, ...x }) => (void _r, x));
    },
    async markUpdatesSeen(at) {
      const s = me();
      if (!s) throw new CommentsError('auth', '要先有身份。');
      const nowIso = iso();
      const t = at && at < nowIso ? at : nowIso;
      state.seen ??= {};
      const prev = state.seen[s.userId];
      state.seen[s.userId] = prev && prev > t ? prev : t;
      save();
      return state.seen[s.userId]!;
    },
    async myActivity(sinceIso) {
      const s = me();
      if (!s) return { comments: 0, reactions: 0 };
      const comments = state.comments.filter((c) => c.authorId === s.userId && c.createdAt >= sinceIso).length;
      const reactions = Object.values(state.reactionSnap?.[s.userId] ?? {}).filter((x) => (x.updatedAt ?? '') >= sinceIso).length;
      return { comments, reactions };
    },
    reactionSnapshot(userId: string, key: string) {
      const s = state.reactionSnap?.[userId]?.[key];
      return s && key.startsWith('segment:') ? { members: [...s.members], dataVersion: s.dataVersion } : null;
    },
    seed(rows) {
      const t = iso();
      for (const r of rows) {
        const kind = r.targetKind ?? 'node';
        const ids = r.targetIds ?? [];
        state.comments.push({
          id: r.id ?? nextId(),
          authorId: r.authorId ?? nextId(),
          targetKind: kind,
          targetIds: ids,
          targetKey: targetKey({ kind, ids }),
          targetDirections: r.targetDirections ?? [],
          parentId: r.parentId ?? null,
          type: r.parentId ? null : (r.type ?? '其他'),
          body: r.body ?? '',
          nickname: r.nickname ?? '',
          authorDirections: r.authorDirections ?? [],
          dataVersion: r.dataVersion ?? '',
          status: r.status ?? '待处理',
          hidden: r.hidden ?? false,
          deleted: r.deleted ?? false,
          createdAt: r.createdAt ?? t,
          updatedAt: r.updatedAt ?? r.createdAt ?? t,
          editedAt: r.editedAt ?? null,
          members: r.members ?? [],
          tags: r.tags ?? [],
          flaggedIds: r.flaggedIds ?? [],
          byAdmin: r.byAdmin ?? false,
          targetFp: r.targetFp ?? '',
          source: r.source ?? '',
          reference: r.reference ?? null,
          statusAt: r.statusAt ?? null,
          resolvedCommit: r.resolvedCommit ?? '',
          resolvedFocus: r.resolvedFocus ?? [],
          authorAck: r.authorAck ?? '',
          authorAckAt: r.authorAckAt ?? null,
        });
      }
      save();
    },
    snapshot() {
      return { comments: state.comments.map(copy), settings: { ...state.settings } };
    },
  };
  return api;
}
