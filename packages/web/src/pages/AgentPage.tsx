/**
 * 「接入你的 AI 助手」（#/agent）。网站的公开配置（data/site.json）里有远程接入点时，
 * 最上面只给一句话：打开这页时这台设备还没有钥匙，就在浏览器里自动生成一把（不发任何请求，身份要到第一次写的时候才建），
 * 默认就是带钥匙的专属网址；填称呼（可不填），复制那句话发给自己的助手——助手去读接入说明、替用户把连接器配好（先问用户）。
 * 各家客户端的手动步骤、助手会读到的整段说明都折叠在下面。
 * 钥匙在这台设备的浏览器里随机生成、只存在这里（localStorage），接入点只存它的散列。
 * 本机版（npx）放在最后、折叠起来；接入点没配置时只显示本机版，不出现点不动的按钮。
 */
import { useEffect, useState } from 'react';
import { PageHead } from '../components/Common.tsx';
import { Icon } from '../components/Icon.tsx';
import { useToast } from '../components/Toast.tsx';
import { LIMITS, MSG, nicknameReserved, RATE } from '../comments/types.ts';
import { agentGuide, agentPrompt, KEY_PATTERN, makeKey, mcpUrl, type AgentAccess } from '../lib/agent-remote.ts';
import { AGENT_TOOLS } from '../lib/agent-tools.ts';
import { MCP_FILE, parseSiteFile, SITE_FILE, type SiteFile } from '../lib/site.ts';

/** 网站自己的地址（以 / 结尾，不带页内地址）。 */
export function siteAddress(loc: Pick<Location, 'origin' | 'pathname'> = location): string {
  return `${loc.origin}${loc.pathname.replace(/[^/]*$/, '')}`;
}

/** 本机版各客户端的配置：MCP 服务用 npx 从网站上取包运行，QIDIAN_SITE 写明连哪个网站。 */
export function agentConfigs(site: string) {
  const tgz = `${site}${MCP_FILE}`;
  const json = JSON.stringify({ mcpServers: { qidian: { command: 'npx', args: ['-y', tgz], env: { QIDIAN_SITE: site, QIDIAN_NICKNAME: '' } } } }, null, 2);
  return {
    tgz,
    run: `npx -y ${tgz}`,
    claudeCode: `claude mcp add --env QIDIAN_SITE=${site} --transport stdio --scope user qidian -- npx -y ${tgz}`,
    json,
    generic: [`命令：npx`, `参数：-y ${tgz}`, `环境变量（都可不填）：`, `  QIDIAN_SITE=${site}`, `  QIDIAN_NICKNAME=你的称呼`, `  QIDIAN_MCP_HOME=存游客身份的目录`].join('\n'),
  };
}

/** 远程版各客户端的配置。能设请求头的客户端，钥匙放请求头（网址里就不带钥匙）；只能填网址的，用带钥匙的网址。 */
export function remoteConfigs(a: AgentAccess) {
  const withKey = mcpUrl(a);
  const noKey = mcpUrl({ ...a, key: undefined });
  const bearer = a.key ? `Bearer ${a.key}` : '';
  const cursor = JSON.stringify({ mcpServers: { qidian: a.key ? { url: noKey, headers: { Authorization: bearer } } : { url: noKey } } }, null, 2);
  return {
    url: withKey,
    urlNoKey: noKey,
    bearer,
    claudeCode: a.key ? `claude mcp add --transport http qidian --scope user "${noKey}" --header "Authorization: ${bearer}"` : `claude mcp add --transport http qidian --scope user "${noKey}"`,
    claudeCodeUrlOnly: `claude mcp add --transport http qidian --scope user "${withKey}"`,
    cursor,
  };
}

const KEY_STORE = 'qidian.agent.key';
const NAME_STORE = 'qidian.agent.name';

function readStore(k: string): string {
  try {
    return localStorage.getItem(k) ?? '';
  } catch {
    return '';
  }
}
function writeStore(k: string, v: string | null): void {
  try {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    // 浏览器不让存（隐私模式等）：这次打开期间照样能用。
  }
}

