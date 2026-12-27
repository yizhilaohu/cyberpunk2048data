/**
 * 载入「用到才下载」的一块代码（审核台）。没载入成功，不是网络抖了一下，就是网站刚更新、旧的那块已经换掉了：
 * 等网络通了整页刷新一次。看到哪一页、哪张卡记在地址里，标记存在本机，刷新以后还在原处。
 * 不在原地再试：打包工具记得「这份样式要过了」，再试时会跳过没下载成的样式，页面打得开但没有样式。
 */
import { steady } from './steady.ts';

const KEY = 'qidian.reloaded.v1';
/** 刚刷新过还不行，就不再自己刷新了（免得一直转圈），交给出错的提示。 */
const ONCE_PER = 60_000;

/** 测试里可以换掉。 */
export const pieceHooks = {
  reload: (): void => location.reload(),
  now: (): number => Date.now(),
};

export async function loadPiece<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (e) {
    let last = 0;
    try {
      last = Number(sessionStorage.getItem(KEY) ?? 0);
    } catch {
      throw e; // 记不住刷新过没有：不敢自己刷新
    }
    if (pieceHooks.now() - last < ONCE_PER) throw e;
    const home = await steady(location.href.split('#')[0]!, { cache: 'no-store' }).catch(() => null);
    if (!home?.ok) throw e;
    sessionStorage.setItem(KEY, String(pieceHooks.now()));
    pieceHooks.reload();
    return new Promise<T>(() => undefined); // 等刷新，别闪一下出错的提示
  }
}
