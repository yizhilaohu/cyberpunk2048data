/** 推荐清单的完整页：枢纽节点、还缺依据的节点。 */
import { useMemo } from 'react';
import { PageHead, ScopeBar } from '../components/Common.tsx';
import { NodeList, NodeRow } from '../components/NodeRow.tsx';
import { Card, Empty } from '../components/ui.tsx';
import { useData } from '../data/DataContext.tsx';
import { useScope } from '../data/SelectionContext.tsx';
import { topByDegree } from '../lib/graph.ts';
import { href } from '../router.ts';

function NoneInScope() {
  return (
    <div className="list-empty">
      <Empty icon="info" title="范围内没有这样的节点">
        可以在上面把范围换成「再加上下游」或「全图」，或者去 <a href={href('select')}>改我的专业方向</a>。
      </Empty>
    </div>
  );
}

export function HubsPage() {
  const { model } = useData();
  const { keep, active } = useScope();
  const deg = model.bundle.stats.degree;
  const all = model.bundle.stats.hubs;
  const shown = useMemo(() => (active ? topByDegree(model, keep, all.length) : all), [model, keep, active, all]);
  return (
    <div className="page">
      <PageHead
        crumbs={[
          ['概览', href('')],
          ['枢纽节点', undefined],
        ]}
        icon="hub"
        title="枢纽节点"
        lead={`${active ? '范围内' : '全图'}连线最多的 ${shown.length} 个节点。许多链条从它们这里经过，改动它们影响最大，也最值得推敲。`}
      />
      <ScopeBar />
      <Card flush>
        {shown.length ? <NodeList nodes={shown} limit={50} render={(n) => <NodeRow key={n} node={n} extra={<span className="degree num">{deg[n]} 条线</span>} />} /> : <NoneInScope />}
      </Card>
    </div>
  );
}

export function MissingBasisPage() {
  const { model } = useData();
  const { keep } = useScope();
  const deg = model.bundle.stats.degree;
  const all = useMemo(() => [...model.bundle.stats.missingBasis].sort((a, b) => (deg[b] ?? 0) - (deg[a] ?? 0) || a - b), [model, deg]);
  const shown = all.filter(keep);
  const label = model.fieldLabel.get('status_basis') ?? '现状的依据';
  return (
    <div className="page">
      <PageHead
        crumbs={[
          ['概览', href('')],
          ['还缺依据的节点', undefined],
        ]}
        icon="info"
        title="还缺依据的节点"
        lead={`这些节点的「${label}」还空着（或只写了「待补」），没有出处说明它现在走到了哪一步。您熟悉其中哪一个，能补一条出处吗？连线多的排在前面，补上它们最有用。`}
      />
      <ScopeBar total={all.length} shown={shown.length} />
      <Card flush>
        {shown.length ? <NodeList nodes={shown} limit={50} render={(n) => <NodeRow key={n} node={n} extra={<span className="degree num">{deg[n]} 条线</span>} />} /> : <NoneInScope />}
      </Card>
    </div>
  );
}