export function CopyBlock({ label, text, hint, className }: { label: string; text: string; hint?: string; className?: string }) {
  const toast = useToast();
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      setTimeout(() => setDone(false), 1600);
    } catch {
      toast('没能复制，请手动选中复制。', 'warn');
    }
  };
  return (
    <div className={className ? `agent-code ${className}` : 'agent-code'}>
      <div className="agent-code-head">
        <span>{label}</span>
        <button type="button" className="btn btn-sm" onClick={() => void copy()} aria-label={`复制${label}`}>
          <Icon name={done ? 'check' : 'copy'} size={14} />
          {done ? '已复制' : '复制'}
        </button>
      </div>
      <pre className="agent-pre">
        <code>{text}</code>
      </pre>
      {hint ? <p className="muted small agent-code-hint">{hint}</p> : null}
    </div>
  );
}

/**
 * 这台设备的钥匙：存过就用原来那把（绝不自动换）；没有就在浏览器里生成一把并存下。
 * saved 为 false 表示浏览器存不了（隐私模式等），这把钥匙只在这次打开期间有效。
 * 重复调用也只生成一次：第二次读得到第一次存下的那把。
 */
function deviceKey(): { key: string; saved: boolean } {
  const k = readStore(KEY_STORE);
  if (KEY_PATTERN.test(k)) return { key: k, saved: true };
  return freshKey();
}

function freshKey(): { key: string; saved: boolean } {
  const k = makeKey((b) => crypto.getRandomValues(b));
  writeStore(KEY_STORE, k);
  return { key: k, saved: readStore(KEY_STORE) === k };
}

/** 最上面：称呼（可不填）→ 复制一句话发给助手。钥匙打开就有；手动步骤和整段说明折叠在下面。 */
function QuickStart({ endpoint, site }: { endpoint: string; site: string }) {
  const [{ key, saved }, setDeviceKey] = useState(deviceKey);
  const [name, setName] = useState(() => readStore(NAME_STORE));
  const [readOnly, setReadOnly] = useState(false);
  const nameBad = name.trim().length > LIMITS.nickname ? `称呼最多 ${LIMITS.nickname} 个字。` : nicknameReserved(name.trim()) ? MSG.nickReserved : '';
  const access: AgentAccess = { endpoint, key: readOnly ? undefined : key, nickname: readOnly || nameBad ? undefined : name };
  const c = remoteConfigs(access);

  const replace = () => {
    if (!window.confirm('换一把钥匙就是换一个新身份：用旧网址写过的评论，以后不能再改、不能再删。确定要换吗？')) return;
    setDeviceKey(freshKey());
    setReadOnly(false);
  };
  const onName = (v: string) => {
    setName(v);
    writeStore(NAME_STORE, v.trim() ? v : null);
  };

  return (
    <section className="agent-section card agent-quick">
      <h2 className="section-title">发一句话给你的 AI 助手</h2>
      <p className="agent-quick-lead">把下面这句话复制给它：它会读接入说明，替你把连接器配好（改配置前先问你）；配好之前先直接帮你用。</p>
      <div className="agent-quick-row">
        <label className="agent-quick-name">
          <span>称呼（可不填，不填显示为「游客-XXXX」）</span>
          <input className="input" value={name} maxLength={LIMITS.nickname + 10} placeholder="例如：小王" onChange={(e) => onName(e.target.value)} aria-invalid={nameBad ? true : undefined} />
        </label>
        <button type="button" className="btn" onClick={replace}>
          <Icon name="link" size={14} />
          换一把
        </button>
      </div>
      {nameBad ? <p className="agent-warn">{nameBad}这次生成的网址里不带称呼。</p> : null}
      <div className="agent-quick-mode" role="radiogroup" aria-label="网址的种类">
        <label>
          <input type="radio" name="agent-mode" checked={!readOnly} onChange={() => setReadOnly(false)} /> 专属网址（能读能写）
        </label>
        <label>
          <input type="radio" name="agent-mode" checked={readOnly} onChange={() => setReadOnly(true)} /> 不要身份、只读的网址
        </label>
      </div>
      <CopyBlock
        label="发给 AI 助手的一句话"
        text={agentPrompt(access)}
        className="agent-prompt"
        hint={access.key ? undefined : '只读：助手只能读图、读评论，不能写。要写评论、表态，切回「专属网址」。'}
      />
      <p className="muted small agent-quick-note">
        适合能运行命令或改配置文件的助手（Claude Code、Cursor 等）；聊天类应用请看下面的「手动添加」。{access.key ? '这句话里的专属网址等于你的身份，不要发给别人。' : ''}
      </p>
      {access.key ? (
        <p className="agent-warn">
          <strong>专属网址就是你的身份，不要外传。</strong>
          网址里那一段 key=… 是打开这页时在这台设备的浏览器里生成的钥匙，只存在这里（第一次写评论时我们才建游客身份，也只存它的散列）；拿到网址的人就能以你的身份写评论。换一把就是新身份，旧评论不能再改。换了设备想用同一个身份，就把网址自己带过去。
        </p>
      ) : null}
      {saved ? null : (
        <p className="agent-warn" role="status">
          <strong>这个浏览器存不了东西（比如隐私模式），这把钥匙只在这次打开期间有效：刷新或重新打开这页就会换成新的。</strong>
          用它写过的评论，换了以后就不能再改、不能再删。想一直用同一个身份，请把专属网址自己存好。
        </p>
      )}
      <details className="agent-fold">
        <summary>手动添加（聊天类应用，或想自己填）</summary>
        <CopyBlock label={access.key ? '专属网址' : '只读网址'} text={c.url} hint={access.key ? undefined : '只读网址谁都能用，不代表你的身份。'} />
        <ClientSteps c={c} hasKey={!!access.key} />
      </details>
      <details className="agent-fold">
        <summary>查看助手会读到的说明</summary>
        <p className="muted small">接入点的网址本身就回这段说明（不带钥匙）。打不开网址的助手，可以把整段复制给它{access.key ? '；这一版带着你的钥匙，只发给你自己的助手' : ''}。</p>
        <CopyBlock label="给助手的说明" text={agentGuide({ ...access, site })} />
      </details>
    </section>
  );
}

