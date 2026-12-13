import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareIds, formatCell, idPrefix, loadSchema, parseCell, SchemaError, sortById } from '../src/index.ts';
import { realSchema, repoPath } from './helpers.ts';

describe('编号的自然排序', () => {
  it('数字段按数值比', () => {
    const ids = ['N10001', 'N3001', 'N10', 'N2', 'N001', 'N999'];
    expect([...ids].sort(compareIds)).toEqual(['N001', 'N2', 'N10', 'N999', 'N3001', 'N10001']);
  });
  it('数值相同按原字符串比，结果确定', () => {
    expect(compareIds('N01', 'N1')).toBeLessThan(0);
    expect(compareIds('N1', 'N01')).toBeGreaterThan(0);
    expect(compareIds('N1', 'N1')).toBe(0);
  });
  it('终局编号先比字母再比数字', () => {
    expect(['C10', 'D1', 'C9', 'A2'].sort(compareIds)).toEqual(['A2', 'C9', 'C10', 'D1']);
  });
  it('sortById 是稳定排序', () => {
    const recs = [{ id: 'E2', k: 1 }, { id: 'E1' }, { id: 'E2', k: 2 }];
    expect(sortById(recs).map((r) => r.id + (r.k ?? ''))).toEqual(['E1', 'E21', 'E22']);
  });
  it('idPrefix', () => {
    expect(idPrefix('D12')).toBe('D');
    expect(idPrefix('CIT0001')).toBe('CIT');
  });
});

describe('字段表', () => {
  const schema = realSchema();
  it('真实字段表能加载，覆盖原表的全部栏', () => {
    expect(schema.entities.node.fields.filter((f) => f.excel).length).toBe(36);
    expect(schema.entities.edge.fields.filter((f) => f.excel).length).toBe(17);
    expect(schema.entities.tombstone.fields.length).toBe(7);
    expect(schema.entities.node.byExcel.get('年表技术方向')?.key).toBe('direction');
    expect(schema.entities.node.byExcel.get('通向')?.storage).toBe('derived');
    expect(schema.entities.node.byExcel.get('通向的终局')?.storage).toBe('projected');
    expect(schema.entities.edge.byExcel.get('所属组')?.storage).toBe('stored');
  });
  it('派生栏不在存盘字段里', () => {
    const stored = schema.entities.node.storedFields.map((f) => f.key);
    expect(stored).not.toContain('leads_to');
    expect(stored).not.toContain('endings');
    expect(schema.entities.edge.storedFields.map((f) => f.key)).not.toContain('from_name');
  });
  it('枚举字段都有词表', () => {
    for (const e of Object.values(schema.entities)) {
      for (const f of e.fields) if (f.type === 'enum') expect(schema.vocab[f.vocab!], `${e.name}.${f.key}`).toBeDefined();
    }
  });

  const vocab = JSON.parse(readFileSync(repoPath('schema/vocab.json'), 'utf8'));
  const base = JSON.parse(readFileSync(repoPath('schema/fields.json'), 'utf8'));
  const broken = (mutate: (doc: any) => void) => {
    const doc = structuredClone(base);
    mutate(doc);
    return () => loadSchema(doc, vocab);
  };
  it('拒绝重复的键', () => {
    expect(broken((d) => d.entities.node.fields.push({ key: 'name', label: 'x', type: 'text' }))).toThrow(SchemaError);
  });
  it('拒绝不认识的类型', () => {
    expect(broken((d) => (d.entities.node.fields[1].type = 'blob'))).toThrow(/类型不认识/);
  });
  it('拒绝不存在的词表', () => {
    expect(broken((d) => (d.entities.node.fields[4].vocab = 'nope'))).toThrow(/词表不存在/);
  });
  it('拒绝不认识的派生规则', () => {
    expect(broken((d) => (d.entities.node.fields[3].derive = 'magic'))).toThrow(/派生规则/);
  });
  it('拒绝保留字 extra 作键', () => {
    expect(broken((d) => d.entities.node.fields.push({ key: 'extra', label: 'x', type: 'text' }))).toThrow(/保留字/);
  });
  it('拒绝重复的 Excel 栏名', () => {
    expect(broken((d) => d.entities.edge.fields.push({ key: 'dup', excel: '关系', label: 'x', type: 'text' }))).toThrow(/栏名重复/);
  });
});

