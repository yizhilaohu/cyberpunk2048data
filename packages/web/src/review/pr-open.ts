/**
 * 打开一个 PR。上次在这台设备上打开过，就先照那时比的两个提交把清单算出来显示（文件内容按编号缓存着，不用网络），
 * 同时去问 GitHub 有没有变，变了再换成新的。手机浏览器常把后台的标签页清掉重载，不能每次都干等 GitHub；
 * 它不理人的时候也照样能接着审。
 */
import type { ChangeList } from '@cyberpunk2048data/graph-core';
import type { PrReader } from './github.ts';
import type { PrProgress } from './pr-compute.ts';
import { planPr, type PrPlan, type PrRunner } from './pr-run.ts';

export interface PrShown {
  list: ChangeList;
  /** 一摞时：底下不是 main、也找不到打开着的 PR 的分支。 */
  bottom?: string;
  /** 从哪里读的（还没问成时是空的）。 */
  via: string;
  /** 现在显示的是上次存下的（at 那时）：还在问有没有变；why 是没问成的原因。 */
  kept?: { at: number; why?: string };
  /** 上次打开以后 PR 变了，已经换成新的。 */
  moved?: boolean;
}

// ---------------------------------------------------------------- 上次比的是什么

interface Kept {
  at: number;
  plan: PrPlan;
}

const CACHE_NAME = 'qidian-review-plans-v1';
const keyOf = (n: number, mode: string) => `https://plan.qidian.invalid/${mode}/${n}`;

async function store(): Promise<Cache | null> {
  return typeof caches === 'undefined' ? null : caches.open(CACHE_NAME);
}

/** 上次的准备；没有、读不出来都当没打开过。 */
async function keptPlan(n: number, mode: PrPlan['job']['mode']): Promise<Kept | null> {
  try {
    const hit = await (await store())?.match(keyOf(n, mode));
    const x = hit ? ((await hit.json()) as Kept) : null;
    return x?.plan.job.mode === mode && x.plan.job.pull.number === n ? x : null;
  } catch {
    return null;
  }
}

async function keepPlan(n: number, mode: PrPlan['job']['mode'], plan: PrPlan): Promise<void> {
  try {
    await (await store())?.put(keyOf(n, mode), new Response(JSON.stringify({ at: Date.now(), plan } satisfies Kept), { headers: { 'content-type': 'application/json' } }));
  } catch {
    // 存不下就算了：下次照旧等 GitHub
  }
}

/** 清单由这些定：PR 的标题、说明、网址，和比的是哪几个提交（文件树跟着提交走）。 */
const gist = ({ job, bottom }: PrPlan): string =>
  JSON.stringify([
    job.pull.title,
    job.pull.body,
    job.pull.url,
    ...[job.before, job.after].map((s) => [s.label, s.commit]),
    (job.stages ?? []).map((s) => [s.ref, s.title, s.commit]),
    job.main ? [job.main.base.commit, job.main.head.commit] : [],
    bottom ?? '',
  ]);

// ---------------------------------------------------------------- 打开

export interface OpenPr {
  n: number;
  mode: PrPlan['job']['mode'];
  reader: PrReader;
  run: PrRunner;
  step(p: PrProgress): void;
  /** 有东西可看了：可能叫两次，先是上次存下的，再是核对过的。 */
  show(x: PrShown): void;
}

/** 核对过、已经显示的那份清单和它的头提交；拿不到最新的、只能看上次存下的，回 null。都看不成就抛错。 */
export async function openPr({ n, mode, reader, run, step, show }: OpenPr): Promise<{ list: ChangeList; head: string } | null> {
  const extra = (p: PrPlan) => (p.bottom ? { bottom: p.bottom } : {});
  let quiet = false;
  const asking = planPr(reader, n, mode, (text) => !quiet && step({ done: 0, total: 0, text }));
  asking.catch(() => undefined); // 出错在下面处理
  const old = await keptPlan(n, mode);
  quiet = !!old; // 有上次的可算时，进度只说算到哪了，不和「读 PR……」来回跳
  let done = false;
  // 算不出来（缓存被浏览器清了，又取不到）就当没打开过
  const early: Promise<PrShown | null> = old
    ? run(old.plan.job, (p) => !done && step(p)).then(
        (list) => ({ list, ...extra(old.plan), via: '', kept: { at: old.at } }),
        () => null,
      )
    : Promise.resolve(null);
  void early.then((x) => x && !done && show(x));
  try {
    const plan = await asking;
    const same = !!old && gist(old.plan) === gist(plan);
    const list = (same ? (await early)?.list : null) ?? (await run(plan.job, step));
    done = true;
    show({ list, ...extra(plan), via: reader.via(), ...(old && !same ? { moved: true } : {}) });
    void keepPlan(n, mode, plan);
    return { list, head: plan.job.pull.head.sha };
  } catch (e) {
    const x = await early;
    done = true;
    if (!x) throw e;
    show({ ...x, kept: { ...x.kept!, why: e instanceof Error ? e.message : String(e) } });
    return null;
  }
}
