/**
 * 比之前先换成存进文件时的样子：「节点列表」类的字段（终局的终点节点等）存的时候去重、按编号排（store.ts 的 writeDataset），
 * 草稿重放出来的却是改的先后。不换的话，同一处改动在草稿里和发布以后指纹不一样，光是先后不同也会算成改了。
 */
import { compareIds } from '../ids.ts';
import type { Dataset, Rec } from '../model.ts';
import type { EntityDef, Schema } from '../schema.ts';

function sortLists(entity: EntityDef, records: Rec[]): Rec[] {
  const keys = entity.storedFields.filter((f) => f.type === 'node_list').map((f) => f.key);
  if (!keys.length) return records;
  let changed = false;
  const out = records.map((r) => {
    let copy: Rec | undefined;
    for (const k of keys) {
      const v = r[k];
      if (!Array.isArray(v)) continue;
      const sorted = [...new Set(v.map(String))].sort(compareIds);
      if (sorted.length === v.length && sorted.every((x, i) => x === v[i])) continue;
      copy ??= { ...r };
      copy[k] = sorted;
    }
    if (copy) changed = true;
    return copy ?? r;
  });
  return changed ? out : records;
}

/** 存进文件时的样子（没有要换的就原样返回同一份）。 */
export function storedForm(ds: Dataset, schema: Schema): Dataset {
  const E = schema.entities;
  const nodes = sortLists(E.node, ds.nodes);
  const edges = sortLists(E.edge, ds.edges);
  const endings = sortLists(E.ending, ds.endings);
  const sources = sortLists(E.source, ds.sources);
  const citations = sortLists(E.citation, ds.citations);
  if (nodes === ds.nodes && edges === ds.edges && endings === ds.endings && sources === ds.sources && citations === ds.citations) return ds;
  return { ...ds, nodes, edges, endings, sources, citations };
}