describe('单元格 ↔ 字段值', () => {
  const f = realSchema().entities.node.byKey;
  it('整数只收规范写法，其它原样保留', () => {
    expect(parseCell(f.get('year')!, '2040')).toBe(2040);
    expect(parseCell(f.get('year')!, '0')).toBe(0);
    expect(parseCell(f.get('year')!, '02040')).toBe('02040');
    expect(parseCell(f.get('year')!, '2040 ')).toBe('2040 ');
    expect(parseCell(f.get('year')!, '约2040')).toBe('约2040');
  });
  it('文字原样保留，不去空格', () => {
    expect(parseCell(f.get('name')!, '  名字 \n第二行')).toBe('  名字 \n第二行');
  });
  it('空格子是空值', () => {
    expect(parseCell(f.get('name')!, null)).toBeUndefined();
    expect(parseCell(f.get('name')!, '')).toBeUndefined();
  });
  it('编号列表宽松拆分（顿号、逗号、分号、空白），导出用顿号', () => {
    expect(parseCell(f.get('skills')!, 'K01、K02，K03;K04 K05')).toEqual(['K01', 'K02', 'K03', 'K04', 'K05']);
    expect(parseCell(f.get('directions_secondary')!, 'A08, ZB4')).toEqual(['A08', 'ZB4']);
    expect(formatCell(['A08', 'ZB4'])).toBe('A08、ZB4');
    expect(formatCell([])).toBeNull();
    expect(formatCell(2040)).toBe('2040');
  });
  it('其它列表（如终局列表）只按顿号拆，项里的空格和逗号保留', () => {
    expect(parseCell(f.get('endings')!, 'D1 共同繁荣、C8 AI 增强民主,补充')).toEqual(['D1 共同繁荣', 'C8 AI 增强民主,补充']);
  });
});

describe('核心库能在浏览器里运行', () => {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.ts')) files.push(p);
    }
  };
  walk(repoPath('packages/graph-core/src'));
  it.each(files.map((f) => [f.slice(repoPath('').length), f]))('%s 不用 Node 专有的东西', (_name, file) => {
    // 去掉注释再查，注释里提到这些名字不算。
    const src = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(src).not.toMatch(/from ['"]node:/);
    expect(src).not.toMatch(/from ['"](fs|path|os|child_process|url|crypto|stream|buffer)['"]/);
    expect(src).not.toMatch(/\brequire\(/);
    expect(src).not.toMatch(/\bprocess\./);
    expect(src).not.toMatch(/\bBuffer\b/);
    expect(src).not.toMatch(/__dirname|__filename/);
  });
  it('运行时依赖只有 fflate', () => {
    const pkg = JSON.parse(readFileSync(repoPath('packages/graph-core/package.json'), 'utf8'));
    expect(Object.keys(pkg.dependencies ?? {})).toEqual(['fflate']);
  });
});

describe('文档与字段表一致', () => {
  // 文档不进 git（项目规定），只在本地有这份文档时检查它没有和字段表脱节。
  it.skipIf(!existsSync(repoPath('docs/数据格式.md')))('docs/数据格式.md 的字段表列出了字段表里的每个键', () => {
    const doc = readFileSync(repoPath('docs/数据格式.md'), 'utf8');
    for (const e of Object.values(realSchema().entities)) {
      for (const f of e.fields) {
        const row = `| \`${f.key}\` | ${f.excel !== undefined ? `${f.excel} | ` : ''}${f.label} |`;
        expect(doc, `${e.name}.${f.key}`).toContain(row);
      }
    }
  });
});
