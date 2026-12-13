/**
 * 量不了位置的样式问题，用读样式表的办法防复发（真正的位置检查在浏览器走查里）。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoRoot } from './fixtures.ts';

const css = readFileSync(join(repoRoot, 'packages', 'web', 'src', 'styles', 'app.css'), 'utf8');

/** 某个选择器（整条规则只有它）的声明块。 */
function block(selector: string): string {
  const re = new RegExp(`(^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`);
  const m = css.match(re);
  if (!m) throw new Error(`样式表里找不到 ${selector}`);
  return m[2]!.replace(/\/\*[\s\S]*?\*\//g, '');
}

describe('折叠块和吸顶', () => {
  it('折叠块的内层只裁不滚（最后生效的 overflow 是 clip），里面吸顶的年份标题才以整个页面为准，不会压住自己那组的第一行', () => {
    const decl = [...block('.collapse-inner').matchAll(/overflow\s*:\s*([a-z]+)/g)].map((m) => m[1]);
    expect(decl.at(-1)).toBe('clip');
    expect(block('.collapse-inner')).toMatch(/min-height\s*:\s*0/); // 收起时网格那一行才能缩到 0
  });

  it('年份标题仍然吸顶，吸在顶栏下面', () => {
    const b = block('.year-group-head');
    expect(b).toMatch(/position\s*:\s*sticky/);
    expect(b).toMatch(/top\s*:\s*var\(--topbar-h\)/);
  });
});
