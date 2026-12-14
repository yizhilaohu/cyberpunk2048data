/**
 * 数据的取用：先取首屏索引（index.json），到手就能用；搜索用的达成标准（search.json）在后台接着取；
 * 节点详情按分片在打开节点时才取，取过的留在内存里。
 */
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { BUNDLE_FORMAT, type DetailShard, type HistoryBundle, type IndexBundle, type SearchBundle } from '../lib/bundle.ts';
import { makeHistory, type History } from '../lib/history.ts';
import { buildModel, type GraphModel } from '../lib/model.ts';
import { buildSearchIndex, type SearchIndex } from '../lib/search.ts';
import { shardFileName, shardOf } from '../lib/shard.ts';

export interface DataSource {
  index(): Promise<IndexBundle>;
  search(hash: string): Promise<SearchBundle>;
  shard(n: number, hash: string): Promise<DetailShard>;
  /** 评论用的指纹和墓碑（history.json）；没有这个文件的数据源不给。 */
  history?(hash: string): Promise<HistoryBundle>;
}

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`${url} 返回 ${res.status}`);
  return (await res.json()) as T;
}

/**
 * 从网站自己的 data/ 目录取。index.json 每次向服务器确认是否有新版（没变时只回 304）；
 * 其余文件名不变，用 ?v=散列 让缓存跟着数据走。
 * 网站刚更新时浏览器可能还拿着旧格式的 index.json：格式号对不上就绕过缓存再取一次，还对不上才报错。
 */
export function fetchSource(base: string): DataSource {
  const root = `${base.endsWith('/') ? base : `${base}/`}data/`;
  return {
    index: async () => {
      const b = await getJson<IndexBundle>(`${root}index.json`, { cache: 'no-cache' });
      if (b.format === BUNDLE_FORMAT) return b;
      const again = await getJson<IndexBundle>(`${root}index.json`, { cache: 'reload' });
      if (again.format !== BUNDLE_FORMAT) throw new Error(`数据是第 ${again.format} 版格式，网站要第 ${BUNDLE_FORMAT} 版`);
      return again;
    },
    search: (hash) => getJson<SearchBundle>(`${root}search.json?v=${hash}`),
    shard: (n, hash) => getJson<DetailShard>(`${root}${shardFileName(n)}?v=${hash}`),
    history: (hash) => getJson<HistoryBundle>(`${root}history.json?v=${hash}`),
  };
}

export interface DataValue {
  model: GraphModel;
  /** 达成标准，取到之前为 null。 */
  criteria: string[] | null;
  searchIndex: SearchIndex;
  /** 取某个节点所在的详情分片（同一分片只取一次）。 */
  shardFor(nodeId: string): Promise<DetailShard>;
  /** 已经取到的分片，用来同步读，避免闪一下「正在载入」。 */
  shardIfLoaded(nodeId: string): DetailShard | undefined;
  /** 对象现状（指纹、墓碑）：只取一次；取不到时给一个什么都不知道的。 */
  history(): Promise<History>;
  historyIfLoaded(): History | undefined;
}

const DataContext = createContext<DataValue | null>(null);

export function useData(): DataValue {
  const v = useContext(DataContext);
  if (!v) throw new Error('useData 要在 DataProvider 里用');
  return v;
}

export function makeDataValue(bundle: IndexBundle, criteria: string[] | null, source: DataSource): DataValue {
  const model = buildModel(bundle);
  const pending = new Map<number, Promise<DetailShard>>();
  const loaded = new Map<number, DetailShard>();
  let hist: Promise<History> | null = null;
  let histLoaded: History | undefined;
  return {
    model,
    criteria,
    searchIndex: buildSearchIndex(bundle.nodes.id, bundle.nodes.name, criteria),
    shardFor(nodeId) {
      const n = shardOf(nodeId, bundle.shards);
      let p = pending.get(n);
      if (!p) {
        p = source.shard(n, bundle.hash).then((s) => {
          loaded.set(n, s);
          return s;
        });
        p.catch(() => pending.delete(n));
        pending.set(n, p);
      }
      return p;
    },
    shardIfLoaded(nodeId) {
      return loaded.get(shardOf(nodeId, bundle.shards));
    },
    history() {
      if (!hist) {
        const p: Promise<HistoryBundle | null> = source.history ? source.history(bundle.hash) : Promise.resolve(null);
        hist = p.then(
          (h) => (histLoaded = makeHistory(model, h)),
          () => {
            hist = null; // 下次再试
            return makeHistory(model, null);
          },
        );
      }
      return hist;
    },
    historyIfLoaded: () => histLoaded,
  };
}