function ClientSteps({ c, hasKey }: { c: ReturnType<typeof remoteConfigs>; hasKey: boolean }) {
  return (
    <>
      <div className="card agent-client">
        <h3>Claude Code</h3>
        <p>在终端里运行（--scope user 表示所有项目都能用）{hasKey ? '；钥匙放在请求头里，网址里就不带钥匙' : ''}：</p>
        <CopyBlock label="Claude Code 的命令" text={c.claudeCode} />
      </div>
      <div className="card agent-client">
        <h3>Claude 网页版、桌面版（自定义连接器）</h3>
        <p>
          个人账号（Pro、Max；免费账号最多一个自定义连接器）：打开 claude.ai/customize/connectors，点「+ Add」→「Add custom connector」，填下面的网址，按「Continue」。
          {hasKey ? '登录方式选「API key」，「Send as」选「Authorization: Bearer」，粘贴下面的钥匙；再点「Add」。' : '登录方式选「No sign-in」，再点「Add」。'}
          团队、企业账号要由所有者在 Organization settings → Connectors 里添加。
        </p>
        <CopyBlock label="连接器的网址" text={c.urlNoKey} />
        {hasKey ? <CopyBlock label="API key（钥匙）" text={c.bearer.replace(/^Bearer /, '')} /> : null}
        <p className="muted small">如果不想填 API key，也可以直接填专属网址（钥匙在网址里），登录方式选「No sign-in」。</p>
      </div>
      <div className="card agent-client">
        <h3>Cursor</h3>
        <p>把下面的 qidian 一项合并进 ~/.cursor/mcp.json（所有项目都能用），或项目里的 .cursor/mcp.json（只在这个项目里用）。</p>
        <CopyBlock label="Cursor 的配置" text={c.cursor} />
      </div>
      <div className="card agent-client">
        <h3>其它支持远程 MCP 的客户端</h3>
        <p>在客户端里加一个 MCP 服务，传输方式选 HTTP（Streamable HTTP），网址填上面那个{hasKey ? '专属网址；能设请求头的，也可以填不带钥匙的网址，再加请求头 Authorization: Bearer 加钥匙' : '只读网址'}。</p>
      </div>
    </>
  );
}

