import { useId, useState } from 'react';
import { useData } from '../data/DataContext.tsx';
import { useSelection } from '../data/SelectionContext.tsx';
import { ladderSequence } from '../lib/ladder.ts';
import { thresholdTitle } from '../lib/model.ts';
import { nodeHref } from '../router.ts';
import { Icon } from './Icon.tsx';
import { NodeRow } from './NodeRow.tsx';
import { attachedByRole, RoleBadges, RoleGroups } from './Reading.tsx';
import { Collapse } from './ui.tsx';

/**
 * 节点页上的阶梯步进条：台阶 1 → 2 → 3 → 门槛。走过的一段画成主色的进度线，当前一级是带光圈的圆点，
 * 门槛是紫色的方点。每一级都能点（直接进它的完整页面）。
 */
export function LadderStepper({ node }: { node: number }) {
  const { model } = useData();
  const pos = model.ladderPos[node];
  if (!pos) return null;
  const ladder = model.bundle.ladders[pos.ladder]!;
  const seq = ladderSequence(ladder);
  if (seq.length < 2) return null;
  const b = model.bundle.nodes;
  const at = seq.indexOf(node);
  return (
    <nav className="stepper" aria-label="所在阶梯">
      <div className="stepper-head">
        <Icon name="stairs" size={16} />
        <span className="stepper-title">{thresholdTitle(model, ladder.key)}</span>
        <span className="stepper-progress">
          第 <span className="num">{at + 1}</span> / <span className="num">{seq.length}</span> 级
        </span>
      </div>
      <ol className="stepper-track" style={{ ['--n' as string]: seq.length, ['--progress' as string]: seq.length > 1 ? at / (seq.length - 1) : 0 }}>
        {seq.map((n, k) => {
          const isTh = n === ladder.threshold;
          const state = k < at ? 'done' : k === at ? 'current' : 'todo';
          return (
            <li key={n} className={`step step-${state}${isTh ? ' step-threshold' : ''}`}>
              <a href={nodeHref(b.id[n]!)} data-full="" aria-current={n === node ? 'step' : undefined} title={b.name[n]}>
                <span className="step-dot" aria-hidden="true">
                  {state === 'done' ? <Icon name="check" size={12} /> : null}
                </span>
                <span className="step-no">
                  {isTh ? '门槛' : `台阶 ${k + 1}`}
                  {b.year[n] !== null && b.year[n] !== undefined ? <span className="num"> · {b.year[n]}</span> : null}
                </span>
                <span className="step-name">{b.name[n]}</span>
              </a>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/**
 * 某个门槛节点下的阶梯台阶和挂接事件，展开收起有动画。
 * 挂接事件按挂接角色（后果、信号、反弹、未连）显示成徽标，展开后分组列出。
 */
export function LadderExpand({ thresholdKey, label }: { thresholdKey: string; label?: string }) {
  const { model } = useData();
  const { has, inMine } = useSelection();
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const li = model.bundle.ladders.findIndex((l) => l.key === thresholdKey);
  const steps = li >= 0 ? model.bundle.ladders[li]!.steps : [];
  const roles = attachedByRole(model, thresholdKey);
  const attached = [...roles.values()].flat();
  if (steps.length === 0 && attached.length === 0) return null;
  const relevantCount = has ? [...steps, ...attached].filter(inMine).length : 0;
  return (
    <div className="expander">
      <button type="button" className="expander-btn" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((o) => !o)}>
        <Icon name="chevron-right" size={14} className="chev" />
        <span className="expander-verb">{open ? '收起' : '展开'}</span>
        {label ?? ''}
        {steps.length ? <span className="expander-steps">阶梯 <span className="num">{steps.length}</span> 级</span> : null}
        {attached.length ? <RoleBadges roles={roles} /> : null}
        {has && relevantCount ? <span className="expander-note">其中与我相关 {relevantCount} 个</span> : null}
      </button>
      <Collapse open={open} id={bodyId}>
        <div className="expand-body" data-peek-list="">
          {steps.length ? (
            <>
              {attached.length ? <h4 className="expand-sub">阶梯的台阶</h4> : null}
              <ol className="node-list node-list-compact">
                {steps.map((n, k) => (
                  <NodeRow key={n} node={n} extra={<span className="step-badge">台阶 {k + 1}</span>} />
                ))}
              </ol>
            </>
          ) : null}
          {attached.length ? <RoleGroups roles={roles} /> : null}
        </div>
      </Collapse>
    </div>
  );
}
