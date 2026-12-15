/**
 * 接入工具的搜索：按相关度排序，认得英文和同义说法（synonyms.ts）。只给 search_nodes 用；网页的搜索（web 的 lib/search.ts）不变。
 *
 * 查询先按同义词表认出整段的说法（"coding agent" 算一个），剩下的按空格拆成词；每个说法或词是一个「查询单位」，
 * 它可以用原话、也可以用同义词表里对过去的词去找。一个节点只要对上一个单位就算搜到。排序（先比前面的）：
 *   1. 整个查询就是这个节点的编号；
 *   2. 在名字、编号或达成标准里对上的单位越多越前（只靠所在方向对上的不算），所以只靠方向对上的节点排在最后；
 *   3. 对上的单位（含只靠方向对上的）越多越前；
 *   4. 分数：对上的位置（名字或编号 20，达成标准 10，只是所在方向对上 0）
 *      + 所在方向是查询对上的方向（主方向 15，副方向 10）
 *      + 用原话对上的（不是只靠同义词）5；
 *   5. 名字以整个查询开头的、名字短的在前；最后按图里的顺序。
 * 「查询对上的方向」：同义词表里写明的方向，加上名字里含查询原话的方向（只看原话，不看同义词；太泛的词除外，见 NO_DIRECTION_BOOST）。
 * 只是所在方向对上、名字和达成标准里都没有的节点也算搜到（排在最后），这样搜「软件」也能找到软件工程方向下名字里没有「软件」的节点。
 */
import { directionInfo, type GraphModel } from '@cyberpunk2048data/web/lib/model.ts';
import { normalize, type SearchIndex } from '@cyberpunk2048data/web/lib/search.ts';
import { NO_DIRECTION_BOOST, SYNONYMS } from './synonyms.ts';

export type Where = 'id' | 'name' | 'criteria' | 'direction';

export interface Unit {
  /** 查询里的原话。 */
  text: string;
  /** 用来找的词：原话在前，后面是同义词。 */
  alts: string[];
  /** 这个单位对上的方向。 */
  dirs: Set<string>;
  /** 是不是同义词表里的说法。 */
  synonym: boolean;
}

export interface RelevantHit {
  node: number;
  where: Where;
  /** 靠同义词或方向对上的说明，例如「coding agent → 编程代理」「方向 E01 AI软件工程与Vibe Coding」。 */
  via: string[];
  units: number;
  score: number;
}

const isWordChar = (c: string | undefined) => c !== undefined && /[a-z0-9]/.test(c);

/** 同义词表的说法 → 组；按长度从长到短，长的先认。 */
const SAYINGS: { say: string; group: (typeof SYNONYMS)[number] }[] = SYNONYMS.flatMap((g) => g.say.map((s) => ({ say: normalize(s), group: g }))).sort((a, b) => b.say.length - a.say.length);

/** 在查询里找一个说法：英文（含数字）的前后要是词的边界，中文按子串。 */
function findSaying(q: string, say: string): number {
  const ascii = /^[\x20-\x7e]+$/.test(say);
  let at = q.indexOf(say);
  while (at >= 0) {
    if (!ascii || (!isWordChar(q[at - 1]) && !isWordChar(q[at + say.length]))) return at;
    at = q.indexOf(say, at + 1);
  }
  return -1;
}

/** 方向的名字（统一写法），算一次存着。 */
const dirNames = new WeakMap<GraphModel, [string, string][]>();
function directionNames(m: GraphModel): [string, string][] {
  let x = dirNames.get(m);
  if (!x) dirNames.set(m, (x = [...m.directionById.keys()].map((id) => [id, normalize(directionInfo(m, id).title)])));
  return x;
}