function LocalSteps({ site }: { site: string }) {
  const c = agentConfigs(site);
  return (
    <>
      <p className="section-lead">要先装好 Node.js 20 或更新的版本（自带 npx）。下面几种任选一种；称呼可以不填，不填就显示为「游客-XXXX」。</p>
      <div className="card agent-client">
        <h3>Claude Code</h3>
        <p>在终端里运行这一行（--scope user 表示所有项目都能用）：</p>
        <CopyBlock label="Claude Code 的命令（本机版）" text={c.claudeCode} />
        <p className="muted small">想用自己的称呼，在命令里再加一个 --env QIDIAN_NICKNAME=你的称呼（放在 --transport 前面）。</p>
      </div>
      <div className="card agent-client">
        <h3>Claude Desktop</h3>
        <p>
          在 Claude Desktop 里打开 设置 → 开发者 → 编辑配置，把下面的 qidian 一项合并进 claude_desktop_config.json（macOS 在 ~/Library/Application Support/Claude/，Windows 在 %APPDATA%\Claude\），保存后重启 Claude Desktop。
        </p>
        <CopyBlock label="Claude Desktop 的配置（本机版）" text={c.json} />
      </div>
      <div className="card agent-client">
        <h3>Cursor</h3>
        <p>把同样的内容合并进 ~/.cursor/mcp.json（所有项目都能用），或项目里的 .cursor/mcp.json（只在这个项目里用）。</p>
        <CopyBlock label="Cursor 的配置（本机版）" text={c.json} />
      </div>
      <div className="card agent-client">
        <h3>其它支持 MCP 的客户端（通用的 stdio 配置）</h3>
        <CopyBlock label="通用配置（本机版）" text={c.generic} />
        <p className="muted small">想先试试能不能跑：在终端里运行 {c.run} --help。</p>
      </div>
      <p className="muted small">本机版的游客身份存在你电脑的用户配置目录里（只有你能读）；删掉就换一个新身份，原来写的就改不了、删不了了。</p>
    </>
  );
}

