/**
 * 网站管理页调接入点的管理地址（…/agent/admin/…）：带着管理员在网站上登录的令牌，接入点以管理员本人的身份调数据库函数。
 * 生成管理员钥匙也在这里：钥匙在浏览器里生成（qa_ 开头，256 位随机），只显示一次；交给接入点的只有钥匙的散列，
 * 和用钥匙加密过的一份独立会话（管理员再输一次密码另登录得到的，接入点拿它以管理员身份写评论）。
 */
import type { RemoveTarget } from '@cyberpunk2048data/graph-core';
import type { ChangedRecord, ResponseSetting } from '../lib/comment-loop.ts';
import type { DraftReview } from '../lib/graph-edit.ts';
import { makeAdminKey } from '../lib/agent-remote.ts';
import { seal, sha256Hex } from '../lib/secure.ts';
import { steady } from '../lib/steady.ts';

export interface AdminKeyRow {
  id: number;
  label: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export interface DraftListItem {
  id: number;
  status: 'open' | 'published' | 'discarded';
  note: string;
  op_count: number;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  published_commit: string | null;
  /** 关联的评论、给它们的回应设置（第六份迁移以后才有回应设置）。 */
  responds_to?: string[];
  responses?: Record<string, ResponseSetting>;
}

/** changes：修改清单（审核台用，网站自己查格式）；老接入点没有，网站就由按记录的改前改后拼一份。 */
export type ReviewReply = DraftReview & { publish: { configured: boolean; message: string }; changes?: unknown };

export interface PublishReply {
  published: true;
  commit: string;
  title: string;
  files: string[];
  ids: Record<string, string>;
  /** 这次动过的记录（算差异页标出哪些编号用）。 */
  changed?: ChangedRecord[];
  draft_id?: number;
  /** 关联的评论和发布时定下的回应设置（含差异页标出的编号）；responses_saved 为 false 表示没能存进草稿（这次照样能回应，只是以后补做要重新算）。 */
  responds_to?: string[];
  responses?: Record<string, ResponseSetting>;
  responses_saved?: boolean;
  marked: boolean;
  message: string;
}

export class AdminError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string = '',
    readonly messages: string[] = [],
  ) {
    super(message);
    this.name = 'AdminError';
  }
}

export interface AdminClient {
  review(): Promise<ReviewReply>;
  drafts(): Promise<DraftListItem[]>;
  undo(rev: number): Promise<void>;
  discard(rev: number): Promise<void>;
  /** 从草稿里拿掉一处（第一条是主记录）；别的步骤依赖它时抛 AdminError，messages 里是哪几步。 */
  removeChange(rev: number, targets: readonly RemoveTarget[]): Promise<{ rev: number; removed: string[] }>;
  publish(rev: number): Promise<PublishReply>;
  /** 存回应设置（状态、回复文字），回新的 rev。 */
  setResponses(rev: number, responses: Record<string, ResponseSetting>): Promise<number>;
  /** 从这次回应里去掉评论：给还要回应的那些，回新的 rev。 */
  setRespondsTo(rev: number, respondsTo: string[]): Promise<number>;
  revert(commit: string): Promise<{ rev: number; steps: number }>;
  keys(): Promise<AdminKeyRow[]>;
  /** 生成一把管理员钥匙：回钥匙本身（只这一次拿得到）。 */
  createKey(label: string, sessionDump: string): Promise<string>;
  revokeKey(id: number): Promise<void>;
}

export interface AdminClientOptions {
  /** 接入点的网址（结尾不带 /）。 */
  endpoint: string;
  token(): Promise<string | null>;
  fetch?: typeof fetch;
  random?: (b: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>;
}

const NETWORK = '连不上接入点（在境外，内地网络可能需要开启代理）。';

export function createAdminClient(o: AdminClientOptions): AdminClient {
  const get = o.fetch ?? steady;
  const base = `${o.endpoint.replace(/\/+$/, '')}/admin`;
  async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const token = await o.token();
    if (!token) throw new AdminError('登录过期了，请重新登录。', 401);
    let res: Response;
    try {
      res = await get(`${base}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new AdminError(NETWORK, 0);
    }
    const data = (await res.json().catch(() => null)) as (T & { error?: string; code?: string; messages?: string[] }) | null;
    if (!res.ok || !data) throw new AdminError(data?.error ?? `接入点出错（${res.status}）。`, res.status, data?.code ?? '', data?.messages ?? []);
    return data;
  }
  return {
    review: () => call<ReviewReply>('GET', '/draft'),
    drafts: async () => (await call<{ drafts: DraftListItem[] }>('GET', '/drafts')).drafts ?? [],
    undo: async (rev) => void (await call('POST', '/draft/undo', { rev })),
    removeChange: (rev, targets) => call<{ rev: number; removed: string[] }>('POST', '/draft/remove', { rev, targets }),
    discard: async (rev) => void (await call('POST', '/draft/discard', { rev })),
    publish: (rev) => call<PublishReply>('POST', '/draft/publish', { rev }),
    setResponses: async (rev, responses) => (await call<{ rev: number }>('POST', '/draft/responses', { rev, responses })).rev,
    setRespondsTo: async (rev, respondsTo) => (await call<{ rev: number }>('POST', '/draft/responds', { rev, responds_to: respondsTo })).rev,
    revert: (commit) => call<{ rev: number; steps: number }>('POST', '/revert', { commit }),
    keys: async () => (await call<{ keys: AdminKeyRow[] }>('GET', '/keys')).keys ?? [],
    async createKey(label, sessionDump) {
      const key = makeAdminKey(o.random ?? ((b) => crypto.getRandomValues(b)));
      await call('POST', '/keys', { key_hash: await sha256Hex(key), session_box: await seal(key, sessionDump), label });
      return key;
    },
    revokeKey: async (id) => void (await call('POST', '/keys/revoke', { id })),
  };
}
