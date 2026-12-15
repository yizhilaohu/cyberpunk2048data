/**
 * 图谱数据：读网站已经发布的数据文件（和网页读的是同一批），取和解码用网页的同一份实现（lib/source.ts）。
 * 按数据版本缓存：解码好的图留在内存里；每过一阵（默认 10 分钟）问一次 index.json 变了没有（带 ETag，没变只回 304），
 * 散列没变就接着用，变了才重新解码。问的时候网络断了，接着用手里的旧数据。
 */
import { fetchSource, makeDataValue, type DataSource, type DataValue } from '@cyberpunk2048data/web/lib/source.ts';
import { buildSearchIndex, type SearchIndex } from '@cyberpunk2048data/web/lib/search.ts';
import { parseSiteFile, SITE_FILE, type SiteFile } from '@cyberpunk2048data/web/lib/site.ts';
import type { History } from '@cyberpunk2048data/web/lib/history.ts';
import { log } from './log.ts';

export interface Loaded {
  value: DataValue;
  site: SiteFile;
  history: History;
  /** 数据版本：提交短编号，取不到时是「本地」这类显示用的字样。 */
  version: string;
}

export const REFRESH_MS = 10 * 60_000;

export class GraphData {
  private current: (Loaded & { at: number; source: DataSource }) | null = null;
  private pending: Promise<Loaded> | null = null;
  private search: { hash: string; index: Promise<SearchIndex> } | null = null;

  constructor(
    private readonly site: string,
    private readonly get: typeof fetch,
    private readonly now: () => number = () => Date.now(),
    /** 读不读网站的 site.json（远程接入点不读：评论服务的地址用它运行环境里自带的）。 */
    private readonly readSite: boolean = true,
  ) {}

  load(): Promise<Loaded> {
    if (this.current && this.now() - this.current.at < REFRESH_MS) return Promise.resolve(this.current);
    if (!this.pending) {
      this.pending = this.refresh().finally(() => {
        this.pending = null;
      });
    }
    return this.pending;
  }

  private async refresh(): Promise<Loaded> {
    const source = fetchSource(this.site, this.get);
    let bundle;
    let site: SiteFile;
    try {
      [bundle, site] = await Promise.all([source.index(), this.siteFile()]);
    } catch (e) {
      if (this.current) {
        log('取新数据失败，接着用手里的数据：', (e as Error).message);
        this.current.at = this.now();
        return this.current;
      }
      throw new Error(`连不上网站（${this.site}），图谱数据没能取到。内地网络可能需要开启代理后再试。（${(e as Error).message}）`);
    }
    if (this.current && this.current.value.model.bundle.hash === bundle.hash) {
      this.current = { ...this.current, site, at: this.now() };
      return this.current;
    }
    const value = makeDataValue(bundle, null, source);
    const history = await value.history();
    const v = bundle.version;
    this.current = { value, site, history, version: v.commit || v.label, at: this.now(), source };
    log(`图谱数据已载入：${v.label}，节点 ${bundle.nodes.id.length} 个，连线 ${bundle.edges.id.length} 条。`);
    return this.current;
  }

  private async siteFile(): Promise<SiteFile> {
    if (!this.readSite) return parseSiteFile(null);
    const res = await this.get(`${this.site}${SITE_FILE}`);
    // 还没有这个文件的老网站：评论当作没开，读的功能照常。
    if (res.status === 404) return parseSiteFile(null);
    if (!res.ok) throw new Error(`${SITE_FILE} 返回 ${res.status}`);
    return parseSiteFile(await res.json());
  }

  /** 搜索用的索引：第一次用时取达成标准（search.json），同一个数据版本只取一次；取不到就只搜名字和编号。 */
  searchIndex(l: Loaded): Promise<SearchIndex> {
    const b = l.value.model.bundle;
    if (this.search?.hash !== b.hash) {
      const src = this.current?.source ?? fetchSource(this.site, this.get);
      const index = src.search(b.hash).then(
        (s) => (s.criteria.length === b.nodes.id.length ? buildSearchIndex(b.nodes.id, b.nodes.name, s.criteria) : l.value.searchIndex),
        () => l.value.searchIndex,
      );
      this.search = { hash: b.hash, index };
    }
    return this.search.index;
  }
}
