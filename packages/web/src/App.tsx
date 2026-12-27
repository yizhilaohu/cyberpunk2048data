import { useEffect, useRef, useState } from 'react';
import { Icon } from './components/Icon.tsx';
import { PeekProvider } from './components/Peek.tsx';
import { SearchPalette } from './components/SearchPalette.tsx';
import { ToastProvider } from './components/Toast.tsx';
import { TopBar } from './components/TopBar.tsx';
import { useData } from './data/DataContext.tsx';
import { useSelection } from './data/SelectionContext.tsx';
import { decodeSelection, hasSelectionParams, selectionSize } from './lib/selection.ts';
import { BrowsePage, DisciplinePage, SectorPage } from './pages/BrowsePage.tsx';
import { CardsPage } from './pages/CardsPage.tsx';
import { DirectionPage } from './pages/DirectionPage.tsx';
import { EndingPage, EndingsPage } from './pages/EndingsPage.tsx';
import { HubsPage, MissingBasisPage } from './pages/ListPages.tsx';
import { MapPage } from './pages/MapPage.tsx';
import { AdminPage, BasketPage, CommentsPage } from './pages/CommentsPages.tsx';
import { AgentPage } from './pages/AgentPage.tsx';
import { VersionPage, VersionsPage } from './pages/VersionsPage.tsx';
import { ReviewRouteLazy } from './review/lazy.tsx';
import { BasketBar } from './components/Comments.tsx';
import { useComments } from './comments/CommentsContext.tsx';
import { MinePage } from './pages/MinePage.tsx';
import { NodePage } from './pages/NodePage.tsx';
import { SegmentPage } from './pages/SegmentPage.tsx';
import { OverviewPage } from './pages/OverviewPage.tsx';
import { PerspectivePage, PerspectivesPage } from './pages/PerspectivesPage.tsx';
import { SearchPage } from './pages/SearchPage.tsx';
import { SelectPage } from './pages/SelectPage.tsx';
import { SkillPage } from './pages/SkillPage.tsx';
import { StartPage } from './pages/StartPage.tsx';
import { YearPage, YearsPage } from './pages/YearsPage.tsx';
import { NotFound } from './components/Common.tsx';
import { Oops } from './components/Oops.tsx';
import { lastView, rememberView, viewOfPath } from './lib/explore.ts';
import { href, navigate, useRoute, type Route } from './router.ts';

function Page({ route, starter }: { route: Route; starter: boolean }) {
  const [a = '', b = ''] = route.path;
  switch (a) {
    case '':
      return starter ? <StartPage /> : <OverviewPage />;
    case 'start':
      return <StartPage />;
    case 'mine':
      return <MinePage />;
    case 'explore':
      // 「浏览全图」本身没有页面：跳到上次看的那种看法（effect 里做替换跳转），这里先空着。
      return null;
    case 'select':
      return <SelectPage />;
    case 'node':
      return <NodePage id={b} />;
    case 'search':
      return <SearchPage />;
    case 'endings':
      return <EndingsPage />;
    case 'ending':
      return <EndingPage id={b} />;
    case 'browse':
      return <BrowsePage />;
    case 'sector':
      return <SectorPage id={b} />;
    case 'discipline':
      return <DisciplinePage id={b} />;
    case 'direction':
      return <DirectionPage id={b} />;
    case 'skill':
      return <SkillPage id={b} />;
    case 'years':
      return <YearsPage />;
    case 'year':
      return <YearPage year={Number(b)} />;
    case 'hubs':
      return <HubsPage />;
    case 'missing':
      return <MissingBasisPage />;
    case 'perspectives':
      return <PerspectivesPage />;
    case 'perspective':
      return <PerspectivePage num={Number(b)} />;
    case 'map':
      return <MapPage />;
    case 'cards':
      return <CardsPage />;
    case 'segment':
      return <SegmentPage id={b} />;
    case 'comments':
      return <CommentsPage />;
    case 'basket':
      return <BasketPage />;
    case 'admin':
      return <AdminPage />;
    case 'agent':
      return <AgentPage />;
    case 'versions':
      return <VersionsPage />;
    case 'version':
      return <VersionPage commit={b} />;
    case 'review':
      return <ReviewRouteLazy path={route.path} />;
    default:
      return <NotFound what="这个页面" />;
  }
}

