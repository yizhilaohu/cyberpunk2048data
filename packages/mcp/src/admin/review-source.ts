/**
 * 给管理员的助手读草稿、版本的卡片：每张卡的标题、指纹、盖到的记录。审核标记和抽查意见都按指纹认，所以要先有这份清单。
 * 草稿重放以后现算（不体检，这里只要卡片和指纹）；版本取构建网站时算好的那份。
 * PR 不在这里算：要下载两整份数据，线上的函数每次只有 2 秒运算时间、256 MB 内存，算不动。PR 的意见按标记时记下的来源读（prRefs）。
 */
import { applyDraft, parseChangeList, type CardRecord, type ChangeList } from '@cyberpunk2048data/graph-core';
import { VERSIONS_INDEX, type VersionsFile } from '@cyberpunk2048data/web/lib/graph-edit.ts';
import { GitHubReadError, type PullLite } from '@cyberpunk2048data/web/lib/github-read.ts';
import { versionChangesFile } from '@cyberpunk2048data/web/lib/review-paths.ts';
import { stackOf } from '@cyberpunk2048data/web/lib/pr-stack.ts';
import { ToolError } from '../tools.ts';
import type { BaseGraph } from './base.ts';
import { draftChanges } from './changes.ts';
import type { DraftAccess } from './db.ts';

export type CardSource = { kind: 'draft' } | { kind: 'version'; commit: string };
export type ReviewSource = CardSource | { kind: 'pr'; number: number; stack: boolean };

export interface SourceCard {
  key: string;
  title: string;
  summary: string;
  fp: string;
  records: CardRecord[];
}

export interface SourceCards {
  kind: 'draft' | 'version';
  /** 标记和抽查意见里记的来源：草稿编号、提交号。 */
  ref: string;
  title: string;
  cards: SourceCard[];
}

export interface SourceDeps {
  site: string;
  fetch: typeof fetch;
  base(): Promise<BaseGraph>;
  /** 打开着的 PR。 */
  pulls(): Promise<PullLite[]>;
}

const cardsOf = (l: ChangeList): SourceCards => ({
  kind: l.source.kind as SourceCards['kind'],
  ref: l.source.ref,
  title: l.source.title,
  cards: l.cards.map((c) => ({ key: c.key, title: c.title, summary: c.summary, fp: c.fp, records: c.records })),
});

export class SourceLoader {
  constructor(private readonly d: SourceDeps) {}

  async load(s: CardSource, drafts: DraftAccess): Promise<SourceCards> {
    if (s.kind === 'draft') {
      const [base, draft] = await Promise.all([this.d.base(), drafts.current()]);
      if (!draft) throw new ToolError('没有进行中的草稿。', 404);
      return cardsOf(draftChanges(base, draft, applyDraft(base.ds, draft.ops, base.schema)));
    }
    return this.version(s.commit);
  }

  private async version(given: string): Promise<SourceCards> {
    let commit = given;
    if (commit.length < 40) {
      const res = await this.d.fetch(`${this.d.site}${VERSIONS_INDEX}`);
      const hits = res.ok ? ((await res.json()) as VersionsFile).versions.filter((v) => v.commit.startsWith(given)) : [];
      if (hits.length !== 1) throw new ToolError(hits.length ? `提交号 ${given} 对得上好几个版本，请写长一点。` : `网站的更新记录里没有版本 ${given}（刚发布的要等网站更新）。`, 404);
      commit = hits[0]!.commit;
    }
    const res = await this.d.fetch(`${this.d.site}${versionChangesFile(commit)}`);
    if (!res.ok) throw new ToolError('网站上没有这个版本的修改清单（刚发布的要等网站更新；第一次导入没有）。', 404);
    return cardsOf(parseChangeList(await res.text()));
  }

  /**
   * 一个 PR 的意见要按哪几个来源编号读：只看它就是它自己；连同下面的 PR 是这一摞的全部（整摞一起审时，标记记在最后动那处的 PR 上）。
   * 整摞要读一次 PR 列表；这个 PR 已经关了就认不出它下面是谁。
   */
  async prRefs(n: number, stack: boolean): Promise<string[]> {
    if (!stack) return [String(n)];
    let open;
    try {
      open = await this.d.pulls();
    } catch (e) {
      if (e instanceof GitHubReadError) throw new ToolError(e.message, e.status === 429 ? 429 : 502);
      throw e;
    }
    const pull = open.find((p) => p.number === n);
    if (!pull) throw new ToolError(`PR #${n} 不在打开着的 PR 里，认不出它下面是哪几个。去掉 stack 一个一个读。`, 404);
    return stackOf(pull, open).chain.map(String);
  }
}
