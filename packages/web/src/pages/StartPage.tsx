/**
 * 起步页：第一次来、没选过方向的人打开首页时看到的一屏，三种来意三个选择，每个一句话。
 * 选了任何一个就记下「来过了」，以后首页直接是概览；页脚和概览底部留「重新看起步页」（#/start）。
 * 只出现在首页：别人分享的节点或页面链接照常打开，不拦。
 */
import { Icon, type IconName } from '../components/Icon.tsx';
import { useSelection } from '../data/SelectionContext.tsx';
import { href } from '../router.ts';

const CHOICES: { key: string; icon: IconName; title: string; desc: string; to: string; cta: string }[] = [
  {
    key: 'mine',
    icon: 'target',
    title: '我有专业方向',
    desc: '勾选您熟悉的领域或学问，之后按方向看哪些节点和您有关、它们大概在哪几年。',
    to: href('select', { first: 1 }),
    cta: '去选方向',
  },
  {
    key: 'future',
    icon: 'flag',
    title: '我关心某种未来',
    desc: '从一个终局往回看：要走到那里，先得跨过哪些门槛。',
    to: href('endings'),
    cta: '看终局',
  },
  {
    key: 'look',
    icon: 'compass',
    title: '先随便看看',
    desc: '先看整张图的概览：有多少节点、分几类、哪些年份最密。',
    to: href(''),
    cta: '看概览',
  },
];

export function StartPage() {
  const { markOnboarded } = useSelection();
  return (
    <div className="page page-start">
      <header className="start-head">
        <div className="kicker">奇点纪元情景图谱</div>
        <h1>您想从哪里看起？</h1>
        <p className="lead">这张图写的是 2026 年往后三十年可能发生的事，以及它们之间谁是谁的前提。挑一种看法开始，之后随时可以在顶栏换。</p>
      </header>
      <ul className="plain start-choices">
        {CHOICES.map((c) => (
          <li key={c.key}>
            <a className="start-choice" href={c.to} onClick={() => markOnboarded()} data-choice={c.key}>
              <span className="start-icon" aria-hidden="true">
                <Icon name={c.icon} size={22} />
              </span>
              <span className="start-title">{c.title}</span>
              <span className="start-desc">{c.desc}</span>
              <span className="start-cta">
                {c.cta}
                <Icon name="arrow-right" size={16} />
              </span>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
