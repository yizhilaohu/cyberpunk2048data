"""时间顺序修正：生成补丁，让所有前提、促进、抑制线都从早到晚（终点粗略年份不早于起点），并消除前提促进环。

    python3 scripts/fix/time_order/plan.py        # 在修正前的 data/graph/ 上生成 patch.jsonl 和两份记录
    python3 scripts/fix/patch.py scripts/fix/time_order/patch.jsonl   # 落补丁（只用标准库）

生成补丁要 numpy 和 scipy（最小调整年份是一个线性规划）；落补丁不要。这个脚本不改 data/graph/。

输入（都在本目录）：
  decisions.jsonl  267 条颠倒的线，每条由代理逐条判断（字段见 README）：
    keep_shift  机制成立，只是年份估得不准：交给下面的最小调整；调不开的按代理给的后备办法（fallback）处理。
    retarget    机制作用在终点的更晚阶段或后果上：删旧线，新建一条指向更晚节点的线（细化自旧线）。
    reverse     箭头画反了：删旧线，新建一条从早到晚的线（细化自旧线）。
    delete      连得牵强、或同样的联系已有别的线表达：删线，记墓碑。
  persistent.jsonl 颠倒的线里终点是持续型节点的促进线、抑制线，由代理再看一遍：
    maintain    这条线作用在终点能否一直保持上（维持线），原样保留，不算颠倒；
    keep        仍按 decisions.jsonl 处理；
    both        原线作为维持线保留，同时按 decisions.jsonl 的改接或反向再加一条线。
  repair.jsonl     删线后没了去路的节点，由代理补的出线（可以没有这个文件）。

持续型节点：注意栏以“持续型”开头（和 packages/graph-core/src/validate/context.ts 的 isPersistent 一致）。
它的年份是开始成立的年份，成立后要一直保持到 2055 年底。终点是持续型节点、起点更晚的促进线和抑制线是维持线：
体检不算颠倒、不算进前提促进环，最小调整也不拿它们当约束。

最小调整：在下面的约束下，使加权年份改动之和最小（原有节点权重 3，终点节点 5，其余 1）：
  所有保留的线都从早到晚；阶梯台阶按序且不晚于门槛；“门槛达成后 X 年内”的事件落在窗口里；
  已达成（2026 年及以前）和起点锚不动；终点节点不动，原有节点最多动 2 年，其余最多 3 年；
  达成标准里写明的年份（“2035 年及以后”“2046–2049 年间”“到 2040 年”）和 MANUAL_BOUNDS 不能越出；
  年份移出节点原来写的区间，每年再加代价 2（能在区间里调开就不移出去）。
keep_shift 的线先作为软约束（违反一年代价 5）求一遍，调不开的按后备办法处理，再把留下的线全作为硬约束重求一遍。
年份移出原区间时，区间跟着平移；还在原区间里的，区间不动。
"""
import collections
import json
import os
import re
import sys

import numpy as np
from scipy.optimize import linprog
from scipy.sparse import lil_matrix

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from patch import Graph, diff, natural_key, read_jsonl, summary, write_jsonl  # noqa: E402

TODAY = '2026-12-25'
TAG = '时间顺序修正'
UNREVIEWED = '未经独立复核'
CAP_TERMINAL, CAP_ORIGINAL, CAP_OTHER = 0, 2, 3
SOFT_COST = 1000.0  # keep_shift 线违反一年的代价：远高于挪年份的代价，只要在上限内调得开就保留（独立复核 S1）
RANGE_COST = 2.0   # 年份移出原区间，每年再加的代价
PUSH = ('前提', '促进')

