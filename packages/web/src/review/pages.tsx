/**
 * 审核台的几个来源页（单独一块代码，用到才载入）：
 * - #/review/pr/<编号>：GitHub 上的 PR。默认「只看这个 PR」（和合并基点比）；点了「连同下面的 PR 和现在的图比」才多下载、整摞一起算。
 * - #/review/file：命令行出的清单文件（pnpm cli changes）。打开过的留在这台电脑上，刷新还在。
 * - 管理页「审核」标签的列表（ReviewList）：进行中的草稿、打开着的 PR、最近的版本、打开清单文件；每行写几处改动、我审了多少、有几处有问题。
 * 地址里的 card、b 接到某一张卡、某一批，刷新、后退、分享都回到同一张。
 */
import { ChangeListError, parseChangeList, type ChangeList } from '@cyberpunk2048data/graph-core';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { useAdminClient } from '../admin/AdminGraph.tsx';
import type { AdminClient } from '../admin/client.ts';
import { PageHead } from '../components/Common.tsx';
import { Icon } from '../components/Icon.tsx';
import { Empty, Seg } from '../components/ui.tsx';
import { loadVersions } from '../pages/VersionsPage.tsx';
import { href, navigate, useRoute } from '../router.ts';
import { GitHubReadError, type PrReader, type PullLite } from './github.ts';
import ReviewHost, { useMarkStore } from './Host.tsx';
import type { MarkStore } from './marks.ts';
import { openPr, type PrShown } from './pr-open.ts';
import { workerRunner, type PrRunner } from './pr-run.ts';
import type { PrProgress } from './pr-compute.ts';
import { CHANGES_INDEX, type ChangesIndex } from '../lib/review-paths.ts';
import { steady } from '../lib/steady.ts';
import { siteAddress } from '../pages/AgentPage.tsx';
import { changesOf } from './comments.ts';
import { readSummaries, saveSummary } from './summary.ts';
import { usePrReader } from './use-reader.ts';
import '../styles/review.css';

// ---------------------------------------------------------------- 每个来源审到哪了（列表用）

function tally(fps: readonly string[], marks: MarkStore | null): { done: number; bad: number; unsure: number } {
  let done = 0;
  let bad = 0;
  let unsure = 0;
  for (const fp of fps) {
    const v = marks?.verdict(fp);
    if (!v) continue;
    done++;
    if (v === 'problem') bad++;
    if (v === 'unsure') unsure++;
  }
  return { done, bad, unsure };
}

function Nums({ cards, fps, marks }: { cards: number | null; fps: readonly string[]; marks: MarkStore | null }) {
  if (cards === null) return <span className="muted">打开后才算</span>;
  const t = tally(fps, marks);
  return (
    <>
      <span className="rv-chip">{cards} 处改动</span>
      {marks ? <span className={`rv-chip${t.done === cards && cards ? ' is-add' : ''}`}>我审了 {t.done}</span> : null}
      {t.bad ? <span className="rv-chip is-del">有问题 {t.bad}</span> : null}
      {t.unsure ? <span className="rv-chip is-mod">拿不准 {t.unsure}</span> : null}
    </>
  );
}

// ---------------------------------------------------------------- 管理页「审核」

interface VersionRow {
  commit: string;
  short: string;
  title: string;
  date: string;
  cards: number | null;
  fps: string[];
}

let indexCache: Promise<ChangesIndex | null> | null = null;
function loadChangesIndex(): Promise<ChangesIndex | null> {
  indexCache ??= steady(`${siteAddress()}${CHANGES_INDEX}`)
    .then((r) => (r.ok ? (r.json() as Promise<ChangesIndex>) : null))
    .catch(() => {
      indexCache = null;
      return null;
    });
  return indexCache;
}

