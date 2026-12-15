/**
 * 把图谱数据交给页面：载入时的提示、出错时的重试，以及几个取数据的钩子。取和解码在 lib/source.ts。
 */
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { DetailShard, IndexBundle } from '../lib/bundle.ts';
import type { History } from '../lib/history.ts';
import { buildSearchIndex } from '../lib/search.ts';
import { makeDataValue, type DataSource, type DataValue } from '../lib/source.ts';

// 取数据、解码的部分在 lib/source.ts（不依赖 React，MCP 服务也用），这里原样转出，原来的引用不用改。
export { fetchSource, makeDataValue, type DataSource, type DataValue } from '../lib/source.ts';

const DataContext = createContext<DataValue | null>(null);

export function useData(): DataValue {
  const v = useContext(DataContext);
  if (!v) throw new Error('useData 要在 DataProvider 里用');
  return v;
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