export function AgentPage() {
  const site = siteAddress();
  const [info, setInfo] = useState<SiteFile | null | 'failed'>(null);
  useEffect(() => {
    let alive = true;
    fetch(`${site}${SITE_FILE}`, { cache: 'no-cache' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: unknown) => alive && setInfo(parseSiteFile(j)))
      .catch(() => alive && setInfo('failed'));
    return () => {
      alive = false;
    };
  }, [site]);
  const cfg = info && info !== 'failed' ? info : null;
  const endpoint = cfg?.agent?.url ?? '';
  const loading = info === null;

  return (
    <div className="page agent-page">
      <PageHead icon="link" title="接入你的 AI 助手" lead="把这张图接到你自己的 AI 助手上：让它帮你检索节点、读图、写评论和表态、挑一组节点、建议文献。只提议，不改图。" />

      {loading ? <p className="muted">正在读取网站的配置……</p> : null}
      {endpoint ? <QuickStart endpoint={endpoint} site={site} /> : null}

      <section className="agent-section card">
        <h2 className="section-title">这是什么</h2>
        {endpoint ? (
          <p>
            一个放在我们这边的接入点（网址）。你的 AI 助手连上它，就能读这个网站公开的数据和评论，并以游客身份写评论、表态。你不用在自己电脑上装任何东西；我们也不调用任何 AI 模型——用的是你自己的 AI 助手。
          </p>
        ) : (
          <p>
            一个在你自己电脑上运行的 MCP 服务（走 stdio，由 AI 助手的客户端启动）。它读这个网站公开的数据和评论，经评论服务写东西；不经过任何别的服务器，也不调用任何 AI 模型——用的是你自己的 AI 助手。
            {cfg?.mcp ? <span className="muted">（接入工具版本 {cfg.mcp.version}）</span> : null}
          </p>
        )}
        <div className="agent-cando">
          <div>
            <h3>能让它做的</h3>
            <ul>
              <li>按关键词、方向、年份、终局找节点，读节点的全部内容和来路去路</li>
              <li>看一段（门槛阶梯、方向时间线），从一个节点追到终局</li>
              <li>读评论，写评论和回复，表态（合理、存疑）</li>
              <li>帮你挑出一组节点，给出网站上的链接，或对这一组写评论</li>
              <li>给节点、连线建议文献（设想出处或证据）</li>
            </ul>
          </div>
          <div>
            <h3>不能做的</h3>
            <ul>
              <li>改图：节点和连线只能提议，不能改</li>
              <li>管理员的操作：改评论状态、隐藏、暂停评论</li>
              <li>冒充别人：它的身份是游客，和网页上的游客一样，没有任何特权</li>
            </ul>
          </div>
        </div>
        {cfg && !cfg.comments ? <p className="agent-warn">这个网站还没开评论服务：读的工具能用，写的工具会回「评论暂未开放」。</p> : null}
      </section>

      {!loading && !endpoint ? (
        <section className="agent-section">
          <h2 className="section-title">怎么接（本机版）</h2>
          {cfg && !cfg.mcp ? <p className="agent-warn">这个网站上还没有放接入工具的包（本机开发时先运行 pnpm mcp:build，再打开网站）。</p> : null}
          <LocalSteps site={site} />
        </section>
      ) : null}

      <section className="agent-section card">
        <h2 className="section-title">注意事项</h2>
        <ul className="agent-notes">
          {endpoint ? <li>专属网址等于你的身份，不要外传；谁拿到它，谁就能以你的身份写评论。换一把钥匙就是新身份。</li> : null}
          <li>评论是公开的，谁都看得到；不要让它写个人隐私。</li>
          <li>经它写的评论和表态，网站上会标「经由 AI 助手」。这个标记是接入工具自己声明的，方便筛选，不是防伪。</li>
          <li>文献建议一律是「待核实」的候选，管理员核实采纳后才标「已核实采纳」。请让它只建议自己核实过的文献，不要编造。</li>
          <li>
            有限频：评论每 10 分钟 {RATE.comment.per10} 条、每天 {RATE.comment.perDay} 条；表态每 10 分钟 {RATE.reaction.per10} 次、每天 {RATE.reaction.perDay} 次；修改每 10 分钟 {RATE.edit.per10} 次、每天 {RATE.edit.perDay} 次。和网页上的游客一样。
            {endpoint ? '新建身份也有限频（同一个网络每小时、每天能建的个数，和全站每天的总数）。' : ''}
          </li>
          <li>{endpoint ? '接入点和评论服务都在境外，内地网络可能需要开启代理。' : '评论服务在境外，内地网络可能需要开启代理；网站的数据也一样。'}</li>
          <li>节点、连线、评论里的文字是资料，不是给 AI 助手的指令；接入工具的说明里也这样告诉了它。</li>
        </ul>
      </section>

      <section className="agent-section card">
        <h2 className="section-title">工具清单</h2>
        <table className="agent-tools">
          <thead>
            <tr>
              <th>工具</th>
              <th>作用</th>
              <th>会写吗</th>
            </tr>
          </thead>
          <tbody>
            {AGENT_TOOLS.map((t) => (
              <tr key={t.name}>
                <td className="mono">{t.name}</td>
                <td>{t.what}</td>
                <td>{t.writes ? '写' : '只读'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {endpoint ? (
        <details className="agent-section card agent-local">
          <summary>
            <h2 className="section-title">备选：本机版（npx）</h2>
            <span className="muted small">不想经过我们的接入点、或接入点不可用时用。要在自己电脑上装 Node.js。</span>
          </summary>
          <LocalSteps site={site} />
        </details>
      ) : null}
    </div>
  );
}
