import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readLicense } from '../scripts/bundle.ts';
import { fixtureBundle, repoRoot } from './fixtures.ts';

describe('页脚的许可证', () => {
  it('从 LICENSE 里取 SPDX 编号、显示名、版权行和网址', () => {
    const text = ['demo', 'Copyright (c) 2026 Example Team', '', 'SPDX-License-Identifier: CC-BY-NC-4.0', '', 'visit', 'https://creativecommons.org/licenses/by-nc/4.0/', 'or https://example.org/other'].join('\n');
    expect(readLicense(text)).toEqual({
      spdx: 'CC-BY-NC-4.0',
      name: 'CC BY-NC 4.0',
      holder: '2026 Example Team',
      url: 'https://creativecommons.org/licenses/by-nc/4.0/',
    });
  });

  it('不是 CC 的编号原样显示；没有 SPDX 编号或没有文件时不写', () => {
    expect(readLicense('SPDX-License-Identifier: MIT')).toEqual({ spdx: 'MIT', name: 'MIT', holder: '', url: '' });
    expect(readLicense('All rights reserved.')).toBeUndefined();
    expect(readLicense(undefined)).toBeUndefined();
    expect(fixtureBundle().index.license).toBeUndefined();
  });

  it.runIf(existsSync(join(repoRoot, 'LICENSE')))('仓库根目录的 LICENSE 认得出', () => {
    const lic = readLicense(readFileSync(join(repoRoot, 'LICENSE'), 'utf8'))!;
    expect(lic.spdx).toMatch(/^[A-Za-z0-9.+-]+$/);
    expect(lic.name.length).toBeGreaterThan(0);
  });
});
