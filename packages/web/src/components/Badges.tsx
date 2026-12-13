/** 方向、技能标签（可点）；类型、现状、相关度、关系的标签在 ui.tsx，这里沿用旧名字转过去。 */
import { useData } from '../data/DataContext.tsx';
import { directionInfo, skillTitle } from '../lib/model.ts';
import { directionHref, skillHref } from '../router.ts';
import { RelTag, StatusDot, TierChip, TypeChip } from './ui.tsx';

export const TypeBadge = TypeChip;
export const StatusText = StatusDot;
export function TierBadge({ node, short = false }: { node: number; short?: boolean }) {
  return <TierChip node={node} short={short} />;
}
export const RelationLabel = RelTag;

export function DirectionTag({ id, note, tone = 'accent' }: { id: string; note?: string; tone?: 'accent' | 'neutral' }) {
  const { model } = useData();
  const d = directionInfo(model, id);
  const legacyTo = d.legacy?.to.map((t) => directionInfo(model, t).title).join('、');
  return (
    <a className={`tag tag-${tone}`} href={directionHref(id)} title={d.known ? id : undefined}>
      <span className="tag-main">{d.known ? d.title : id}</span>
      <span className="tag-sub">
        {d.known ? id : d.legacy ? `旧编号，待重新归类${legacyTo ? `（去向：${legacyTo}）` : ''}` : '分类表里没有这个编号'}
        {note ? ` ${note}` : ''}
      </span>
    </a>
  );
}

export function SkillTag({ id }: { id: string }) {
  const { model } = useData();
  return (
    <a className="tag tag-outline" href={skillHref(id)}>
      <span className="tag-main">{skillTitle(model, id)}</span>
      <span className="tag-sub">{id}</span>
    </a>
  );
}
