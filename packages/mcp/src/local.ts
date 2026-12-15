/**
 * 本机版（stdio）才用的部分：按配置拼出工具用的上下文（数据、评论接口、存在访客电脑上的身份文件），和把 console 的输出改到 stderr。
 * 只有这里、config.ts、storage.ts、main.ts 依赖 Node；远程接入点不引用它们。
 */
import { createSupabaseApi } from '@cyberpunk2048data/web/comments/supabase.ts';
import type { CommentsApi } from '@cyberpunk2048data/web/comments/types.ts';
import type { Config } from './config.ts';
import { GraphData, type Loaded } from './data.ts';
import { dataFetch, Net } from './net.ts';
import { fileStorage, sessionFile } from './storage.ts';
import { LIMIT_TEXT, type ToolContext } from './tools.ts';

/** 共用的代码（Supabase 客户端、评论接口）里偶尔有 console.log、console.info：stdout 只走 MCP 协议，启动时把它们改到 stderr。 */
export function consoleToStderr(): void {
  const toErr =
    (level: string) =>
    (...args: unknown[]) =>
      process.stderr.write(`[${level}] ${args.map((a) => (typeof a === 'string' ? a : a instanceof Error ? a.message : JSON.stringify(a))).join(' ')}\n`);
  console.log = toErr('log');
  console.info = toErr('info');
  console.debug = toErr('debug');
}

export function createContext(cfg: Config, opts: { fetch?: typeof fetch; now?: () => number } = {}): ToolContext & { net: Net } {
  const net = new Net(opts.fetch);
  net.allow(cfg.site);
  const data = new GraphData(cfg.site, dataFetch(net), opts.now);
  let api: { key: string; api: CommentsApi; file: string } | null = null;
  const backend = (l: Loaded) => {
    const c = l.site.comments;
    if (!c) return null;
    const key = `${c.url}|${c.key}`;
    if (api?.key !== key) {
      net.allow(c.url);
      const file = sessionFile(cfg.home, c.url);
      // noRealtime：不用实时推送；Node 20 没有自带的 WebSocket，不加这一项 Supabase 客户端一建就报错。
      api = { key, file, api: createSupabaseApi(c.url, c.key, { fetch: net.fetch, storage: fileStorage(file), noRealtime: true }) };
    }
    return api;
  };
  return {
    net,
    site: cfg.site,
    nickname: cfg.nickname,
    load: () => data.load(),
    searchIndex: (l) => data.searchIndex(l),
    comments: (l) => backend(l)?.api ?? null,
    identityNotes: (l) => ({
      fields: { identity_file: backend(l)?.file ?? undefined },
      nicknameUnset: '（没设：显示为「游客-XXXX」；可以设环境变量 QIDIAN_NICKNAME，或在写的工具里带 nickname）',
      none: `还没有身份：第一次写评论或表态时会自动匿名登录，拿一个游客身份（和网页上的游客一样，没有任何特权）。${LIMIT_TEXT}`,
      have: '删掉身份文件就会换一个新的游客身份（原来写的评论就改不了、删不了了）。',
    }),
    now: opts.now ?? (() => Date.now()),
  };
}
