/**
 * 版本的三处页面（公开）：
 * - 更新记录（#/versions）：每个版本的时间、提交说明、增删改的个数；第一次导入只列不比。
 * - 版本差异（#/version/<提交号>）：上面是改动的局部图（components/ChangeGraph.tsx，和管理页的草稿审阅同一个部件），
 *   下面是审核台（review/，和管理页的草稿、PR、清单文件同一个部件），一处改动一张卡，管理员能逐条标；
 *   卡片取这个版本的修改清单（构建网站时算好的 <提交号>.changes.json），老网站没有就由差异文件拼一份轻量的。
 *   ?focus=N5104 只画这个节点和一跳邻居，审核台把含有它的卡放在最前并标出来；
 *   ?from=<更早的提交号> 比较两个版本（合成中间每个版本的改动）。管理员在这里能「撤销这个版本」：生成一份反向的草稿，照常审阅发布。
 * - 节点的版本线（节点页里）：动过这个节点的版本。
 * 版本列表和每个版本的 diff 都是网站构建时由 git 历史算好的静态文件（src/lib/graph-edit.ts），用到才取。
 */
import { useEffect, useMemo, useState } from 'react';
import { useAdminClient } from '../admin/AdminGraph.tsx';
import { AdminError } from '../admin/client.ts';
import { ChangeGraph } from '../components/ChangeGraph.tsx';
import { PageHead } from '../components/Common.tsx';
import { Icon } from '../components/Icon.tsx';
import { useToast } from '../components/Toast.tsx';
import { Empty } from '../components/ui.tsx';
import { useComments } from '../comments/CommentsContext.tsx';
import { useData } from '../data/DataContext.tsx';
import { versionFile, VERSIONS_INDEX, type VersionDiffFile, type VersionEntry, type VersionsFile } from '../lib/graph-edit.ts';
import { changeRecs, contextFromRecords, mergeContexts, toChangeGraph } from '../lib/change-graph.ts';
import { composeRecords, countsText, nodeVersions, versionRecords, versionsBetween, type VersionKind, type VersionRecord } from '../lib/versions.ts';
import type { LightInput, LightRecord } from '../review/light.ts';
import { ReviewDeskLazy } from '../review/lazy.tsx';
import { versionChangesFile } from '../lib/review-paths.ts';
import { steady } from '../lib/steady.ts';
import { href, navigate, useRoute } from '../router.ts';
import { siteAddress } from './AgentPage.tsx';

let indexCache: Promise<VersionsFile | null> | null = null;
const diffCache = new Map<string, Promise<VersionDiffFile | null>>();

/** 版本列表（整个网站打开期间取一次）。取不到（老网站没有这个文件）就当没有版本。 */
export function loadVersions(fetcher: typeof fetch = steady, site = siteAddress()): Promise<VersionsFile | null> {
  indexCache ??= fetcher(`${site}${VERSIONS_INDEX}`)
    .then((r) => (r.ok ? (r.json() as Promise<VersionsFile>) : null))
    .catch(() => {
      indexCache = null;
      return null;
    });
  return indexCache;
}

export function loadVersionDiff(commit: string, fetcher: typeof fetch = steady, site = siteAddress()): Promise<VersionDiffFile | null> {
  let p = diffCache.get(commit);
  if (!p) {
    p = fetcher(`${site}${versionFile(commit)}`)
      .then((r) => (r.ok ? (r.json() as Promise<VersionDiffFile>) : null))
      .catch(() => {
        diffCache.delete(commit);
        return null;
      });
    diffCache.set(commit, p);
  }
  return p;
}

const changesCache = new Map<string, Promise<unknown>>();

/** 这个版本的修改清单（没查过的 JSON；老网站没有这个文件就是 null）。 */
export function loadVersionChanges(commit: string, fetcher: typeof fetch = steady, site = siteAddress()): Promise<unknown> {
  let p = changesCache.get(commit);
  if (!p) {
    p = fetcher(`${site}${versionChangesFile(commit)}`)
      .then((r) => (r.ok ? (r.json() as Promise<unknown>) : null))
      .catch(() => {
        changesCache.delete(commit);
        return null;
      });
    changesCache.set(commit, p);
  }
  return p;
}

