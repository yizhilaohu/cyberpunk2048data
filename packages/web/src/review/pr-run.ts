/**
 * 准备一个 PR 的比较（读 PR、合并基点、文件树），交给后台线程算清单（pr-worker.ts）；浏览器没有后台线程时就在页面里算。
 */
import type { ChangeList } from '@cyberpunk2048data/graph-core';
import { rawBlobs, type BlobReader, type PrReader, type PullFull } from './github.ts';
import { computePr, type PrJob, type PrProgress, type PrSide } from './pr-compute.ts';
import { stackOf } from '../lib/pr-stack.ts';

export const MAIN = 'main';
const short = (s: string) => s.slice(0, 7);

export interface PrPlan {
  job: PrJob;
  /** 一摞时：底下不是 main、也找不到打开着的 PR 的分支（那层的改动算在它上面那个 PR 头上）。 */
  bottom?: string;
}

/** 读 PR 和要比的几个提交的文件树。 */
export async function planPr(reader: PrReader, n: number, mode: 'single' | 'stack', step: (text: string) => void = () => undefined): Promise<PrPlan> {
  step('读 PR……');
  const pull: PullFull = await reader.pull(n);
  step('读 main 和合并基点……');
  const mainSha = await reader.ref(MAIN);
  const withMain = await reader.compare(MAIN, pull.head.sha);
  const trees = new Map<string, Promise<PrSide['tree']>>();
  const tree = (sha: string) => {
    let t = trees.get(sha);
    if (!t) {
      t = reader.tree(sha);
      trees.set(sha, t);
    }
    return t;
  };
  step('读文件树……');
  const after: PrSide = { label: `PR #${pull.number} 的头（${short(pull.head.sha)}）`, commit: pull.head.sha, tree: await tree(pull.head.sha) };
  const main = withMain.mergeBase !== mainSha ? { base: { label: `和 main 的合并基点（${short(withMain.mergeBase)}）`, commit: withMain.mergeBase, tree: await tree(withMain.mergeBase) }, head: { label: `main（${short(mainSha)}）`, commit: mainSha, tree: await tree(mainSha) } } : undefined;
  if (mode === 'single') {
    const base = pull.base.ref === MAIN ? withMain : await reader.compare(pull.base.ref, pull.head.sha);
    const before: PrSide = { label: `合并基点（${pull.base.ref}，${short(base.mergeBase)}）`, commit: base.mergeBase, tree: await tree(base.mergeBase) };
    return { job: { repo: reader.repo(), mode, pull, before, after, ...(main ? { main } : {}) } };
  }
  step('找这摞 PR……');
  const open = await reader.pulls();
  const { chain, bottom } = stackOf(pull, open);
  const stages: NonNullable<PrJob['stages']> = [];
  for (const k of chain) {
    const p = k === pull.number ? pull : open.find((x) => x.number === k)!;
    step(`读 PR #${k} 的文件树……`);
    stages.push({ ref: `#${k}`, title: p.title, label: `PR #${k} 的头（${short(p.head.sha)}）`, commit: p.head.sha, tree: await tree(p.head.sha) });
  }
  const before: PrSide = { label: `main 现在（${short(mainSha)}）`, commit: mainSha, tree: await tree(mainSha) };
  return { job: { repo: reader.repo(), mode, pull, before, after, stages, ...(main ? { main } : {}) }, ...(bottom !== MAIN ? { bottom } : {}) };
}

export type PrRunner = (job: PrJob, progress: (p: PrProgress) => void) => Promise<ChangeList>;

/** 在页面里算（没有后台线程时；测试也用它）。 */
export function inlineRunner(blob: BlobReader = rawBlobs()): PrRunner {
  return (job, progress) => computePr(job, blob, progress);
}

/** 在后台线程里算：页面不卡。线程起不来就在页面里算。 */
export function workerRunner(): PrRunner {
  return (job, progress) => {
    if (typeof Worker === 'undefined') return inlineRunner()(job, progress);
    return new Promise<ChangeList>((resolve, reject) => {
      let w: Worker;
      try {
        w = new Worker(new URL('./pr-worker.ts', import.meta.url), { type: 'module' });
      } catch {
        inlineRunner()(job, progress).then(resolve, reject);
        return;
      }
      w.onmessage = (e: MessageEvent<{ type: 'progress'; p: PrProgress } | { type: 'done'; list: ChangeList } | { type: 'error'; message: string }>) => {
        const m = e.data;
        if (m.type === 'progress') progress(m.p);
        else {
          w.terminate();
          if (m.type === 'done') resolve(m.list);
          else reject(new Error(m.message));
        }
      };
      w.onerror = (e) => {
        w.terminate();
        reject(new Error(e.message || '后台线程出错了。'));
      };
      w.postMessage({ job });
    });
  };
}