# 环里只有原本同一年互相推动的线（没有 keep_shift 线）时，手动决定删哪条
MANUAL_CYCLE_DELETE = {
    'E10406': 'N272（处方数字疗法获批进入报销）与 N271（可穿戴数据预测渴求或复吸）同在 2030 年互相促进，成环；'
              '保留“预测能力 → 获批疗法”这条（E10192），删去反向这条',
}
# 环里有几条 keep_shift 线时，先放弃这些（第 2 组代理建议：保留 E10340 这条直接的世贸承诺，放弃 E307）
CYCLE_PREFER = {'E307'}
# 达成标准里没有写成年份、但代理核对后指出的下限
MANUAL_BOUNDS = {
    'N160': (2030, None, '从 2025 年 4 月起连续执行五年以上，最早 2030 年'),
    'N216': (2030, None, '从 2026 年起连续五年都有检出，最早 2030 年'),
    'N055': (2032, None, '依据写明 2022 年起，须连续执行十年以上，最早 2032 年（独立复核 B1）'),
    'N184': (2032, 2032, '年份按 WMO 对 2015–2034 年平均升温的中心估计推出，注意栏写明，不动（独立复核 S3）'),
}
# 独立复核（2026-12-25）对第一轮决定的改动
REVIEW_OVERRIDES = {
    'E10005': ('fallback', '按代理自己的说法这是管制早期的作用，不该把 N055 提前到“连续十年”之前（复核 B1）'),
    'E446': ('fallback', '这条线自己的注意栏说按现有年份 N179 先达成，不该把 N179 推后（复核 S3）'),
    'E1137': ('fallback', 'N352 要求禁令已适用 5 年以上，2038 年生效的条约不能促成它（复核 S3）'),
    'E13152': ('relation', '前提', 'N4834 的达成标准以 N222 成立为前提，反向线应是前提线（复核）'),
}
# 独立复核对第二轮（持续型）决定的改动
PERSIST_OVERRIDES = {
    'E311': ('keep', '原理由写的是立法怎么出现，不是维持；只留第一轮改接的线（复核 S6）'),
    'E12151': ('both', '原理由写的就是把年袭击数“维持在 100 起以上”，作为维持线保留，同时保留第一轮的反向线（复核 S4）'),
    'E13156': ('both', '原理由写的是“维持该条款的实际适用”，作为维持线保留，同时保留第一轮的反向线；否则 N4836 成为死路（复核 S5）'),
}
# 删线后没了来路（一条入线都没有）的节点：按复核意见补来路
CAUSE_REPAIRS = [
    ('N4672', 'N3739', '促进', '先进 AI 芯片按国别出口许可已连续执行五年，受管制方进口先进芯片和设备持续受限，两个阵营之间的先进芯片和设备贸易更可能降到 2025 年的八成以下。'),
    ('N4600', 'N3098', '促进', '主要经济体的大城市因水源枯竭定时停水数月以后，扩大可替代水源的压力上升，国家更可能为间接饮用回用制定统一标准。'),
]
# 注意栏里“持续型”不在开头的持续型节点：把这句挪到开头（体检只认开头的“持续型”）。
# N319、N292 写的是“不标持续型”，N4796、N4797 写的是“连向持续型终点”，都不是持续型，不动。
NOTE_FIXES = {
    'N322': ('现状按现行法律记已达成。N319 达成时本节点须仍成立，持续型。按终局定义的措辞要求，只客观陈述各国公开法规的差异，不作评价。',
             '持续型：N319 达成时本节点须仍成立。现状按现行法律记已达成。按终局定义的措辞要求，只客观陈述各国公开法规的差异，不作评价。'),
    'N008': ('规则类；岔路口：和 N010（不看就业的基本生活保障建成）互斥，N007 之后没建成托底就走向“D3 大失业”；持续型',
             '持续型；规则类；岔路口：和 N010（不看就业的基本生活保障建成）互斥，N007 之后没建成托底就走向“D3 大失业”'),
    'N039': ('社会类；持续型（要保持到 2045 年以后）', '持续型（要保持到 2045 年以后）；社会类'),
    'N053': ('现状本来就是这样，这条看的是“一直没改善”；持续型', '持续型；现状本来就是这样，这条看的是“一直没改善”'),
    'N058': ('拿不准前提还是促进；年份是“从这年起每年都要成立”；持续型（要保持）',
             '持续型（要保持）；拿不准前提还是促进；年份是“从这年起每年都要成立”'),
    'N345': ('现状按已发表的统计记已起步。持续型（2035 年前后仍须成立）。以美国市场为代表，因其获批产品数量最多、统计最全。',
             '持续型（2035 年前后仍须成立）。现状按已发表的统计记已起步。以美国市场为代表，因其获批产品数量最多、统计最全。'),
    'N012': ('三个终局共用的背景条件；“D1 共同繁荣”的定义没提决策权分散，所以没挂；持续型（要保持到 2055）；其他来路待补（治理与权力组）',
             '持续型（要保持到 2055）；三个终局共用的背景条件；“D1 共同繁荣”的定义没提决策权分散，所以没挂；其他来路待补（治理与权力组）'),
    'N403': ("替代原先复用的 N330，对应定义中的“社会整体处境维持”。持续型：以 2055 年底前最近一次公布值判定，中途短期下降后回升的仍算维持。HDI 已含预期寿命，N330 所查的健康一面包含在内；HDI 不反映国内分配，生计分布由公共池 N009 等节点另查。现状按全球 HDI 已回到历史高位判“已起步”（属已有的大规模进展，不受粗略年份晚于 2040 年的限制），不往回推。挂年表技术方向较勉强，按社会类节点的规矩挂 G06。草稿取值。",
             "持续型：以 2055 年底前最近一次公布值判定，中途短期下降后回升的仍算维持。替代原先复用的 N330，对应定义中的“社会整体处境维持”。HDI 已含预期寿命，N330 所查的健康一面包含在内；HDI 不反映国内分配，生计分布由公共池 N009 等节点另查。现状按全球 HDI 已回到历史高位判“已起步”（属已有的大规模进展，不受粗略年份晚于 2040 年的限制），不往回推。挂年表技术方向较勉强，按社会类节点的规矩挂 G06。草稿取值。"),
}
PERSISTENT_MARK = '持续型'
# 注意栏里写着“年份颠倒”的叙述性文字，修正后已过时（复核 S8）
NOTE_TEXT_FIXES = [
    ('edge', 'E1093', 'N338 为持续型状态，年份颠倒只标出', 'N338 为持续型状态，这是维持线，不算年份颠倒'),
    ('edge', 'E1099', 'N339 为持续型状态，年份颠倒只标出', 'N339 为持续型状态，这是维持线，不算年份颠倒'),
    ('node', 'N111', '唯一的促进来路 E236 年份颠倒（另有 N166 经 E312 抑制本节点）',
     '原来唯一的促进来路 E236 年份颠倒，已删；现在的来路是 N3110 的前提线（E10485），另有 N166 经 E312 抑制本节点'),
    ('node', 'N155', '唯一来路 E311 年份颠倒；', '原来唯一的来路 E311 年份颠倒，时间顺序修正时改接到 N7005（现在另有 N7003、N7004、N166 等来路）；'),
]

