/**
 * 网站管理页调的几个地址（都在 …/agent/admin/ 下）：凭管理员在网站上登录的令牌（Authorization: Bearer <令牌>），
 * 接入点拿这个令牌以管理员本人的身份调数据库函数——函数里先查 is_admin()，草稿表另有行级权限；不是管理员一律 403。
 *
 *   GET  admin/draft            审阅进行中的草稿（按记录分组的改前改后、校验、局部图、修改清单 changes），外加发布配没配好
 *   POST admin/draft/undo       撤掉最后一步          { rev }
 *   POST admin/draft/remove     从草稿里拿掉一处      { rev, targets: [{ kind, id }] }（第一条是主记录；别的步骤依赖它就不动，回是哪几步）
 *   POST admin/draft/discard    丢弃                  { rev }
 *   POST admin/draft/publish    发布到 main           { rev }   发布后算好每条关联评论的回应设置（含差异页标出的编号）存进草稿，
 *                                                              回给网站；改状态、发回复由网站以管理员登录的身份做（走行级权限）
 *   POST admin/draft/responses  存回应设置             { rev, responses: { 评论编号: { status?, text? } } }
 *   POST admin/draft/responds   从这次回应里去掉评论    { rev, responds_to: [还要回应的评论编号] }（只能去掉，不能加）
 *   POST admin/revert           撤销一个版本：生成反向的草稿 { commit }
 *   GET  admin/drafts           最近的草稿（进行中的和留档的）
 *   GET  admin/keys             自己的管理员钥匙       POST admin/keys { key_hash, session_box, label }
 *   POST admin/keys/revoke      作废一把               { id }
 *   GET  admin/github/…         审核台读 PR 的只读转发（见 github-read.ts）
 *
 * 发布用服务器端的 GitHub 令牌（QIDIAN_GITHUB_TOKEN）；没配就回「发布还没配置」，别的照常。令牌不进日志、不进任何返回。
 */
import { reverseOps, type GraphDiff, type RemoveTarget } from '@cyberpunk2048data/graph-core';
import { versionFile, type VersionDiffFile } from '@cyberpunk2048data/web/lib/graph-edit.ts';
import type { BaseLoader } from '../admin/base.ts';
import { DEFAULT_REPLY, focusFor, type ResponseSetting } from '@cyberpunk2048data/web/lib/comment-loop.ts';
import { DbError, asResponses, userCommentTargets, userDrafts, userRpc, type DraftRecord } from '../admin/db.ts';
import { GitHubError, publishDraft, type GitHub } from '../admin/publish.ts';
import { buildReview } from '../admin/review.ts';
import { draftChanges } from '../admin/changes.ts';
import { removeChange } from '../admin/review-tools.ts';
import { githubReadRoute, type GitHubReadDeps } from './github-read.ts';
import { log } from '../log.ts';
import { ToolError } from '../tools.ts';

export interface AdminRouteDeps {
  site: string;
  supabaseUrl: string;
  publishableKey: string;
  fetch: typeof fetch;
  /** 草稿的底图（配了令牌是 main 现在的样子，否则是网站的快照）。 */
  bases: BaseLoader;
  /** 配了 GitHub 令牌才有。 */
  github: GitHub | null;
  /** 审核台读 PR 的只读转发（令牌可以没有）。 */
  githubRead?: GitHubReadDeps;
}

export const NOT_CONFIGURED = '发布还没配置：接入点没有 GitHub 令牌（Supabase 函数密钥 QIDIAN_GITHUB_TOKEN）。草稿照常能改、能审阅，配好令牌后再发布。';
const JWT = /^Bearer\s+(eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;

type Reply = { status: number; body: unknown };
const ok = (body: unknown): Reply => ({ status: 200, body });
const bad = (status: number, error: string, extra: Record<string, unknown> = {}): Reply => ({ status, body: { error, ...extra } });

async function readJson(req: Request, max = 20_000): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (text.length > max) throw new ToolError('请求体太大。', 413);
  if (!text.trim()) return {};
  try {
    const v = JSON.parse(text) as unknown;
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    // 下面统一报
  }
  throw new ToolError('请求体要是一个 JSON 对象。', 400);
}