/** 测试用：清掉缓存。 */
export function resetVersionCache(): void {
  indexCache = null;
  diffCache.clear();
  changesCache.clear();
}

function useVersions(): VersionsFile | null | 'loading' {
  const [v, setV] = useState<VersionsFile | null | 'loading'>('loading');
  useEffect(() => {
    let alive = true;
    void loadVersions().then((x) => alive && setV(x));
    return () => {
      alive = false;
    };
  }, []);
  return v;
}

const day = (iso: string) => (iso ? new Date(iso).toLocaleString('zh-CN', { hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '');

export function VersionsPage() {
  const v = useVersions();
  const list = v && v !== 'loading' ? v.versions : [];
  const changes = list.filter((x) => !x.initial);
  return (
    <div className="page versions-page">
      <PageHead crumbs={[['概览', href('')], ['更新记录', undefined]]} icon="timeline" title="更新记录" lead="图谱数据的每一次更新：什么时候、改了什么。点开一个版本看每条记录的改前改后。" />
      {v === 'loading' ? (
        <p className="muted">正在读取……</p>
      ) : !changes.length ? (
        <Empty icon="info" title="还没有更新">
          {list.length ? `目前的数据是 ${day(list.at(-1)!.date)} 第一次导入的版本，之后还没有改过。以后每次更新都会列在这里。` : '以后每次更新都会列在这里。'}
        </Empty>
      ) : null}
      {list.length ? (
        <ol className="plain version-list">
          {list.map((x) => (
            <li key={x.commit} className={`card version-item${x.initial ? ' is-initial' : ''}`}>
              <div className="version-head">
                <span className="mono">{x.short}</span>
                <span className="muted small">{day(x.date)}</span>
              </div>
              {x.initial ? (
                <p className="version-title">第一次导入：整张图从这里开始</p>
              ) : (
                <>
                  <p className="version-title">
                    <a href={href(`version/${x.commit}`)}>{x.title}</a>
                  </p>
                  {x.body ? <p className="version-body">{x.body}</p> : null}
                  <p className="muted small">{countsText(x.counts)}</p>
                </>
              )}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

const KIND: Record<VersionKind, LightRecord['kind']> = { nodes: 'node', edges: 'edge', endings: 'ending' };

/** 按记录列的改前改后 → 轻量清单的输入（老的差异文件、几个版本合成的比较）。 */
function lightInput(records: readonly VersionRecord[], files: readonly VersionDiffFile[], entry: VersionEntry, from: string): LightInput {
  const first = files[0];
  return {
    records: records.map((r) => ({ kind: KIND[r.kind], id: r.id, name: r.name, state: r.state, fields: r.fields, ...(r.from ? { from: r.from } : {}), ...(r.to ? { to: r.to } : {}), ...(r.mergedInto ? { mergedInto: r.mergedInto } : {}) })),
    tombstones: files.flatMap((f) => f.tombstones?.added ?? []),
    context: mergeContexts(files.map((f) => f.graph ?? contextFromRecords(changeRecs(versionRecords(f)), f.names, f.ends ?? {}))),
    // files 是从早到晚：同一个编号取最晚的名字。
    names: Object.assign({}, ...files.map((f) => f.names)) as Record<string, string>,
    ends: Object.assign({}, ...files.map((f) => f.ends ?? {})) as Record<string, [string, string, string]>,
    source: {
      kind: 'version',
      ref: from ? `${from}..${entry.commit}` : entry.commit,
      title: from ? `${from.slice(0, 7)} → ${entry.short}` : entry.title,
      ...(!from && entry.body ? { note: entry.body } : {}),
      before: { label: from ? from.slice(0, 7) : '上一版', ...(first?.parent ? { commit: first.parent } : {}) },
      after: { label: entry.short, commit: entry.commit },
    },
  };
}

export function VersionPage({ commit }: { commit: string }) {
  const route = useRoute();
  const focus = route.params.get('focus') ?? '';
  // 可以标出几个编号（逗号隔开；评论回复里的差异页链接就是这样）。
  const focusIds = useMemo(() => new Set(focus.split(',').map((x) => x.trim()).filter(Boolean)), [focus]);
  const from = route.params.get('from') ?? '';
  const v = useVersions();
  const { model } = useData();
  const { session } = useComments();
  const admin = useAdminClient();
  const toast = useToast();
  const [files, setFiles] = useState<VersionDiffFile[] | null | 'failed'>(null);
  // 这个版本的修改清单：undefined 还在取，null 老网站没有（用差异文件拼）。比较几个版本时不取。
  const [changes, setChanges] = useState<unknown>(undefined);
  const list = v && v !== 'loading' ? v.versions : [];
  const entry = list.find((x) => x.commit === commit || x.short === commit);
  const range = useMemo(() => (entry ? versionsBetween(list, from, entry.commit) : []), [list, from, entry]);
  useEffect(() => {
    if (!range.length) return;
    let alive = true;
    setFiles(null);
    void Promise.all(range.map((x) => loadVersionDiff(x.commit))).then((all) => alive && setFiles(all.every(Boolean) ? (all as VersionDiffFile[]) : 'failed'));
    return () => {
      alive = false;
    };
  }, [range]);
  useEffect(() => {
    if (!entry || entry.initial || from) return setChanges(null);
    let alive = true;
    setChanges(undefined);
    void loadVersionChanges(entry.commit).then((x) => alive && setChanges(x));
    return () => {
      alive = false;
    };
  }, [entry, from]);
  const labels = useMemo(() => {
    const f = model.bundle.fields;
    const of = (xs: { key: string; label: string }[]) => Object.fromEntries(xs.map((x) => [x.key, x.label]));
    return { nodes: of(f.node), edges: of(f.edge), endings: { name: '名称', family: '家族', nodes: '终点节点' } };
  }, [model]);
  const records = useMemo(() => (!files || files === 'failed' ? [] : composeRecords(files, labels)), [files, labels]);
  // 局部图：每个版本的 diff 文件里带着画图要的上下文（老文件没有就用改动的记录拼一份）。
  const graph = useMemo(() => {
    if (!files || files === 'failed') return null;
    const ctx = mergeContexts(files.map((f) => f.graph ?? contextFromRecords(changeRecs(versionRecords(f)), f.names, f.ends ?? {})));
    return toChangeGraph(changeRecs(records), ctx);
  }, [files, records]);
  // 清单取不到、或者读不出来时用的轻量清单（拼的工作在审核台那块代码里，用到才做）。
  const light = useMemo(() => (entry && files && files !== 'failed' ? lightInput(records, files, entry, from) : null), [entry, files, records, from]);

  // 登录的管理员在这里能回应「这个版本动过、还待处理的评论」（PR 并入和直接推的改动，没有草稿替它回应）。
  const respond = useMemo(() => (entry ? { commit: entry.commit, short: entry.short, date: entry.date, message: `${entry.title}\n${entry.body ?? ''}` } : undefined), [entry]);

  if (v === 'loading') return <div className="page"><p className="muted">正在读取……</p></div>;
  if (!entry && /^[0-9a-f]{40}$/.test(commit)) {
    // 完整的提交号但列表里还没有：多半是刚发布、网站还没重新发布完（评论回复里的链接发布后马上就能点）。
    return (
      <div className="page">
        <PageHead crumbs={[['概览', href('')], ['更新记录', href('versions')], [commit.slice(0, 7), undefined]]} icon="timeline" title="这一版刚发布" />
        <Empty icon="info" title="这一版刚发布，网站几分钟后更新，请稍后刷新">
          <button type="button" className="btn btn-sm" onClick={() => location.reload()}>
            刷新
          </button>{' '}
          <a href={href('versions')}>看更新记录</a>
        </Empty>
      </div>
    );
  }
  if (!entry) {
    return (
      <div className="page">
        <PageHead crumbs={[['概览', href('')], ['更新记录', href('versions')], ['版本', undefined]]} icon="timeline" title="找不到这个版本" />
        <Empty icon="info" title="更新记录里没有这个版本">
          <a href={href('versions')}>回到更新记录</a>
        </Empty>
      </div>
    );
  }
  const earlier = list.slice(list.indexOf(entry) + 1);
  const revert = async () => {
    if (!admin.client) return;
    if (!confirm(`撤销版本 ${entry.short}？会生成一份反向的草稿（那次新加的删掉、删掉的放回、改过的改回去），审阅后再发布。`)) return;
    try {
      await admin.client.revert(entry.commit);
      toast('已生成反向的草稿，去审阅。');
      navigate(href('admin', { tab: 'draft' }));
    } catch (e) {
      toast(e instanceof AdminError ? e.message : '没能生成草稿。', 'warn');
    }
  };
  const title = from ? `${from.slice(0, 7)} → ${entry.short}` : entry.initial ? '第一次导入' : entry.title;
  return (
    <div className="page version-page">
      <PageHead
        crumbs={[['概览', href('')], ['更新记录', href('versions')], [entry.short, undefined]]}
        icon="timeline"
        title={title}
        lead={from ? `合成了 ${range.length} 个版本的改动：同一条记录取最早的改前、最晚的改后。` : `${day(entry.date)} · ${countsText(entry.counts)}`}
        actions={
          session?.isAdmin && (!entry.initial || from) ? (
            <>
              {/* 图在上面、又高：管理员点一下就到下面标记的地方 */}
              <button type="button" className="btn btn-sm" onClick={() => document.querySelector('.rv-desk')?.scrollIntoView({ block: 'start' })}>
                <Icon name="chevron-down" size={14} /> 去逐条标记
              </button>
              {admin.client && !from ? (
                <button type="button" className="btn btn-sm" onClick={() => void revert()}>
                  <Icon name="rewind" size={14} /> 撤销这个版本
                </button>
              ) : null}
            </>
          ) : null
        }
      />
      {!from && entry.body ? <p className="version-body card">{entry.body}</p> : null}
      {earlier.length ? (
        <label className="version-compare">
          <span>和更早的版本比：</span>
          <select
            className="input input-sm"
            value={from}
            onChange={(e) => navigate(href(`version/${entry.commit}`, { ...(e.target.value ? { from: e.target.value } : {}), ...(focus ? { focus } : {}) }))}
          >
            <option value="">只看这一个版本</option>
            {earlier.map((x) => (
              <option key={x.commit} value={x.commit}>
                {x.short} {x.initial ? '第一次导入' : x.title.slice(0, 40)}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {focus ? (
        <p className="muted small">
          标出了 <span className="mono">{[...focusIds].slice(0, 12).join('、')}{focusIds.size > 12 ? ` 等 ${focusIds.size} 个` : ''}</span> 和连着它们的线。<a href={href(`version/${entry.commit}`, from ? { from } : undefined)}>不标</a>
        </p>
      ) : null}
      {entry.initial && !from ? (
        <Empty icon="info" title="第一次导入不列改动">整张图从这一版开始。</Empty>
      ) : files === 'failed' ? (
        <Empty icon="info" title="这个版本的改动记录取不到">网站可能还在重新发布，过几分钟再来。</Empty>
      ) : files === null || changes === undefined ? (
        <p className="muted">正在读取改动……</p>
      ) : !records.length && !changes ? (
        <Empty icon="info" title="没有图的改动" />
      ) : (
        <>
          {graph && records.length ? <ChangeGraph graph={graph} focus={focusIds} /> : null}
          <ReviewDeskLazy raw={changes ?? undefined} light={light} focus={focusIds} {...(from ? {} : { respond })} />
        </>
      )}
    </div>
  );
}

/** 节点页里的版本线：动过这个节点的版本。没有就一句话。 */
export function NodeVersionLine({ id }: { id: string }) {
  const v = useVersions();
  if (v === 'loading' || !v) return null;
  const hits = nodeVersions(v.versions, id);
  return (
    <section className="node-versions" aria-labelledby="ver-h">
      <h2 id="ver-h">版本线</h2>
      {hits.length ? (
        <ol className="plain version-line">
          {hits.map((x: VersionEntry) => (
            <li key={x.commit}>
              <a href={href(`version/${x.commit}`, { focus: id })}>
                <span className="mono">{x.short}</span> {x.title}
              </a>
              <span className="muted small"> · {day(x.date)}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="muted small">
          第一次导入以来没有改过。<a href={href('versions')}>全部更新记录</a>
        </p>
      )}
    </section>
  );
}