# 状态已达成、年份却晚于现在的阶梯台阶：依据里写明已在 2025 年达成，按已达成节点的通行写法改成 2026 年、区间 2026–2026。
# （N012、N039、N058 也是“已达成却晚于现在”，但它们是“到某年仍然成立”的持续状态，留给终局走向那一步处理。）
MANUAL_YEARS = {
    'N3662': (2026, 2026, 2026, '状态为已达成，依据是英国《2025 年数据（使用和访问）法》已获御准，年份应不晚于现在'),
    'N3676': (2026, 2026, 2026, '状态为已达成，依据是 2025 年发表的司美格鲁肽治疗酒精使用障碍随机对照试验，年份应不晚于现在'),
}
LOWER = re.compile(r'(20[2-5]\d)\s*年(?:\s*\d+\s*月(?:\s*\d+\s*日)?)?\s*(?:及|或)?\s*(?:以后|之后|起)')
BETWEEN = re.compile(r'(20[2-5]\d)\s*[–—-]\s*(20[2-5]\d)\s*年间')
AT = re.compile(r'(?:^|[，。；、\s（(])(?:到|截至|截止)\s*(20[2-5]\d)\s*年(?:底|末)?')


def strip_reversed_tags(note):
    """把“年份颠倒”“年份颠倒（说明）”这样的标记句从注意栏里去掉；句中别的位置出现的“年份颠倒”不动。"""
    out, removed = [], []
    i, n, seg_start = 0, len(note), True
    while i < n:
        if seg_start and note.startswith('年份颠倒', i):
            j = i + 4
            if j < n and note[j] == '（':
                depth, k = 0, j
                while k < n:
                    if note[k] == '（':
                        depth += 1
                    elif note[k] == '）':
                        depth -= 1
                        if depth == 0:
                            break
                    k += 1
                j = min(k + 1, n)
            m = j
            while m < n and note[m] == ' ':
                m += 1
            if m == n or note[m] in '；;。，,':
                removed.append(note[i:j])
                i = m + 1
                continue
        ch = note[i]
        out.append(ch)
        seg_start = ch in '；;。' or (seg_start and ch == ' ')
        i += 1
    return ''.join(out).strip().rstrip('；;。，, ').strip(), removed


def push_sccs(edges, skip=lambda e: False):
    """只沿前提线和促进线的强连通分量（多于一个节点的），迭代版 Tarjan；skip(e) 为真的线不算（维持线）。"""
    out = collections.defaultdict(list)
    for e in edges.values():
        if e['relation'] in PUSH and e['from'] != e['to'] and not skip(e):
            out[e['from']].append((e['to'], e['id']))
    index, low, on, stack, res = {}, {}, set(), [], []
    counter = [0]
    for root in sorted(out, key=natural_key):
        if root in index:
            continue
        work = [(root, 0)]
        while work:
            v, i = work.pop()
            if i == 0:
                index[v] = low[v] = counter[0]
                counter[0] += 1
                stack.append(v)
                on.add(v)
            succ = out.get(v, [])
            if i < len(succ):
                work.append((v, i + 1))
                w = succ[i][0]
                if w not in index:
                    work.append((w, 0))
                elif w in on:
                    low[v] = min(low[v], index[w])
                continue
            if low[v] == index[v]:
                comp = []
                while True:
                    w = stack.pop()
                    on.discard(w)
                    comp.append(w)
                    if w == v:
                        break
                if len(comp) > 1:
                    res.append(set(comp))
            if work:
                u = work[-1][0]
                low[u] = min(low[u], low[v])
    return [(c, [eid for u in c for (w, eid) in out.get(u, []) if w in c]) for c in res]