const intOf = (v: unknown, what: string): number => {
  if (typeof v === 'number' && Number.isInteger(v) && v >= 0) return v;
  throw new ToolError(`缺 ${what}（整数）。`, 400);
};

/** 要拿掉的记录：种类和编号都查一遍。 */
function removeTargets(v: unknown): RemoveTarget[] {
  if (!Array.isArray(v) || !v.length || v.length > 500) throw new ToolError('缺 targets（要拿掉哪几条记录）。', 400);
  return v.map((x) => {
    const o = (x ?? {}) as { kind?: unknown; id?: unknown };
    if ((o.kind !== 'node' && o.kind !== 'edge' && o.kind !== 'ending') || typeof o.id !== 'string' || !/^\+?[A-Z][0-9]{1,6}$/.test(o.id)) throw new ToolError('targets 里的记录格式不对。', 400);
    return { kind: o.kind, id: o.id };
  });
}

export async function adminRoute(d: AdminRouteDeps, req: Request, route: string): Promise<Reply> {
  const m = JWT.exec(req.headers.get('authorization') ?? '');
  if (!m) return bad(401, '要用网站管理员登录的令牌（Authorization: Bearer <令牌>）。请在网站的管理页登录。');
  const rpc = userRpc(d.supabaseUrl, d.publishableKey, m[1]!, d.fetch);
  const drafts = userDrafts(rpc);
  try {
    if (route === '/admin/draft' && req.method === 'GET') {
      const [base, draft] = await Promise.all([d.bases.load(), drafts.current()]);
      const { applied, fresh, ...review } = buildReview(base, draft);
      // 修改清单（审核台用）：和版本、PR 同一个生成器。
      const changes = draft && applied ? draftChanges(base, draft, applied, fresh) : null;
      return ok({ ...review, changes, publish: { configured: !!d.github, message: d.github ? '' : NOT_CONFIGURED } });
    }
    if (route === '/admin/drafts' && req.method === 'GET') return ok({ drafts: await rpc('graph_draft_list', { p_limit: 20 }) });
    if (route.startsWith('/admin/github/') && req.method === 'GET') {
      if (!d.githubRead) return bad(503, '接入点没有配读 GitHub。');
      // 先确认是管理员（数据库函数里查 is_admin()；不是就 403），再转发。
      await rpc('graph_draft_list', { p_limit: 1 });
      const r = await githubReadRoute(d.githubRead, route);
      return { status: r.status, body: r.body };
    }
    if (route === '/admin/keys' && req.method === 'GET') return ok({ keys: await rpc('admin_key_list', {}) });
    if (req.method !== 'POST') return bad(405, '这个地址只收 POST。');
    const body = await readJson(req, route === '/admin/draft/responses' ? 400_000 : 20_000);
    switch (route) {
      case '/admin/keys': {
        const hash = String(body.key_hash ?? '');
        const box = String(body.session_box ?? '');
        if (!/^[0-9a-f]{64}$/.test(hash) || !box) return bad(400, '缺钥匙的散列或加密的会话。');
        const id = await rpc('admin_key_create', { p_key_hash: hash, p_session_box: box, p_label: String(body.label ?? '').slice(0, 40) });
        return ok({ id });
      }
      case '/admin/keys/revoke':
        return ok({ revoked: await rpc('admin_key_revoke', { p_id: intOf(body.id, 'id') }) });
      case '/admin/draft/undo': {
        const cur = await drafts.current();
        const rev = intOf(body.rev, 'rev');
        if (!cur || !cur.ops.length) return bad(404, '草稿里没有可以撤的步骤。');
        const saved = await drafts.save({ base_commit: cur.base_commit, ops: cur.ops.slice(0, -1), note: cur.note, responds_to: cur.responds_to }, rev);
        return ok({ rev: saved.rev, steps: saved.ops.length });
      }
      case '/admin/draft/remove': {
        const rev = intOf(body.rev, 'rev');
        const targets = removeTargets(body.targets);
        const [base, cur] = await Promise.all([d.bases.load(), drafts.current()]);
        if (!cur) return bad(404, '没有进行中的草稿。');
        if (cur.rev !== rev) return bad(409, '草稿刚被改过（可能是管理员的 AI 助手又改了一步），请刷新后再看一遍。');
        const r = removeChange(base, cur, targets);
        if (!r.ok) return bad(r.why === 'none' ? 404 : 409, r.message, { code: r.why, messages: r.steps });
        const saved = await drafts.save({ base_commit: cur.base_commit, ops: r.ops, note: cur.note, responds_to: cur.responds_to }, rev);
        return ok({ rev: saved.rev, steps: saved.ops.length, removed: r.removed });
      }
      case '/admin/draft/discard': {
        const saved = await drafts.discard(intOf(body.rev, 'rev'));
        return ok({ status: saved.status });
      }
      case '/admin/draft/publish': {
        const rev = intOf(body.rev, 'rev');
        // 先以管理员身份读草稿（顺带核对是不是管理员），再看配没配令牌。
        const cur = await drafts.current();
        if (!cur) return bad(404, '没有进行中的草稿。');
        if (cur.rev !== rev) return bad(409, '草稿刚被改过（可能是管理员的 AI 助手又改了一步），请刷新后再看一遍再发布。');
        if (!d.github) return bad(503, NOT_CONFIGURED, { code: 'not_configured' });
        let r;
        try {
          r = await publishDraft(d.github, cur, d.bases);
        } catch (e) {
          if (e instanceof GitHubError) {
            const why = e.status === 401 ? 'GitHub 令牌无效或过期了' : e.status === 403 || e.status === 404 ? 'GitHub 令牌没有这个仓库的读写权限' : `GitHub 出错（${e.status || '连不上'}）`;
            return bad(502, `没能发布：${why}。草稿还在，没有任何改动推到 main。`, { code: 'github' });
          }
          throw e;
        }
        if (r.status === 'conflict') return bad(409, '没有发布：草稿开始以后 main 上同一个字段也改了。先在草稿里撤掉或改掉这几步，再发布。', { code: 'conflict', messages: r.messages });
        if (r.status === 'invalid') return bad(422, '没有发布：放到 main 现在的版本上校验有错误。', { code: 'invalid', messages: r.messages });
        if (r.status === 'empty') return bad(422, '没有发布：放到 main 现在的版本上没有任何改动（可能别人已经改成一样的了）。可以丢弃这份草稿。', { code: 'empty' });
        if (r.status === 'moved') return bad(409, 'main 刚刚又变了（别处同时推了提交），这次没有发布。请再点一次发布。', { code: 'moved' });
        // 发布已经成功：下面几步出错都不回滚，只如实回报（网站上能补做）。
        let markRev = rev;
        let responses: Record<string, ResponseSetting> = {};
        let responsesSaved = true;
        if (cur.responds_to.length) {
          try {
            responses = await responseSettings(d, m[1]!, cur, r.changed);
            markRev = (await drafts.setResponses(rev, responses)).rev;
          } catch (e) {
            responsesSaved = false;
            log('发布成功但没能存下回应设置：', (e as Error).message);
          }
        }
        let marked = true;
        try {
          await drafts.markPublished(markRev, r.commit);
        } catch (e) {
          marked = false;
          log('发布成功但没能把草稿标成已发布：', (e as Error).message);
        }
        return ok({
          published: true,
          commit: r.commit,
          title: r.title,
          files: r.files,
          ids: r.ids,
          changed: r.changed,
          draft_id: cur.id,
          responds_to: cur.responds_to,
          responses,
          responses_saved: responsesSaved,
          marked,
          message: marked ? '已发布到 main。网站会在几分钟后自动重新发布。' : `已发布到 main（提交 ${r.commit.slice(0, 7)}），但草稿没能标成已发布：请手动丢弃这份草稿，免得再发一次。`,
        });
      }
      case '/admin/draft/responses': {
        const rev = intOf(body.rev, 'rev');
        const cur = await drafts.current();
        if (!cur) return bad(404, '没有进行中的草稿。');
        const want = new Set(cur.responds_to);
        const given = asResponses(body.responses);
        const next: Record<string, ResponseSetting> = {};
        for (const [id, v] of Object.entries(given)) {
          if (!want.has(id)) continue;
          // 差异页标出的编号由发布时算，这里不收。
          next[id] = { ...(v.status ? { status: v.status } : {}), ...(v.text !== undefined ? { text: v.text.slice(0, 1500) } : {}) };
        }
        const saved = await drafts.setResponses(rev, next);
        return ok({ rev: saved.rev, responses: saved.responses ?? {} });
      }
      case '/admin/draft/responds': {
        const rev = intOf(body.rev, 'rev');
        const cur = await drafts.current();
        if (!cur) return bad(404, '没有进行中的草稿。');
        if (!Array.isArray(body.responds_to)) return bad(400, '缺 responds_to（还要回应的评论编号）。');
        const keep = new Set(body.responds_to.map(String));
        const next = cur.responds_to.filter((id) => keep.has(id));
        const saved = await drafts.save({ base_commit: cur.base_commit, ops: cur.ops, note: cur.note, responds_to: next }, rev);
        return ok({ rev: saved.rev, responds_to: saved.responds_to });
      }
      case '/admin/revert': {
        const commit = String(body.commit ?? '');
        if (!/^[0-9a-f]{40}$/.test(commit)) return bad(400, '要给版本的完整提交号。');
        if (await drafts.current()) return bad(409, '已经有一份进行中的草稿：先发布或丢弃它，再撤销版本。');
        const res = await d.fetch(`${d.site}${versionFile(commit)}`);
        if (!res.ok) return bad(404, '网站上找不到这个版本的改动记录（可能是第一次导入，或网站还没重新发布）。');
        const v = (await res.json()) as VersionDiffFile;
        const empty = { duplicates: { before: [], after: [] } };
        const diff: GraphDiff = { nodes: { ...v.nodes, ...empty }, edges: { ...v.edges, ...empty }, endings: { ...v.endings, ...empty }, tombstones: { added: v.tombstones.added, removed: [] } };
        const ops = reverseOps(diff, `撤销版本 ${commit.slice(0, 7)}`);
        if (!ops.length) return bad(422, '这个版本没有可以撤销的改动。');
        const base = await d.bases.load();
        const saved = await drafts.save({ base_commit: base.commit, ops, note: `撤销版本 ${commit.slice(0, 7)}`, responds_to: [] }, null);
        return ok({ rev: saved.rev, steps: saved.ops.length });
      }
      default:
        return bad(404, '没有这个地址。');
    }
  } catch (e) {
    if (e instanceof DbError || e instanceof ToolError) return bad(e.status ?? 400, e.message, e instanceof DbError ? { code: e.code } : {});
    throw e;
  }
}

/**
 * 发布后每条关联评论的回应设置：管理员在管理页设的状态和文字（没设就是「已采纳」和默认文字），加上差异页标出的编号（见 focusFor）。
 * 评论读不到（例如已经被彻底删了）就跳过。
 */
async function responseSettings(d: AdminRouteDeps, jwt: string, draft: DraftRecord, changed: Parameters<typeof focusFor>[1]): Promise<Record<string, ResponseSetting>> {
  const targets = new Map((await userCommentTargets(d.supabaseUrl, d.publishableKey, jwt, d.fetch, draft.responds_to)).map((t) => [t.id, t]));
  const out: Record<string, ResponseSetting> = {};
  for (const id of draft.responds_to) {
    const t = targets.get(id);
    if (!t || t.parentId) continue;
    const s = draft.responses?.[id] ?? {};
    out[id] = { status: s.status ?? '已采纳', text: s.text ?? DEFAULT_REPLY, focus: focusFor(t, changed) };
  }
  return out;
}
