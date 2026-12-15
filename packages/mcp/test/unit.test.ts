/**
 * MCP 接入工具的小零件：配置、只连两处的网络、ETag 缓存、身份文件的权限、版本号一致。
 */
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DEFAULT_SITE, defaultHome, normalizeSite, readConfig } from '../src/config.ts';
import { Net, withEtag } from '../src/net.ts';
import { fileStorage, sessionFile } from '../src/storage.ts';
import { VERSION } from '../src/version.ts';
import { repoRoot } from '../../web/test/fixtures.ts';

const tmp: string[] = [];
afterAll(() => tmp.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('配置', () => {
  it('网站地址：只认 http、https；去掉页内地址和参数；指到 index.html 时取目录；以 / 结尾', () => {
    expect(normalizeSite('https://example.org/site')).toBe('https://example.org/site/');
    expect(normalizeSite(' https://example.org/site/index.html#/node/N1?x=1 ')).toBe('https://example.org/site/');
    expect(normalizeSite('http://localhost:8080')).toBe('http://localhost:8080/');
    expect(() => normalizeSite('ftp://example.org')).toThrow(/http/);
    expect(() => normalizeSite('不是网址')).toThrow(/不对/);
  });

  it('默认连线上网站；身份目录按各系统的惯例，可用环境变量改', () => {
    expect(readConfig({}).site).toBe(DEFAULT_SITE);
    expect(readConfig({ QIDIAN_SITE: 'http://127.0.0.1:9/', QIDIAN_MCP_HOME: '/x/y', QIDIAN_NICKNAME: ' 小王 ' })).toEqual({ site: 'http://127.0.0.1:9/', home: '/x/y', nickname: '小王' });
    expect(defaultHome('darwin', {}, '/Users/a')).toBe('/Users/a/Library/Application Support/qidian-mcp');
    expect(defaultHome('linux', {}, '/home/a')).toBe('/home/a/.config/qidian-mcp');
    expect(defaultHome('linux', { XDG_CONFIG_HOME: '/cfg' }, '/home/a')).toBe('/cfg/qidian-mcp');
    expect(defaultHome('win32', { APPDATA: 'C:\\Users\\a\\AppData\\Roaming' }, 'C:\\Users\\a')).toContain('qidian-mcp');
  });

  it('版本号：源码和 package.json 一致', () => {
    expect(JSON.parse(readFileSync(join(repoRoot, 'packages', 'mcp', 'package.json'), 'utf8')).version).toBe(VERSION);
  });
});

describe('网络', () => {
  it('只连登记过的站点；去掉浏览器才有的 cache 选项；带上自己的 User-Agent', async () => {
    const seen: { url: string; init: RequestInit | undefined }[] = [];
    const net = new Net(async (input, init) => {
      seen.push({ url: String(input), init });
      return new Response('{}');
    });
    net.allow('https://site.example/app/');
    await net.fetch('https://site.example/app/data/index.json', { cache: 'no-cache' });
    expect(seen[0]!.init?.cache).toBeUndefined();
    expect(new Headers(seen[0]!.init?.headers).get('user-agent')).toMatch(/^qidian-mcp\//);
    await expect(net.fetch('https://evil.example/x')).rejects.toThrow(/不连/);
    expect(seen).toHaveLength(1);
  });

  it('ETag：第二次带上次的 ETag 问，回 304 就用上次的内容', async () => {
    const asked: (string | null)[] = [];
    const get = withEtag(async (_input, init) => {
      const inm = new Headers(init?.headers).get('if-none-match');
      asked.push(inm);
      return inm === '"v1"' ? new Response(null, { status: 304 }) : new Response('{"a":1}', { headers: { etag: '"v1"', 'content-type': 'application/json' } });
    });
    expect(await (await get('https://s/data/index.json')).json()).toEqual({ a: 1 });
    expect(await (await get('https://s/data/index.json')).json()).toEqual({ a: 1 });
    expect(asked).toEqual([null, '"v1"']);
  });
});

describe('身份文件', () => {
  it('每个评论后端一个文件；目录 700、文件 600；清空时删掉文件', () => {
    const home = join(mkdtempSync(join(tmpdir(), 'qd-mcp-unit-')), 'home');
    tmp.push(home);
    const file = sessionFile(home, 'https://abc.supabase.co/');
    expect(file).toBe(sessionFile(home, 'https://abc.supabase.co'));
    expect(file).not.toBe(sessionFile(home, 'https://other.supabase.co'));
    const s = fileStorage(file);
    expect(s.getItem('qidian.auth')).toBeNull();
    s.setItem('qidian.auth', '{"t":1}');
    expect(s.getItem('qidian.auth')).toBe('{"t":1}');
    expect(fileStorage(file).getItem('qidian.auth')).toBe('{"t":1}'); // 另一个进程读得到
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(home).mode & 0o777).toBe(0o700);
    }
    s.removeItem('qidian.auth');
    expect(() => statSync(file)).toThrow();
  });
});