def main():
    base = Graph()
    g = base.copy()
    nodes, edges, tombstones = g.nodes, g.edges, g.tombstones
    terminal = {t for d in g.endings for t in d['nodes']}
    decisions = {d['edge']: d for d in read_jsonl(os.path.join(HERE, 'decisions.jsonl'))}
    rp = os.path.join(HERE, 'repair.jsonl')
    repairs = read_jsonl(rp) if os.path.exists(rp) else []
    pp = os.path.join(HERE, 'persistent.jsonl')
    persist_dec = {d['edge']: dict(d) for d in read_jsonl(pp)} if os.path.exists(pp) else {}
    for eid, (k, why) in PERSIST_OVERRIDES.items():
        pd = persist_dec[eid]
        pd['rationale'] = f"{pd['rationale']}（复核改为 {k}：{why}）"
        pd['decision'] = k
    maint_ids = {eid for eid, pd in persist_dec.items() if pd['decision'] in ('maintain', 'both')}   # 代理认定的维持线
    # 代理理由里提到的连线编号必须是修正前已有的线：新线的编号每次生成都可能不同，写进记录会指错（复核 B2）
    first_new = g.next_id('E')
    for src in (decisions, persist_dec):
        for eid, d in src.items():
            bad = [x for x in re.findall(r'E(\d+)', d.get('rationale', '') + d.get('new_reason', '')) if int(x) >= first_new]
            if bad:
                sys.exit(f'{eid} 的理由里提到了新线的编号 {bad}：改成写两端节点')
    for k, (old_note, new_note) in NOTE_FIXES.items():
        v = nodes[k]
        if v.get('note') != old_note:
            sys.exit(f'{k} 的注意栏和 NOTE_FIXES 记的原文不一致（是不是已经落过补丁？）')
        v['note'] = new_note
        rec = v.get('change_log') or ''
        v['change_log'] = (rec + '；' if rec else '') + f'{TAG}（{TODAY}）：把注意栏里的“持续型”挪到开头（体检按开头的“持续型”认持续型节点），文字未改'

    def persistent(k):
        return (nodes[k].get('note') or '').lstrip().startswith(PERSISTENT_MARK)

    def is_maintenance(e, years):
        return e['relation'] in ('促进', '抑制') and persistent(e['to']) and years[e['from']] > years[e['to']]
    for k, (yy, lo, hi, why) in MANUAL_YEARS.items():
        v = nodes[k]
        if v['status'] != '已达成' or v['year'] <= 2026:
            sys.exit(f'{k} 已经不是“已达成却晚于现在”，MANUAL_YEARS 需要更新')
        old = f"{v['year']}（区间 {v.get('year_min')}–{v.get('year_max')}）"
        v['year'], v['year_min'], v['year_max'] = yy, lo, hi
        rec = v.get('change_log') or ''
        v['change_log'] = (rec + '；' if rec else '') + f'{TAG}（{TODAY}）：粗略年份原为 {old}，{why}，改为 {yy}（区间 {lo}–{hi}）；{UNREVIEWED}'
    year0 = {k: n['year'] for k, n in nodes.items()}
    next_edge = [g.next_id('E')]
    log = []

    def new_edge_id():
        eid = f'E{next_edge[0]}'
        next_edge[0] += 1
        return eid

    def append_log(rec, text):
        old = rec.get('change_log') or ''
        rec['change_log'] = f'{old}；{text}' if old else text

    def drop_reversed_tag(rec):
        """去掉注意栏里作为标记的“年份颠倒”（可带括号说明，须在一句的开头、到句末为止），返回去掉的原文。"""
        note = rec.get('note')
        if not note or '年份颠倒' not in note:
            return []
        new, removed = strip_reversed_tags(note)
        if removed:
            if new:
                rec['note'] = new
            else:
                rec.pop('note', None)
        return removed

    def tombstone(e, why):
        tombstones.append({'kind': '连线', 'id': e['id'], 'content': f"{e['from']} {e['relation']} {e['to']}", 'action': '删除',
                           'change_log': f'{TAG}（{TODAY}）：{why}', 'source': TAG})

    def exists(a, rel, b):
        return any(x['from'] == a and x['to'] == b and x['relation'] == rel for x in edges.values())

    def make_edge(a, b, rel, reason, purpose, change_log, refined_from=None):
        if exists(a, rel, b):
            return None
        ne = {'id': new_edge_id(), 'from': a, 'relation': rel, 'to': b, 'reason': reason, 'basis': '待补', 'basis_type': '无依据',
              'counterexample': '待补', 'note': '依据待补', 'group': nodes[a]['group'], 'change_log': change_log,
              'purpose': purpose, 'evidence_strength': '逐条看'}
        if refined_from:
            ne['refined_from'] = refined_from
        edges[ne['id']] = ne
        return ne

    def has_basis(e):
        return e.get('basis_type') not in (None, '', '无依据') and (e.get('basis') or '').strip() not in ('', '待补')

    def old_basis(e):
        return f"；原依据（{e.get('basis_type')}）：{e.get('basis')}" if has_basis(e) else ''

    def retarget_purpose(e, target):
        # 主干只用于门槛之间、阶梯只用于阶梯上：改接到别的节点就是跨接（复核 S11）
        p = e.get('purpose') or '跨接'
        if p == '阶梯' or (p == '主干' and nodes[target].get('node_type') != '门槛'):
            return '跨接'
        return p

    def carry_basis(ne, e):
        # 改接是同一机制作用在更晚的节点上：原依据沿用过来，注明待核对（复核 S7）；反向不沿用
        if has_basis(e):
            ne['basis'], ne['basis_type'] = e['basis'], e['basis_type']
            ne['note'] = f"依据沿用自 {e['id']}（原线 {e['from']} {e['relation']} {e['to']}），待核对"

    def apply_alternative(e, d, kind, target=None, reason=None, relation=None, keep_original=False):
        rat = d.get('rationale', '')
        new_log = f'{TAG}新增（{TODAY}，细化自 {e["id"]}；{UNREVIEWED}）'
        if keep_original:      # both：原线作为维持线留着，只加新线
            if kind == 'retarget':
                ne = make_edge(e['from'], target, e['relation'], reason, retarget_purpose(e, target), new_log, e['id'])
                if ne is not None:
                    carry_basis(ne, e)
            else:
                ne = make_edge(e['to'], e['from'], relation, reason, '跨接', new_log, e['id'])
            if ne is not None:
                ne['agent_reason'] = f'代理（{TAG}）：{rat}'
                log.append({'edge': e['id'], 'action': '加线（原线作为维持线保留）', 'new_edge': ne['id'], 'why': rat})
            return
        if kind == 'delete':
            del edges[e['id']]
            tombstone(e, f"{e['from']}（{year0[e['from']]}）晚于 {e['to']}（{year0[e['to']]}），年份颠倒；代理判断：{rat}；{UNREVIEWED}{old_basis(e)}")
            log.append({'edge': e['id'], 'action': '删除', 'why': rat})
        elif kind == 'retarget':
            ne = make_edge(e['from'], target, e['relation'], reason, retarget_purpose(e, target), new_log, e['id'])
            del edges[e['id']]
            if ne is None:
                tombstone(e, f"年份颠倒；改接到 {target} 时发现已有同样的线，只删旧线；代理判断：{rat}；{UNREVIEWED}{old_basis(e)}")
                log.append({'edge': e['id'], 'action': '删除（改接目标已有同样的线）', 'to': target, 'why': rat})
            else:
                carry_basis(ne, e)
                ne['agent_reason'] = f'代理（{TAG}）：{rat}'
                tombstone(e, f"年份颠倒；改接为 {ne['id']}（{e['from']} → {target}）；代理判断：{rat}；{UNREVIEWED}{old_basis(e)}")
                log.append({'edge': e['id'], 'action': '改接', 'new_edge': ne['id'], 'to': target, 'why': rat})
        elif kind == 'reverse':
            ne = make_edge(e['to'], e['from'], relation, reason, '跨接', new_log, e['id'])
            del edges[e['id']]
            if ne is None:
                tombstone(e, f"年份颠倒；反向的线已存在，只删旧线；代理判断：{rat}；{UNREVIEWED}{old_basis(e)}")
                log.append({'edge': e['id'], 'action': '删除（反向已有）', 'why': rat})
            else:
                ne['agent_reason'] = f'代理（{TAG}）：{rat}'
                tombstone(e, f"年份颠倒；反向改为 {ne['id']}（{e['to']} {relation} {e['from']}）；代理判断：{rat}；{UNREVIEWED}{old_basis(e)}")
                log.append({'edge': e['id'], 'action': '反向', 'new_edge': ne['id'], 'why': rat})
        else:
            raise ValueError(kind)

    def fallback(e, d, years):
        fb = d.get('fallback', 'delete')
        if isinstance(fb, dict) and fb.get('retarget') and years[fb['retarget']] >= years[e['from']]:
            apply_alternative(e, d, 'retarget', fb['retarget'], fb['reason'])
        else:
            apply_alternative(e, d, 'delete')

    # ---- 1. 逐条按决定处理颠倒的线 ----
    inverted = [e for e in edges.values() if e['relation'] != '互斥' and year0[e['to']] < year0[e['from']]]
    missing = [e['id'] for e in inverted if e['id'] not in decisions]
    extra = sorted(set(decisions) - {e['id'] for e in inverted}, key=natural_key)
    if missing or extra:
        sys.exit(f'决定和颠倒的线对不上（是不是已经落过补丁？）：没有决定的 {missing[:10]}，多出来的 {extra[:10]}')
    maint = [e['id'] for e in inverted if is_maintenance(e, year0)]
    missing_p = [x for x in maint if x not in persist_dec]
    extra_p = sorted(set(persist_dec) - set(maint), key=natural_key)
    if persist_dec and (missing_p or extra_p):
        sys.exit(f'persistent.jsonl 和连向持续型节点的颠倒线对不上：没有决定的 {missing_p[:10]}，多出来的 {extra_p[:10]}')
    soft = []
    for e in sorted(inverted, key=lambda x: natural_key(x['id'])):
        d = dict(decisions[e['id']])
        k = d['decision']
        ov = REVIEW_OVERRIDES.get(e['id'])
        if ov and ov[0] == 'relation':
            d['new_relation'] = ov[1]
            d['rationale'] = f"{d.get('rationale', '')}（复核：{ov[2]}）"
        pd = persist_dec.get(e['id'])
        if ov and ov[0] == 'fallback':
            d['rationale'] = f"{d.get('rationale', '')}（复核改用后备办法：{ov[1]}）"
            fallback(e, d, year0)
            continue
        if pd and pd['decision'] in ('maintain', 'both'):
            removed = drop_reversed_tag(e)
            gone = f"，去掉注意栏的“{'；'.join(removed)}”" if removed else ''
            append_log(e, f"{TAG}（{TODAY}）：终点 {e['to']} 是持续型节点，这条线作用在它能否一直保持上（维持线），"
                          f"不算年份颠倒，保留{gone}；代理判断：{pd.get('rationale', '')}；{UNREVIEWED}")
            log.append({'edge': e['id'], 'action': '保留（维持线）', 'why': pd.get('rationale', '')})
            if pd['decision'] == 'both':
                if k == 'retarget':
                    apply_alternative(e, d, 'retarget', d['new_target'], d['new_reason'], keep_original=True)
                elif k == 'reverse':
                    apply_alternative(e, d, 'reverse', reason=d['new_reason'], relation=d['new_relation'], keep_original=True)
                else:
                    sys.exit(f'{e["id"]}：both 只用于改接或反向，第一轮是 {k}')
            continue
        if pd and pd['decision'] != 'keep':
            sys.exit(f'不认识的持续型决定：{e["id"]} {pd["decision"]}')
        if k == 'keep_shift':
            soft.append(e['id'])
        elif k == 'retarget':
            apply_alternative(e, d, 'retarget', d['new_target'], d['new_reason'])
        elif k == 'reverse':
            apply_alternative(e, d, 'reverse', reason=d['new_reason'], relation=d['new_relation'])
        elif k == 'delete':
            apply_alternative(e, d, 'delete')
        else:
            sys.exit(f'不认识的决定：{e["id"]} {k}')

    # ---- 2. 断环：keep_shift 线和别的线成环时，最小调整只能把环里的年份拉成一样，等于没修 ----
    rank = {'低': 0, '中': 1, '高': 2}
    for _ in range(100):
        # 只跳过代理认定的维持线；keep_shift 的线调完年份是要从早到晚的，算进环里
        sccs = push_sccs(edges, lambda e: e['id'] in maint_ids)
        if not sccs:
            break
        changed = False
        for comp, inside in sccs:
            ks = [eid for eid in inside if eid in soft]
            if ks:   # 每轮每个环只放弃一条：先放弃代理建议放弃的，再按把握从低到高
                eid = min(ks, key=lambda x: (0 if x in CYCLE_PREFER else 1, rank.get(decisions[x].get('confidence'), 1), natural_key(x)))
                soft.remove(eid)
                fallback(edges[eid], decisions[eid], {k: n['year'] for k, n in nodes.items()})
                log[-1]['why'] = '成环，改用后备办法：' + log[-1]['why']
                changed = True
            else:
                for eid in inside:
                    if eid in MANUAL_CYCLE_DELETE and eid in edges:
                        e = edges.pop(eid)
                        tombstone(e, f'成环：{MANUAL_CYCLE_DELETE[eid]}；{UNREVIEWED}')
                        log.append({'edge': eid, 'action': '删除（断环）', 'why': MANUAL_CYCLE_DELETE[eid]})
                        changed = True
        if not changed:
            sys.exit(f'还有环没断开：{[sorted(c, key=natural_key) for c, _ in sccs]}')

    # ---- 3. 最小调整年份 ----
    ids = sorted(nodes, key=natural_key)
    ix = {k: i for i, k in enumerate(ids)}
    n = len(ids)
    y0 = np.array([year0[k] for k in ids], float)
    w = np.array([5.0 if k in terminal else (3.0 if nodes[k].get('origin') == '原有' else 1.0) for k in ids])
    fixed = {k for k in ids if (nodes[k]['status'] == '已达成' and year0[k] <= 2026) or nodes[k].get('origin') == '起点锚'}
    structural = []   # 阶梯先后和“门槛达成后 X 年内”这类不来自连线的约束
    by_thr = collections.defaultdict(list)
    for k, v in nodes.items():
        if v.get('threshold') and v.get('step') is not None:
            by_thr[v['threshold']].append(v)
    for t, steps in by_thr.items():
        steps.sort(key=lambda v: v['step'])
        for a, b in zip(steps, steps[1:]):
            structural.append((a['id'], b['id'], 0))
        if t in nodes:
            for st in steps:
                structural.append((st['id'], t, 0))
    for k, v in nodes.items():
        t = v.get('threshold')
        c = v.get('criteria') or ''
        if v.get('node_type') == '事件' and t in nodes and f'{t} 达成后' in c:
            structural.append((t, k, 0))
            m = re.search(r'达成后\s*(\d+)\s*年内', c)
            if m:
                structural.append((k, t, -int(m.group(1))))

    def criteria_bounds(v):
        c = v.get('criteria') or ''
        lo, hi = 2026, 2055
        for m in LOWER.finditer(c):
            lo = max(lo, int(m.group(1)))
        for m in BETWEEN.finditer(c):
            lo, hi = max(lo, int(m.group(1))), min(hi, int(m.group(2)))
        for m in AT.finditer(c):     # “到 2040 年……”：在那一年衡量的状态，年份就是那一年
            yy = int(m.group(1))
            if year0[v['id']] == yy:
                lo, hi = max(lo, yy), min(hi, yy)
        mb = MANUAL_BOUNDS.get(v['id'])
        if mb:
            lo = max(lo, mb[0]) if mb[0] else lo
            hi = min(hi, mb[1]) if mb[1] else hi
        return lo, hi

    bounds = []
    for k in ids:
        if k in fixed:
            bounds.append((year0[k], year0[k]))
            continue
        cap = CAP_TERMINAL if k in terminal else (CAP_ORIGINAL if nodes[k].get('origin') == '原有' else CAP_OTHER)
        lo, hi = max(2026, year0[k] - cap), min(2055, year0[k] + cap)
        clo, chi = criteria_bounds(nodes[k])
        if clo <= year0[k] <= chi:      # 现在的年份本身符合达成标准时，调整也不能越出达成标准写明的年份
            lo, hi = max(lo, clo), min(hi, chi)
        if nodes[k]['status'] == '已起步' and year0[k] < 2040:   # 已起步的节点不挪到 2040 年及以后（体检 node.started_after_strict；复核 S2）
            hi = min(hi, 2039)
        bounds.append((lo, hi))
    ranged = [k for k in ids if nodes[k].get('year_min') is not None and nodes[k].get('year_max') is not None
              and nodes[k]['year_min'] <= year0[k] <= nodes[k]['year_max']]

    def solve(hard_c, soft_c):
        ns_, m = len(soft_c), len(ranged)
        rows = len(hard_c) + 2 * n + ns_ + 2 * m
        A = lil_matrix((rows, 2 * n + ns_ + 2 * m))
        bvec = np.zeros(rows)
        r = 0
        for a, bb, lo in hard_c:          # y[a] - y[bb] <= -lo
            A[r, ix[a]] += 1
            A[r, ix[bb]] -= 1
            bvec[r] = -lo
            r += 1
        for i in range(n):                # |y - y0| <= dev
            A[r, i], A[r, n + i], bvec[r] = 1, -1, y0[i]
            A[r + 1, i], A[r + 1, n + i], bvec[r + 1] = -1, -1, -y0[i]
            r += 2
        for j, (a, bb) in enumerate(soft_c):   # y[a] - y[bb] <= slack
            A[r, ix[a]] += 1
            A[r, ix[bb]] -= 1
            A[r, 2 * n + j] = -1
            r += 1
        for j, k in enumerate(ranged):    # 移出原区间的年数
            c0 = 2 * n + ns_ + 2 * j
            A[r, ix[k]], A[r, c0], bvec[r] = 1, -1, nodes[k]['year_max']
            A[r + 1, ix[k]], A[r + 1, c0 + 1], bvec[r + 1] = -1, -1, -nodes[k]['year_min']
            r += 2
        cvec = np.concatenate([np.zeros(n), w, np.full(ns_, SOFT_COST), np.full(2 * m, RANGE_COST)])
        res = linprog(cvec, A_ub=A.tocsr(), b_ub=bvec, bounds=bounds + [(0, None)] * (n + ns_ + 2 * m), method='highs')
        if res.status != 0:
            sys.exit(f'最小调整没有解：{res.message}')
        yy = {k: int(round(res.x[ix[k]])) for k in ids}
        bad = [(a, bb) for a, bb, lo in hard_c if yy[bb] - yy[a] < lo]
        if bad:
            sys.exit(f'取整后仍有约束不满足：{bad[:10]}')
        return yy

    def edge_constraints():
        # 代理认定的维持线不当约束；其余保留的线（包括代理认定作用在开始成立上的、连向持续型节点的线）都要从早到晚
        return [(e['from'], e['to'], 0) for e in edges.values()
                if e['relation'] != '互斥' and e['from'] != e['to'] and e['id'] not in soft_set and e['id'] not in maint_ids]

    soft_set = set(soft)
    y = solve(edge_constraints() + structural, [(edges[eid]['from'], edges[eid]['to']) for eid in soft])
    for eid in soft:                      # keep_shift 里调不开的，按后备办法处理
        e = edges[eid]
        if y[e['to']] >= y[e['from']]:
            log.append({'edge': eid, 'action': '保留（调年份）', 'why': decisions[eid].get('rationale', '')})
        else:
            fallback(e, decisions[eid], y)
    soft_set = set()
    y = solve(edge_constraints() + structural, [])   # 第二遍：放弃的线不再拉动年份

    # ---- 4. 写年份和区间 ----
    reasons_for = collections.defaultdict(list)
    for eid in soft:
        if eid in edges:
            reasons_for[edges[eid]['from']].append(eid)
            reasons_for[edges[eid]['to']].append(eid)
    year_changes = []
    for k in ids:
        old, new = year0[k], y[k]
        if old == new:
            continue
        v = nodes[k]
        lo, hi = v.get('year_min'), v.get('year_max')
        v['year'] = new
        rng = ''
        if lo is not None and hi is not None and not (lo <= new <= hi):
            delta = new - old
            nlo, nhi = max(2026, lo + delta), min(2055, hi + delta)
            nlo, nhi = min(nlo, new), max(nhi, new)
            v['year_min'], v['year_max'] = nlo, nhi
            rng = f'，年份区间原为 {lo}–{hi}，平移为 {nlo}–{nhi}'
        why = '、'.join(sorted(set(reasons_for.get(k, [])), key=natural_key)[:4])
        because = f'让 {why} 等线不再颠倒' if why else '让相连的线和阶梯在调整后仍按先后排列'
        append_log(v, f'{TAG}（{TODAY}）：粗略年份原为 {old}，为{because}改为 {new}{rng}；{UNREVIEWED}')
        year_changes.append({'node': k, 'old': old, 'new': new, 'edges': why})

    # ---- 5. 补接：删线后没了去路的节点，接上代理给的出线；没了来路的节点，按复核意见补来路 ----
    for r in repairs:
        if r.get('decision') != 'add':
            continue
        a = r['node']
        if any(x['from'] == a and x['relation'] != '互斥' for x in edges.values()):
            sys.exit(f'{a} 已经有出线，不该再补接（repair.jsonl 是按两轮处理后仍没有去路的节点生成的）')
        for x in r.get('edges', []):
            b, rel = x['to'], x['relation']
            if b not in nodes or rel not in ('前提', '促进', '抑制'):
                sys.exit(f'补接有误：{a} → {b} {rel}')
            if nodes[b]['year'] < nodes[a]['year']:
                sys.exit(f'补接的线会颠倒：{a}（{nodes[a]["year"]}）→ {b}（{nodes[b]["year"]}）')
            ne = make_edge(a, b, rel, x['reason'], '跨接', f'{TAG}补接（{TODAY}；{UNREVIEWED}）：删去颠倒的线后，{a} 没有了去路')
            if ne is None:
                log.append({'edge': None, 'action': '补接（已有同样的线，跳过）', 'from': a, 'to': b})
                continue
            ne['agent_reason'] = f'代理（{TAG}补接，把握{x.get("confidence", "中")}）：{x["reason"]}'
            log.append({'edge': ne['id'], 'action': '补接', 'from': a, 'to': b, 'relation': rel, 'why': x['reason']})
    for a, b, rel, reason in CAUSE_REPAIRS:
        if any(x['to'] == b and x['relation'] != '互斥' for x in edges.values()):
            sys.exit(f'{b} 已经有来路，CAUSE_REPAIRS 需要更新')
        if nodes[a]['year'] > nodes[b]['year']:
            sys.exit(f'补来路的线会颠倒：{a} → {b}')
        ne = make_edge(a, b, rel, reason, '跨接', f'{TAG}补来路（{TODAY}；{UNREVIEWED}）：删去颠倒的线后，{b} 没有了来路')
        ne['agent_reason'] = f'Claude（按独立复核的意见补来路）：{reason}'
        log.append({'edge': ne['id'], 'action': '补来路', 'from': a, 'to': b, 'relation': rel, 'why': reason})
    cur = {k: n['year'] for k, n in nodes.items()}
    left_cycles = push_sccs(edges, lambda e: is_maintenance(e, cur))
    if left_cycles:
        sys.exit(f'补接后出现前提促进环：{[sorted(c, key=natural_key) for c, _ in left_cycles]}')

    # ---- 6. 去掉已不颠倒的“年份颠倒”标记 ----
    cleared = 0
    for e in edges.values():
        if e['relation'] == '互斥' or not (nodes[e['to']]['year'] >= nodes[e['from']]['year'] or is_maintenance(e, cur)):
            continue
        removed = drop_reversed_tag(e)
        if removed:
            why = '两端已按先后排列' if nodes[e['to']]['year'] >= nodes[e['from']]['year'] else '终点是持续型节点，这是维持线，不算颠倒'
            append_log(e, f"{TAG}（{TODAY}）：{why}，去掉注意栏的“{'；'.join(removed)}”")
            cleared += 1

    # 节点注意栏里单独写着的“年份颠倒”标记：相连的线都已不颠倒，去掉（复核 S8）
    still = {x for e in edges.values() if e['relation'] != '互斥' and nodes[e['to']]['year'] < nodes[e['from']]['year']
             and not is_maintenance(e, cur) for x in (e['from'], e['to'])}
    for k in sorted(nodes, key=natural_key):
        v = nodes[k]
        if k in still or '年份颠倒' not in (v.get('note') or ''):
            continue
        removed = drop_reversed_tag(v)
        if removed:
            append_log(v, f"{TAG}（{TODAY}）：相连的线都已按先后排列，去掉注意栏的“{'；'.join(removed)}”")
    for kind, k, old_text, new_text in NOTE_TEXT_FIXES:
        rec = (nodes if kind == 'node' else edges)[k]
        if old_text not in (rec.get('note') or ''):
            sys.exit(f'{k} 的注意栏里找不到要改的文字：{old_text}')
        rec['note'] = rec['note'].replace(old_text, new_text)
        append_log(rec, f'{TAG}（{TODAY}）：注意栏“{old_text}”改为“{new_text}”')

    left = [e['id'] for e in edges.values() if e['relation'] != '互斥' and nodes[e['to']]['year'] < nodes[e['from']]['year']
            and not is_maintenance(e, cur)]
    if left:
        sys.exit(f'仍然颠倒的线：{left[:20]}')

    ops = diff(base, g)
    write_jsonl(os.path.join(HERE, 'patch.jsonl'), ops)
    write_jsonl(os.path.join(HERE, 'changes.jsonl'), log)
    write_jsonl(os.path.join(HERE, 'year_changes.jsonl'), year_changes)
    c = collections.Counter(x['action'] for x in log)
    print('线的处理：', dict(c))
    print('改了年份的节点：', len(year_changes), '；改动幅度：', dict(sorted(collections.Counter(abs(x['new'] - x['old']) for x in year_changes).items())))
    print('去掉的“年份颠倒”标记：', cleared)
    print('补丁：', summary(ops))


if __name__ == '__main__':
    main()
