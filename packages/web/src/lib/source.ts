/**
 * 图谱数据的取用和解码（不依赖 React）：网页（data/DataContext.tsx）和 MCP 服务共用这一份。
 * 先取首屏索引（index.json），到手就能用；搜索用的达成标准（search.json）在后台接着取；
 * 节点详情按分片在要用时才取，取过的留在内存里；评论用的对象现状（history.json）第一次用到时才取。
 */
import { BUNDLE_FORMAT, type DetailShard, type HistoryBundle, type IndexBundle, type SearchBundle } from './bundle.ts';
import { makeHistory, type History } from './history.ts';
import { buildModel, type GraphModel } from './model.ts';
import { buildSearchIndex, type SearchIndex } from './search.ts';
import { shardFileName, shardOf } from './shard.ts';

export interface DataSource {
  index(): Promise<IndexBundle>;
  search(hash: string): Promise<SearchBundle>;
  shard(n: number, hash: string): Promise<DetailShard>;
  /** 评论用的指纹和墓碑（history.json）；没有这个文件的数据源不给。 */
  history?(hash: string): Promise<HistoryBundle>;
}

async function getJson<T>(get: typeof fetch, url: string, init?: RequestInit): Promise<T> {
  const res = await get(url, init);
  if (!res.ok) throw new Error(`${url} 返回 ${res.status}`);
  return (await res.json()) as T;
}

/**
 * 从网站自己的 data/ 目录取。index.json 每次向服务器确认是否有新版（没变时只回 304）；
 * 其余文件名不变，用 ?v=散列 让缓存跟着数据走。
 * 网站刚更新时浏览器可能还拿着旧格式的 index.json：格式号对不上就绕过缓存再取一次，还对不上才报错。
 * get：换掉网络请求（MCP 服务在 Node 里用自己的，带超时和按数据版本的缓存）。
 */
export function fetchSource(base: string, get: typeof fetch = (input, init) => fetch(input, init)): DataSource {
  const root = `${base.endsWith('/') ? base : `${base}/`}data/`;
  return {
    index: async () => {
      const b = await getJson<IndexBundle>(get, `${root}index.json`, { cache: 'no-cache' });
      if (b.format === BUNDLE_FORMAT) return b;
      const again = await getJson<IndexBundle>(get, `${root}index.json`, { cache: 'reload' });
      if (again.format !== BUNDLE_FORMAT) throw new Error(`数据是第 ${again.format} 版格式，网站要第 ${BUNDLE_FORMAT} 版`);
      return again;
    },
    search: (hash) => getJson<SearchBundle>(get, `${root}search.json?v=${hash}`),
    shard: (n, hash) => getJson<DetailShard>(get, `${root}${shardFileName(n)}?v=${hash}`),
    history: (hash) => getJson<HistoryBundle>(get, `${root}history.json?v=${hash}`),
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