/** 测试和预渲染用：直接给数据。 */
export function StaticDataProvider({ value, children }: { value: DataValue; children: ReactNode }) {
  return <DataContext.Provider value={value}>{children}</DataContext.Provider>;
}

type LoadState = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; bundle: IndexBundle };

export function DataProvider({ source, children }: { source: DataSource; children: ReactNode }) {
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [criteria, setCriteria] = useState<string[] | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setState({ kind: 'loading' });
    source
      .index()
      .then((bundle) => {
        if (!alive) return;
        setState({ kind: 'ready', bundle });
        // 首屏之后在后台取达成标准，取不到也不影响按名字和编号搜。
        source.search(bundle.hash).then(
          (s) => {
            if (alive && s.criteria.length === bundle.nodes.id.length) setCriteria(s.criteria);
          },
          () => undefined,
        );
      })
      .catch((e: unknown) => {
        if (alive) setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
      });
    return () => {
      alive = false;
    };
  }, [source, attempt]);

  const base = useMemo(() => (state.kind === 'ready' ? makeDataValue(state.bundle, null, source) : null), [state, source]);
  const value = useMemo<DataValue | null>(() => {
    if (!base) return null;
    if (!criteria) return base;
    return { ...base, criteria, searchIndex: buildSearchIndex(base.model.bundle.nodes.id, base.model.bundle.nodes.name, criteria) };
  }, [base, criteria]);

  if (state.kind === 'loading') {
    return (
      <div className="loading-screen" role="status">
        <div className="loading-card">
          <span className="loading-bar" aria-hidden="true">
            <span />
          </span>
          <p>正在载入图谱数据……</p>
        </div>
      </div>
    );
  }
  if (state.kind === 'error' || !value) {
    return (
      <div className="loading-screen" role="alert">
        <div className="loading-card">
          <p className="loading-title">图谱数据没能载入</p>
          <p className="loading-detail">
            {state.kind === 'error' ? state.message : '未知原因'}。可能是网络断了，或者网站正在更新，稍等片刻再试。
          </p>
          <button type="button" className="btn btn-primary" onClick={() => setAttempt((a) => a + 1)}>
            再试一次
          </button>
        </div>
      </div>
    );
  }
  return <DataContext.Provider value={value}>{children}</DataContext.Provider>;
}

export type ShardState = { status: 'loading' } | { status: 'error' } | { status: 'ready'; shard: DetailShard };

/** 某个节点的详情分片。 */
export function useShard(nodeId: string | undefined): ShardState {
  const data = useData();
  const initial = nodeId ? data.shardIfLoaded(nodeId) : undefined;
  const [state, setState] = useState<ShardState>(initial ? { status: 'ready', shard: initial } : { status: 'loading' });
  useEffect(() => {
    if (!nodeId) return;
    const now = data.shardIfLoaded(nodeId);
    if (now) {
      setState({ status: 'ready', shard: now });
      return;
    }
    let alive = true;
    setState({ status: 'loading' });
    data.shardFor(nodeId).then(
      (shard) => alive && setState({ status: 'ready', shard }),
      () => alive && setState({ status: 'error' }),
    );
    return () => {
      alive = false;
    };
  }, [nodeId, data]);
  return state;
}

/** 对象现状（指纹、墓碑）：第一次用到时才去取，取到之前是 null。 */
export function useHistory(): History | null {
  const data = useData();
  const [h, setH] = useState<History | null>(() => data.historyIfLoaded() ?? null);
  useEffect(() => {
    if (h) return;
    let alive = true;
    void data.history().then((x) => alive && setH(x));
    return () => {
      alive = false;
    };
  }, [data, h]);
  return h;
}