export function ReviewList({ reader: given, client }: { reader?: PrReader; client?: AdminClient | null }) {
  const marks = useMarkStore();
  const admin = useAdminClient(client);
  const reader = usePrReader(given);
  const [draft, setDraft] = useState<{ id: number; title: string; cards: number; fps: string[] } | null | 'none' | 'off'>(null);
  const [pulls, setPulls] = useState<PullLite[] | string | null>(null);
  const [versions, setVersions] = useState<VersionRow[] | null>(null);
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!marks) return;
    return marks.subscribe(() => redraw((x) => x + 1));
  }, [marks]);
  // 进行中的草稿
  useEffect(() => {
    if (admin.loading) return;
    if (!admin.client) return setDraft('off');
    let alive = true;
    admin.client.review().then(
      (r) => {
        if (!alive) return;
        if (!r.draft) return setDraft('none');
        let list: ChangeList | null = null;
        try {
          list = r.changes ? parseChangeList(r.changes) : null;
        } catch {
          list = null;
        }
        const n = r.nodes.length + r.edges.length + r.endings.length;
        setDraft({ id: r.draft.id, title: r.draft.note.split('\n')[0] || `改图草稿 #${r.draft.id}`, cards: list ? list.cards.length : n, fps: list ? list.cards.map((c) => c.fp) : [] });
      },
      () => alive && setDraft('off'),
    );
    return () => {
      alive = false;
    };
  }, [admin.loading, admin.client]);
  // 打开着的 PR
  useEffect(() => {
    let alive = true;
    reader.pulls().then(
      (x) => alive && setPulls(x),
      (e: unknown) => alive && setPulls(e instanceof GitHubReadError ? e.message : '读不到 PR 列表。'),
    );
    return () => {
      alive = false;
    };
  }, [reader]);
  // 最近的版本
  useEffect(() => {
    let alive = true;
    void Promise.all([loadVersions(), loadChangesIndex()]).then(([v, idx]) => {
      if (!alive) return;
      const rows = (v?.versions ?? [])
        .filter((x) => !x.initial)
        .slice(0, 12)
        .map((x) => {
          const e = idx?.versions[x.commit];
          return { commit: x.commit, short: x.short, title: x.title, date: x.date, cards: e ? e.cards : null, fps: e ? e.fps : [] };
        });
      setVersions(rows);
    });
    return () => {
      alive = false;
    };
  }, []);
  // 读一遍这些卡上的标记
  const summaries = useMemo(() => readSummaries(), []);
  useEffect(() => {
    if (!marks) return;
    const fps = [...(draft && typeof draft === 'object' ? draft.fps : []), ...(versions ?? []).flatMap((v) => v.fps), ...Object.values(summaries).flatMap((s) => s.fps)];
    if (fps.length) void marks.pull([...new Set(fps)].slice(0, 20_000), []);
  }, [marks, draft, versions, summaries]);

  return (
    <div className="rv-sources">
      <section>
        <div className="rv-src-h">
          <h2>改图草稿</h2>
        </div>
        {draft === null ? (
          <p className="muted">正在读取……</p>
        ) : draft === 'off' ? (
          <p className="muted small">接入点用不了（没配置或连不上），草稿要在「改图草稿」里看。</p>
        ) : draft === 'none' ? (
          <p className="muted small">没有进行中的草稿。</p>
        ) : (
          <a className="rv-src" href={href('admin', { tab: 'draft' })}>
            <span>
              <span className="rv-src-title">
                草稿 #{draft.id} {draft.title}
              </span>
              <span className="rv-src-sub">进行中 · 照评论改的、撤销版本生成的都在这里</span>
            </span>
            <span className="rv-src-nums num">
              <Nums cards={draft.cards} fps={draft.fps} marks={marks} />
            </span>
          </a>
        )}
      </section>

      <section>
        <div className="rv-src-h">
          <h2>GitHub 上打开着的 PR</h2>
          <span className="muted small">读自{reader.via()}</span>
        </div>
        {pulls === null ? (
          <p className="muted">正在读取……</p>
        ) : typeof pulls === 'string' ? (
          <p className="cm-error" role="alert">
            {pulls}
          </p>
        ) : !pulls.length ? (
          <p className="muted small">没有打开着的 PR。</p>
        ) : (
          <div className="rv-src-list">
            {pulls.map((p) => {
              const s = summaries[`${p.number}:single`];
              const fresh = s && s.head === p.head.sha ? s : null;
              return (
                <a key={p.number} className="rv-src" href={href(`review/pr/${p.number}`)}>
                  <span>
                    <span className="rv-src-title">
                      #{p.number} {p.title}
                    </span>
                    <span className="rv-src-sub">
                      {p.user ? `${p.user} · ` : ''}
                      {p.base.ref} ← {p.head.ref}
                      {p.draft ? ' · 草稿 PR' : ''}
                    </span>
                  </span>
                  <span className="rv-src-nums num">
                    <Nums cards={fresh ? fresh.cards : null} fps={fresh ? fresh.fps : []} marks={marks} />
                  </span>
                </a>
              );
            })}
          </div>
        )}
      </section>

      <section>
        <div className="rv-src-h">
          <h2>最近的版本</h2>
          <a className="small" href={href('versions')}>
            全部更新记录
          </a>
        </div>
        {versions === null ? (
          <p className="muted">正在读取……</p>
        ) : !versions.length ? (
          <p className="muted small">还没有更新。</p>
        ) : (
          <div className="rv-src-list">
            {versions.map((v) => (
              <a key={v.commit} className="rv-src" href={href(`version/${v.commit}`)}>
                <span>
                  <span className="rv-src-title">{v.title}</span>
                  <span className="rv-src-sub mono">
                    {v.short} · {v.date ? new Date(v.date).toLocaleDateString('zh-CN') : ''}
                  </span>
                </span>
                <span className="rv-src-nums num">
                  <Nums cards={v.cards} fps={v.fps} marks={marks} />
                </span>
              </a>
            ))}
          </div>
        )}
      </section>

      <section>
        <div className="rv-src-h">
          <h2>清单文件</h2>
        </div>
        <a className="rv-src" href={href('review/file')}>
          <span>
            <span className="rv-src-title">打开清单文件</span>
            <span className="rv-src-sub">
              还没推送的本地分支：用 <span className="mono">pnpm cli changes 甲 乙 --out 文件</span> 出一份，在这里打开
            </span>
          </span>
          <span className="rv-src-nums">
            <Icon name="download" size={16} />
          </span>
        </a>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- PR

/** 打开着的 PR（整个网站打开期间留着，切走再切回来不用重读）。 */
interface PrLoad {
  shown: PrShown | { error: string } | null;
  step: PrProgress | null;
  tell: Set<() => void>;
}
const loads = new Map<string, PrLoad>();

/** 测试用：当作网站刚打开。 */
export function resetPrPages(): void {
  loads.clear();
}

function loadPr(key: string, n: number, mode: 'single' | 'stack', reader: PrReader, run: PrRunner): PrLoad {
  const l: PrLoad = { shown: null, step: null, tell: new Set() };
  const set = (x: Partial<PrLoad>) => {
    Object.assign(l, x);
    l.tell.forEach((f) => f());
  };
  loads.set(key, l);
  openPr({ n, mode, reader, run, step: (step) => set({ step }), show: (shown) => set({ shown }) }).then(
    (x) => {
      // 没核对成的不留：切走再回来就再问一次
      if (!x) loads.delete(key);
      else saveSummary(n, { head: x.head, mode, cards: x.list.cards.length, fps: x.list.cards.map((c) => c.fp), ...(mode === 'single' ? { changed: changesOf(x.list) } : {}) });
    },
    (e: unknown) => {
      loads.delete(key);
      set({ shown: { error: e instanceof Error ? e.message : String(e) } });
    },
  );
  return l;
}

const clock = (at: number) => new Date(at).toLocaleString('zh-CN', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function PrPage({ n, reader: given, runner }: { n: number; reader?: PrReader; runner?: PrRunner }) {
  const route = useRoute();
  const mode = route.params.get('mode') === 'stack' ? 'stack' : 'single';
  const reader = usePrReader(given);
  const [state, setState] = useState<PrLoad['shown']>(null);
  const [step, setStep] = useState<PrProgress | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const key = `${n}:${mode}:${attempt}`;
    const l = loads.get(key) ?? loadPr(key, n, mode, reader, runner ?? workerRunner());
    const sync = () => {
      setState(l.shown);
      setStep(l.step);
    };
    sync();
    l.tell.add(sync);
    return () => void l.tell.delete(sync);
  }, [reader, n, mode, attempt, runner]);
  const setMode = (m: 'single' | 'stack') => navigate(href(`review/pr/${n}`, m === 'stack' ? { mode: 'stack' } : undefined));
  const shown = state && 'list' in state ? state : null;
  const list = shown?.list ?? null;
  const retry = () => setAttempt((x) => x + 1);
  return (
    <div className="page rv-page">
      <PageHead
        crumbs={[['概览', href('')], ['管理', href('admin')], ['审核', href('admin')], [`PR #${n}`, undefined]]}
        icon="branch"
        title={list ? list.source.title : `PR #${n}`}
        lead={
          list ? (
            <>
              {list.source.before.label} → {list.source.after.label}
              {list.source.url ? (
                <>
                  {' · '}
                  <a href={list.source.url} target="_blank" rel="noopener noreferrer">
                    在 GitHub 上看 <Icon name="external" size={12} />
                  </a>
                </>
              ) : null}
            </>
          ) : undefined
        }
      />
      <div className="rv-mode">
        <Seg
          label="和什么比"
          options={[
            { value: 'single', label: '只看这个 PR' },
            { value: 'stack', label: '连同下面的 PR 和现在的图比' },
          ]}
          value={mode}
          onChange={setMode}
        />
        <span className="muted small">{mode === 'single' ? '和它的合并基点比。' : '整摞一起审，每处改动标出最后是哪个 PR 动的；要多下载一些。'}</span>
        {shown && !shown.kept?.why ? (
          <span className="muted small" role="status">
            {shown.kept
              ? `先显示上次打开时（${clock(shown.kept.at)}）的内容，正在核对有没有新提交……`
              : `${shown.moved ? '上次打开以后这个 PR 有变化，已换成最新的。' : ''}读自${shown.via}；文件内容从 raw.githubusercontent.com 取，读过的不再下载。`}
          </span>
        ) : null}
      </div>
      {shown?.kept?.why ? (
        <div className="rv-alert is-note" role="alert">
          <span>{`没能核对有没有新提交：${shown.kept.why.replace(/[。.]$/, '')}。下面是上次打开时（${clock(shown.kept.at)}）的内容，可以照常标。`}</span>
          <div>
            <button type="button" className="btn btn-sm" onClick={retry}>
              重试
            </button>
          </div>
        </div>
      ) : null}
      {shown?.bottom ? (
        <p className="rv-alert is-note">这摞 PR 的最底下是分支 {shown.bottom}，它不是 main，也没有打开着的 PR：那一层的改动算在它上面那个 PR 头上。</p>
      ) : null}
      {list?.source.note ? (
        <details className="rv-fold">
          <summary>PR 说明</summary>
          <p className="rv-pre">{list.source.note}</p>
        </details>
      ) : null}
      {state === null ? (
        <div className="rv-progress-box" role="status" aria-live="polite">
          <span>{step?.text ?? '准备中……'}</span>
          {step && step.total ? <progress className="rv-track-bar" value={step.done} max={step.total} /> : <progress className="rv-track-bar" />}
          {step && step.total ? (
            <span className="muted small num">
              {step.done} / {step.total} 个文件
            </span>
          ) : null}
        </div>
      ) : 'error' in state ? (
        <Empty icon="alert" title="没能算出这个 PR 的改动">
          <p>{state.error}</p>
          <button type="button" className="btn btn-sm" onClick={retry}>
            重试
          </button>
        </Empty>
      ) : (
        <ReviewHost list={state.list} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- 清单文件

const FILE_CACHE = 'qidian-review-files-v1';
const FILE_KEY = 'https://file.qidian.invalid/current';

async function fileCache(): Promise<Cache | null> {
  try {
    return typeof caches === 'undefined' ? null : await caches.open(FILE_CACHE);
  } catch {
    return null;
  }
}

let fileMemory: { name: string; text: string } | null = null;

export function FilePage() {
  const [file, setFile] = useState<{ name: string; list: ChangeList } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const [kept, setKept] = useState(true);
  const input = useRef<HTMLInputElement>(null);
  const take = useCallback(async (name: string, text: string, keep: boolean) => {
    try {
      const list = parseChangeList(text);
      setFile({ name, list });
      setError(null);
      fileMemory = { name, text };
      if (keep) {
        const c = await fileCache();
        const ok = await c?.put(FILE_KEY, new Response(text, { headers: { 'x-name': encodeURIComponent(name) } })).then(
          () => true,
          () => false,
        );
        setKept(!!ok);
      }
    } catch (e) {
      setError(e instanceof ChangeListError ? e.message : `打不开这个文件：${(e as Error).message}`);
    }
  }, []);
  useEffect(() => {
    let alive = true;
    void (async () => {
      if (fileMemory) await take(fileMemory.name, fileMemory.text, false);
      else {
        const hit = await (await fileCache())?.match(FILE_KEY).catch(() => undefined);
        if (hit && alive) await take(decodeURIComponent(hit.headers.get('x-name') ?? '清单'), await hit.text(), false);
      }
      if (alive) setRestoring(false);
    })();
    return () => {
      alive = false;
    };
  }, [take]);
  const open = async (f: File | undefined) => {
    if (!f) return;
    await take(f.name, await f.text(), true);
  };
  const close = async () => {
    fileMemory = null;
    setFile(null);
    await (await fileCache())?.delete(FILE_KEY).catch(() => false);
    navigate(href('review/file'), { replace: true });
  };
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void open(e.dataTransfer.files[0]);
  };
  return (
    <div className="page rv-page">
      <PageHead
        crumbs={[['概览', href('')], ['管理', href('admin')], ['审核', href('admin')], ['清单文件', undefined]]}
        icon="list"
        title={file ? file.list.source.title || file.name : '打开清单文件'}
        lead={file ? `${file.name} · ${file.list.source.before.label} → ${file.list.source.after.label}` : '还没推送的本地分支：用命令行出一份修改清单，在这里逐条审。'}
        actions={
          file ? (
            <>
              <button type="button" className="btn btn-sm" onClick={() => input.current?.click()}>
                换一个文件
              </button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => void close()}>
                关掉
              </button>
            </>
          ) : null
        }
      />
      <input
        ref={input}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          void open(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      {error ? (
        <p className="rv-alert is-error" role="alert">
          {error}
        </p>
      ) : null}
      {file ? (
        <>
          {!kept ? <p className="rv-alert is-note">这台电脑的浏览器存不下这个文件：刷新以后要重新打开。</p> : null}
          <ReviewHost list={file.list} />
        </>
      ) : restoring ? (
        <p className="muted">正在读取……</p>
      ) : (
        <div
          className={`rv-file-drop${over ? ' is-over' : ''}`}
          role="button"
          tabIndex={0}
          onClick={() => input.current?.click()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              input.current?.click();
            }
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={drop}
        >
          <Icon name="download" size={22} />
          <strong>把清单文件拖到这里，或点这里选一个</strong>
          <span className="small">
            出清单：<span className="mono">pnpm cli changes git:main git:我的分支 --out 清单.json</span>（文件只在这台电脑上打开，不上传）
          </span>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- 地址

/** #/review/… 的页面。 */
export default function ReviewRoute({ path }: { path: readonly string[] }) {
  const [, kind, id] = path;
  if (kind === 'pr' && id && /^\d{1,7}$/.test(id)) return <PrPage n={Number(id)} />;
  if (kind === 'file') return <FilePage />;
  return (
    <div className="page">
      <PageHead crumbs={[['概览', href('')], ['管理', href('admin')], ['审核', undefined]]} icon="list" title="审核" />
      <Empty icon="info" title="没有这个来源">
        <a href={href('admin')}>回到管理页的审核列表</a>
      </Empty>
    </div>
  );
}

