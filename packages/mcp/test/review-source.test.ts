/** 助手整摞读 PR 的审核意见：只读一次 PR 列表就算出这一摞有哪几个（假 GitHub，不联网）；带令牌被拒就不带令牌读；不下载 PR 的数据。 */
import { describe, expect, it } from 'vitest';
import { commitSha, FakeGitHub, REPO } from '../../web/test/fake-github.ts';
import { SourceLoader } from '../src/admin/review-source.ts';
import { openPulls } from '../src/remote/github-read.ts';

function setup() {
  const gh = new FakeGitHub();
  gh.pulls = [
    { number: 3, title: '上面', head: { ref: 'three', sha: commitSha('3') }, base: { ref: 'two' } },
    { number: 2, title: '中间', head: { ref: 'two', sha: commitSha('2') }, base: { ref: 'one' } },
    { number: 1, title: '下面', head: { ref: 'one', sha: commitSha('1') }, base: { ref: 'main' } },
    { number: 7, title: '无关', head: { ref: 'other', sha: commitSha('7') }, base: { ref: 'main' } },
  ];
  gh.rejectToken = 403;
  const l = new SourceLoader({ site: 'https://site.test/', fetch: gh.fetch, base: () => Promise.reject(new Error('用不到')), pulls: () => openPulls({ fetch: gh.fetch, token: 'fake-token', repo: REPO, userAgent: 'test' }) });
  return { gh, l };
}

describe('整摞 PR 按哪几个来源编号读', () => {
  it('只看它：不用问 GitHub；整摞：从它往下到 main 的全部', async () => {
    const { gh, l } = setup();
    expect(await l.prRefs(2, false)).toEqual(['2']);
    expect(gh.requests).toEqual([]);
    expect(await l.prRefs(3, true)).toEqual(['1', '2', '3']);
    expect(await l.prRefs(2, true)).toEqual(['1', '2']);
    expect(gh.requests).toEqual(Array(2).fill([`api.github.com/repos/${REPO}/pulls (token)`, `api.github.com/repos/${REPO}/pulls`]).flat());
  });

  it('已经关了的 PR 认不出下面是谁：说清楚怎么办', async () => {
    await expect(setup().l.prRefs(99, true)).rejects.toMatchObject({ status: 404, message: expect.stringContaining('去掉 stack') });
  });
});
