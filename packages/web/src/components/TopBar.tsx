import { useComments } from '../comments/CommentsContext.tsx';
import { UpdatesBell } from './Updates.tsx';
import { useSelection } from '../data/SelectionContext.tsx';
import { lastView, NAV } from '../lib/explore.ts';
import { href, useRoute } from '../router.ts';
import { Icon } from './Icon.tsx';
import { openSearchPalette } from './SearchPalette.tsx';
import { Kbd } from './ui.tsx';

function isMac(): boolean {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}

export function TopBar() {
  const route = useRoute();
  const { sel, has, onboarded, markOnboarded } = useSelection();
  const { session } = useComments();
  const first = route.path[0] ?? '';
  const n = sel.directions.length + sel.skills.length;
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <a className="brand" href={href('')} data-full="" onClick={() => onboarded || markOnboarded()}>
          <svg className="brand-mark" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <circle cx="5" cy="12" r="2.4" />
            <circle cx="19" cy="6" r="2.4" />
            <circle cx="19" cy="18" r="2.4" />
            <path d="M7.2 11l9.4-4.2M7.2 13l9.4 4.2" />
          </svg>
          <span className="brand-name">奇点纪元情景图谱</span>
        </a>
        <nav className="topnav" aria-label="主导航">
          {NAV.map((item) => (
            <a
              key={item.path}
              className="pill"
              // 「浏览全图」直接指向上次看的那种看法，省一次跳转；点「概览」也算来过，不再出起步页。
              href={item.path === 'explore' ? href(lastView()) : href(item.path)}
              aria-current={item.owns.includes(first) ? 'page' : undefined}
              onClick={item.path === '' && !onboarded ? () => markOnboarded() : undefined}
            >
              <Icon name={item.icon} size={16} />
              <span>{item.label}</span>
            </a>
          ))}
          {session?.isAdmin ? (
            // 窄屏上「管理」放在导航这一行（顶栏右边放不下）；宽屏上在右边的工具区。
            <a className="pill pill-admin pill-admin-nav" href={href('admin')} aria-current={first === 'admin' ? 'page' : undefined}>
              <Icon name="shield" size={16} />
              <span>管理</span>
            </a>
          ) : null}
        </nav>
        <div className="topbar-tools">
          <UpdatesBell />
          {session?.isAdmin ? (
            <a className="pill pill-admin pill-admin-tools" href={href('admin')} aria-current={first === 'admin' ? 'page' : undefined}>
              <Icon name="shield" size={16} />
              <span>管理</span>
            </a>
          ) : null}
          <button type="button" className="search-trigger" aria-current={first === 'search' ? 'page' : undefined} onClick={() => openSearchPalette()} aria-keyshortcuts="/ Control+K Meta+K">
            <Icon name="search" size={16} />
            <span className="search-trigger-text">搜索节点</span>
            <span className="search-trigger-keys" aria-hidden="true">
              <Kbd>{isMac() ? '⌘' : 'Ctrl'}</Kbd>
              <Kbd>K</Kbd>
            </span>
          </button>
          <a
            className={`pill pill-strong${has ? ' has-count' : ''}`}
            href={href('select')}
            aria-current={first === 'select' ? 'page' : undefined}
            aria-label={has ? `改专业方向（已选 ${n} 项）` : '选专业方向'}
          >
            <Icon name="sliders" size={16} />
            <span>{has ? '改方向' : '选方向'}</span>
            {has ? <span className="pill-count num">{n}</span> : null}
          </a>
        </div>
      </div>
    </header>
  );
}