function Footer() {
  const { model } = useData();
  const comments = useComments();
  const b = model.bundle;
  const lic = b.license;
  return (
    <footer className="footer">
      <div className="footer-inner">
        <p>
          数据版本 <span className="mono">{b.version.label}</span> · 节点 <span className="num">{b.nodes.id.length}</span> 个，连线{' '}
          <span className="num">{b.edges.id.length}</span> 条，终局 <span className="num">{b.endings.length}</span> 个
        </p>
        {lic ? (
          <p>
            许可证：{lic.url ? <a href={lic.url} rel="license noopener" target="_blank">{lic.name}</a> : lic.name}
            {lic.holder ? ` · © ${lic.holder}` : ''}
          </p>
        ) : null}
        {b.taxonomy.credits.length ? <p>分类体系出处：{b.taxonomy.credits.join('；')}</p> : null}
        <p className="footer-links">
          <a href={href('comments')}>最近的评论</a>
          <a href={href('agent')}>接入你的 AI 助手</a>
          <a href={href('versions')}>更新记录</a>
          <a href={href('start')}>重新看起步页</a>
          <a href={comments.session?.isAdmin ? href('admin', { tab: 'comments' }) : href('admin')}>{comments.session?.isAdmin ? '评论管理' : '管理员登录'}</a>
        </p>
        {comments.api?.demo ? (
          <p className="footer-demo">
            演示模式：评论只存在这个标签页里，关掉就没了。<a href="?demo=off#/">退出演示模式</a>
          </p>
        ) : null}
      </div>
    </footer>
  );
}

export function App() {
  const route = useRoute();
  const { trees, setSel, onboarded, markOnboarded, has } = useSelection();
  const [notice, setNotice] = useState<string | null>(null);
  const lastPath = useRef<string>('');

  // 打开别人分享的链接：带上链接里的专业方向，存到本机，再把参数从地址里去掉。
  useEffect(() => {
    if (!hasSelectionParams(route.params)) return;
    const sel = decodeSelection(route.params, trees);
    setSel(sel);
    markOnboarded();
    const rest = new URLSearchParams(route.params);
    rest.delete('d');
    rest.delete('k');
    setNotice(selectionSize(sel) ? `已按链接带上一套专业方向（${sel.directions.length} 个方向、${sel.skills.length} 个技能），可以随时点右上角「改方向」改。` : '链接里的专业方向在当前分类表里都认不出，没有改动您的选择。');
    // 分享的是首页（选择器生成的链接就是首页）：直接去「我的方向」。
    const to = route.path.length === 0 && selectionSize(sel) ? 'mine' : route.path.join('/');
    navigate(href(to, rest), { replace: true });
  }, [route, trees, setSel, markOnboarded]);

  // 「浏览全图」：跳到上次看的那种看法；四种看法和它们的子页面都记下是哪一种。
  // 打开首页以外的任何页面都算来过（分享来的链接不拦，之后回首页也不再出起步页）。
  useEffect(() => {
    const first = route.path[0] ?? '';
    if (first === 'explore') {
      navigate(href(lastView(), route.params), { replace: true });
      return;
    }
    const v = viewOfPath(first);
    if (v) rememberView(v);
    if (first !== '' && first !== 'start' && !onboarded) markOnboarded();
  }, [route, onboarded, markOnboarded]);

  // 换页面时回到顶部，并把焦点交给主内容（键盘和读屏用户能接着读）。
  useEffect(() => {
    const p = route.path.join('/');
    if (p !== lastPath.current) {
      if (lastPath.current !== '') {
        window.scrollTo(0, 0);
        document.getElementById('main')?.focus({ preventScroll: true });
      }
      lastPath.current = p || '/';
    }
  }, [route]);

  return (
    <ToastProvider>
      <PeekProvider>
        <a className="skip-link" href="#main" data-full="" onClick={(e) => (e.preventDefault(), document.getElementById('main')?.focus())}>
          跳到正文
        </a>
        <TopBar />
        <main id="main" tabIndex={-1}>
          {notice ? (
            <div className="page page-notice">
              <div className="notice" role="status">
                <Icon name="info" size={16} />
                <span>{notice}</span>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setNotice(null)}>
                  知道了
                </button>
              </div>
            </div>
          ) : null}
          <div className="page-enter" key={route.path.join('/')}>
            <Oops>
              <Page route={route} starter={!onboarded && !has} />
            </Oops>
          </div>
        </main>
        <Footer />
        <BasketBar />
        <SearchPalette />
      </PeekProvider>
    </ToastProvider>
  );
}
