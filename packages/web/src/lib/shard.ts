/** 节点编号 → 详情分片号。打包脚本和浏览器用同一个函数，所以分片号不用另存。 */

/** FNV-1a 32 位散列，按 UTF-16 码元算。 */
export function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function shardOf(nodeId: string, shards: number): number {
  return fnv1a(nodeId) % shards;
}

export function shardFileName(shard: number): string {
  return `detail/${String(shard).padStart(2, '0')}.json`;
}
