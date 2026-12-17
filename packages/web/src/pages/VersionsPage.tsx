/**
 * 版本的三处页面（公开）：
 * - 更新记录（#/versions）：每个版本的时间、提交说明、增删改的个数；第一次导入只列不比。
 * - 版本差异（#/version/<提交号>）：上面是改动的局部图（components/ChangeGraph.tsx，和管理页的草稿审阅同一个部件），
 *   下面按记录列改前改后；?focus=N5104 只画这个节点和一跳邻居，列表里把它放在最前并标出来；
 *   ?from=<更早的提交号> 比较两个版本（合成中间每个版本的改动）。管理员在这里能「撤销这个版本」：生成一份反向的草稿，照常审阅发布。
 * - 节点的版本线（节点页里）：动过这个节点的版本。
 * 版本列表和每个版本的 diff 都是网站构建时由 git 历史算好的静态文件（src/lib/graph-edit.ts），用到才取。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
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
import { href, navigate, nodeHref, useRoute } from '../router.ts';
import { siteAddress } from './AgentPage.tsx';

let indexCache: Promise<VersionsFile | null> | null = null;
const diffCache = new Map<string, Promise<VersionDiffFile | null>>();

/** 版本列表（整个网站打开期间取一次）。取不到（老网站没有这个文件）就当没有版本。 */
export function loadVersions(fetcher: typeof fetch = fetch, site = siteAddress()): Promise<VersionsFile | null> {
  indexCache ??= fetcher(`${site}${VERSIONS_INDEX}`)
    .then((r) => (r.ok ? (r.json() as Promise<VersionsFile>) : null))
    .catch(() => {
      indexCache = null;
      return null;
    });
  return indexCache;
}

export function loadVersionDiff(commit: string, fetcher: typeof fetch = fetch, site = siteAddress()): Promise<VersionDiffFile | null> {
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

/** 测试用：清掉缓存。 */
export function resetVersionCache(): void {
  indexCache = null;
  diffCache.clear();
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

const KIND_TEXT: Record<VersionKind, string> = { nodes: '节点', edges: '连线', endings: '终局' };
const STATE_TEXT = { added: '新加', removed: '删除', modified: '修改' } as const;

function show(v: unknown): string {
  if (v === null || v === undefined || v === '') return '（空）';
  if (Array.isArray(v)) return v.length ? v.join('、') : '（空）';
  return String(v);
}

function VersionRecordCard({ r, focus, first = false }: { r: VersionRecord; focus: boolean; first?: boolean }) {
  const { model } = useData();
  const live = r.kind === 'nodes' && model.indexOf.has(r.id);
  return (
    <li className={`draft-rec is-${r.state}${focus ? ' is-focus' : ''}`} id={focus && first ? 'focus' : undefined}>
      <div className="draft-rec-head">
        <span className={`draft-tag is-${r.mergedInto ? 'merged' : r.state}`}>{r.mergedInto ? '合并' : STATE_TEXT[r.state]}</span>
        <span className="muted small">{KIND_TEXT[r.kind]}</span>
        <span className="mono">{r.id}</span>
        {live ? <a href={nodeHref(r.id)}>{r.name}</a> : <span>{r.name}</span>}
        {r.mergedInto ? (
          <span className="muted small">
            → 并进 <a href={nodeHref(r.mergedInto)} className="mono">{r.mergedInto}</a>
          </span>
        ) : null}
      </div>
      {r.state === 'modified' ? (
        <table className="draft-fields">
          <thead>
            <tr>
              <th>字段</th>
              <th>改前</th>
              <th>改后</th>
            </tr>
          </thead>
          <tbody>
            {r.fields.map((f) => (
              <tr key={f.key}>
                <th scope="row">{f.label}</th>
                <td className="draft-before">{show(f.before)}</td>
                <td className="draft-after">{show(f.after)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <dl className="draft-all">
          {r.fields.map((f) => (
            <div key={f.key}>
              <dt>{f.label}</dt>
              <dd>{show(r.state === 'added' ? f.after : f.before)}</dd>
            </div>
          ))}
        </dl>
      )}
    </li>
  );
}

export function VersionPage({ commit }: { commit: string }) {
  const route = useRoute();
  const focus = route.params.get('focus') ?? '';
  // 可以标出几个编号（逗号隔开；评论回复里的差异页链接就是这样）。
  const focusIds = useMemo(() => new Set(focus.split(',').map((x) => x.trim()).filter(Boolean)), [focus]);
  const touches = useCallback((r: VersionRecord) => focusIds.has(r.id) || (!!r.from && focusIds.has(r.from)) || (!!r.to && focusIds.has(r.to)) || (!!r.mergedInto && focusIds.has(r.mergedInto)), [focusIds]);
  const from = route.params.get('from') ?? '';
  const v = useVersions();
  const { model } = useData();
  const { session } = useComments();
  const admin = useAdminClient();
  const toast = useToast();
  const [files, setFiles] = useState<VersionDiffFile[] | null | 'failed'>(null);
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
  const labels = useMemo(() => {
    const f = model.bundle.fields;
    const of = (xs: { key: string; label: string }[]) => Object.fromEntries(xs.map((x) => [x.key, x.label]));
    return { nodes: of(f.node), edges: of(f.edge), endings: { name: '名称', family: '家族', nodes: '终点节点' } };
  }, [model]);
  const records = useMemo(() => {
    if (!files || files === 'failed') return [];
    const all = composeRecords(files, labels);
    if (!focusIds.size) return all;
    return [...all.filter(touches), ...all.filter((r) => !touches(r))];
  }, [files, labels, focusIds, touches]);
  // 局部图：每个版本的 diff 文件里带着画图要的上下文（老文件没有就用改动的记录拼一份）。
  const graph = useMemo(() => {
    if (!files || files === 'failed') return null;
    const ctx = mergeContexts(files.map((f) => f.graph ?? contextFromRecords(changeRecs(versionRecords(f)), f.names, f.ends ?? {})));
    return toChangeGraph(changeRecs(records), ctx);
  }, [files, records]);
  useEffect(() => {
    if (focus && records.length) document.getElementById('focus')?.scrollIntoView?.({ block: 'center' });
  }, [focus, records]);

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
          session?.isAdmin && admin.client && !entry.initial && !from ? (
            <button type="button" className="btn btn-sm" onClick={() => void revert()}>
              <Icon name="rewind" size={14} /> 撤销这个版本
            </button>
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
      ) : files === null ? (
        <p className="muted">正在读取改动……</p>
      ) : !records.length ? (
        <Empty icon="info" title="没有图的改动" />
      ) : (
        <>
          {graph ? <ChangeGraph graph={graph} focus={focusIds} /> : null}
          <ul className="plain draft-recs">
          {records.map((r, i) => (
            <VersionRecordCard key={`${r.kind}:${r.id}`} r={r} focus={touches(r)} first={i === 0} />
          ))}
          </ul>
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
