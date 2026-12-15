/**
 * 游客身份存在本机：用户主目录下的配置目录里一个 JSON 文件（每个评论后端一个），只有本人能读写（目录 700、文件 600；
 * Windows 上配置目录本来就只属于本人）。每次读都从文件读，几个 MCP 服务同时开着也不会互相盖掉刷新过的身份。
 * 这里只读写，不打印内容（里面有令牌）。
 */
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fnv1a } from '@cyberpunk2048data/web/lib/shard.ts';

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** 某个评论后端的身份文件。 */
export function sessionFile(home: string, backendUrl: string): string {
  return join(home, `session-${fnv1a(backendUrl.replace(/\/+$/, '')).toString(16).padStart(8, '0')}.json`);
}

export function fileStorage(file: string): KeyValueStorage {
  const read = (): Record<string, string> => {
    try {
      const v = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      return v && typeof v === 'object' ? (v as Record<string, string>) : {};
    } catch {
      return {};
    }
  };
  const write = (all: Record<string, string>) => {
    const dir = dirname(file);
    const made = mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (made) {
      try {
        chmodSync(dir, 0o700);
      } catch {
        /* Windows 上没有这套权限 */
      }
    }
    if (!Object.keys(all).length) {
      rmSync(file, { force: true });
      return;
    }
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 });
    renameSync(tmp, file);
    try {
      chmodSync(file, 0o600);
    } catch {
      /* 同上 */
    }
  };
  return {
    getItem: (key) => read()[key] ?? null,
    setItem: (key, value) => write({ ...read(), [key]: value }),
    removeItem: (key) => {
      const all = read();
      delete all[key];
      write(all);
    },
  };
}
