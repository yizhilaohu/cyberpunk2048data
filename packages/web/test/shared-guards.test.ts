/**
 * 网页和 MCP 服务共用的模块（数据解码、对象和链接的算法、评论接口）不许依赖 React，也不许碰页面组件：
 * 从 MCP 用到的入口顺着 import 一路找下去，碰到 react 或 .tsx 就算错。
 * 只看会留到运行时的 import（`import type` 编译后就没了，不算）。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoRoot } from './fixtures.ts';

const SRC = join(repoRoot, 'packages', 'web', 'src');

/** MCP 服务直接引用的共用模块。 */
const SHARED_ENTRIES = [
  'lib/source.ts',
  'lib/hrefs.ts',
  'lib/model.ts',
  'lib/search.ts',
  'lib/graph.ts',
  'lib/paths.ts',
  'lib/segments.ts',
  'lib/history.ts',
  'lib/vocab.ts',
  'comments/types.ts',
  'comments/target.ts',
  'comments/supabase.ts',
  'comments/memory.ts',
  'comments/reference.ts',
  'comments/threads.ts',
  'lib/site.ts',
  'lib/agent-remote.ts',
  'lib/shard.ts',
];

/** 一个文件里会留到运行时的 import（含动态 import）。 */
function runtimeImports(code: string): string[] {
  const out: string[] = [];
  const stmt = /(^|\n)\s*(import|export)\s+(?!type\b)([^'"]*?\bfrom\s+)?['"]([^'"]+)['"]/g;
  for (const m of code.matchAll(stmt)) {
    const clause = m[3] ?? '';
    // import { type A, type B } from '…' 也是只有类型
    const names = clause.match(/\{([^}]*)\}/)?.[1];
    if (names && clause.trim().startsWith('{') && names.split(',').every((n) => !n.trim() || n.trim().startsWith('type '))) continue;
    out.push(m[4]!);
  }
  for (const m of code.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) out.push(m[1]!);
  return out;
}

function walk(): { files: string[]; bad: string[] } {
  const seen = new Set<string>();
  const bad: string[] = [];
  const queue = SHARED_ENTRIES.map((f) => join(SRC, f));
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of runtimeImports(readFileSync(file, 'utf8'))) {
      const from = relative(SRC, file);
      if (spec === 'react' || spec.startsWith('react/') || spec.startsWith('react-dom')) bad.push(`${from} → ${spec}`);
      else if (spec.startsWith('.')) {
        const target = resolve(dirname(file), spec);
        if (target.endsWith('.tsx')) bad.push(`${from} → ${spec}`);
        else queue.push(target);
      }
    }
  }
  return { files: [...seen].map((f) => relative(SRC, f)).sort(), bad };
}

describe('网页和 MCP 共用的模块', () => {
  it('顺着 import 找下去，没有 React，也没有页面组件', () => {
    const { files, bad } = walk();
    expect(bad).toEqual([]);
    expect(files).toContain('lib/bundle.ts'); // 确实一路找下去了
  });

  it('认得出只有类型的 import', () => {
    expect(runtimeImports("import type { A } from './a.tsx';\nimport { type B } from './b.tsx';\nimport { c } from './c.ts';")).toEqual(['./c.ts']);
  });
});