/** 查询 → 查询单位。 */
export function parseQuery(m: GraphModel, query: string): Unit[] {
  let q = ` ${normalize(query)} `;
  const units: Unit[] = [];
  for (const { say, group } of SAYINGS) {
    for (let at = findSaying(q, say); at >= 0; at = findSaying(q, say)) {
      const find = group.find.map(normalize);
      const existing = units.find((u) => u.text === say);
      if (!existing) units.push({ text: say, alts: [...new Set([say, ...find])], dirs: new Set((group.dirs ?? []).filter((d) => m.directionById.has(d))), synonym: true });
      q = q.slice(0, at) + ' ' + q.slice(at + say.length);
    }
  }
  for (const t of q.split(' ').filter(Boolean)) {
    if (units.some((u) => u.text === t)) continue;
    units.push({ text: t, alts: [t], dirs: new Set(), synonym: false });
  }
  // 查询里的原话是方向编号、或出现在方向名字里（太泛的词除外），也算这个单位对上的方向。
  // 只看原话：由同义词对过去的词不碰方向名字（不然「coding agent → 代码」会把「大语言与代码基础模型」整个方向带进来），同义词组的方向只认表里写明的 dirs。
  const names = directionNames(m);
  for (const u of units) {
    for (const [id, name] of names) {
      if (u.text === id.toLowerCase()) u.dirs.add(id);
      else if (u.text.length >= 2 && !NO_DIRECTION_BOOST.has(u.text) && name.includes(u.text)) u.dirs.add(id);
    }
  }
  return units;
}

const TIER: Record<Where, number> = { id: 20, name: 20, criteria: 10, direction: 0 };

export function relevantSearch(m: GraphModel, index: SearchIndex, query: string, keep?: (i: number) => boolean): { hits: RelevantHit[]; units: Unit[]; directions: Set<string> } {
  const units = parseQuery(m, query);
  const directions = new Set(units.flatMap((u) => [...u.dirs]));
  const whole = normalize(query);
  const b = m.bundle.nodes;
  const hits: (RelevantHit & { exact: boolean; sub: number; text: number })[] = [];
  if (!units.length) return { hits: [], units, directions };
  for (let i = 0; i < index.ids.length; i++) {
    if (keep && !keep(i)) continue;
    const id = index.ids[i]!;
    const name = index.names[i]!;
    const crit = index.criteria?.[i] ?? '';
    const main = b.direction[i]!;
    const secondary = b.secondary[i] ?? [];
    let matched = 0;
    let text = 0;
    let best: Where = 'direction';
    let direct = 0;
    const via: string[] = [];
    for (const u of units) {
      let where: Where | null = null;
      let alt = '';
      for (const a of u.alts) {
        const w: Where | null = name.includes(a) ? 'name' : id.includes(a) ? 'id' : crit.includes(a) ? 'criteria' : null;
        if (w && (where === null || TIER[w] > TIER[where])) {
          where = w;
          alt = a;
          if (TIER[w] === 20) break;
        }
      }
      if (!where && (u.dirs.has(main) || secondary.some((d) => u.dirs.has(d)))) {
        where = 'direction';
        const d = u.dirs.has(main) ? main : secondary.find((x) => u.dirs.has(x))!;
        via.push(`方向 ${d} ${directionInfo(m, d).title}（对上「${u.text}」）`);
      }
      if (!where) continue;
      matched++;
      if (TIER[where] > TIER[best] || (where === 'name' && best === 'id')) best = where;
      if (where !== 'direction') {
        text++;
        if (alt === u.text) direct = 5;
        else via.push(`${u.text} → ${alt}`);
      }
    }
    if (!matched) continue;
    const boost = directions.has(main) ? 15 : secondary.some((d) => directions.has(d)) ? 10 : 0;
    hits.push({ node: i, where: best, via, units: matched, score: TIER[best] + boost + direct, exact: id === whole, text, sub: (name.startsWith(whole) ? 0 : 100_000) + name.length });
  }
  // 文字里对上的词多的在前；只靠所在方向对上的排在最后。
  hits.sort((x, y) => Number(y.exact) - Number(x.exact) || y.text - x.text || y.units - x.units || y.score - x.score || x.sub - y.sub || x.node - y.node);
  return { hits: hits.map(({ node, where, via, units: n, score }) => ({ node, where, via, units: n, score })), units, directions };
}
