/// <reference lib="webworker" />
/**
 * 后台线程：下载 PR 两边的数据文件、比较、体检、分卡，把清单交回页面（页面不卡）。
 */
import { rawBlobs } from './github.ts';
import { computePr, type PrJob } from './pr-compute.ts';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = async (e: MessageEvent<{ job: PrJob }>) => {
  try {
    const list = await computePr(e.data.job, rawBlobs(), (p) => ctx.postMessage({ type: 'progress', p }));
    ctx.postMessage({ type: 'done', list });
  } catch (err) {
    ctx.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
