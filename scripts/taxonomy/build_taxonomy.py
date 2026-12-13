"""Build the platform taxonomy from its three inputs.

    python3 scripts/taxonomy/build_taxonomy.py

Inputs (all inside the repo):
    sources/timeline/poc_taxonomy.json                 upstream sectors, directions, governance families
    sources/timeline/upstream_disciplines_skills.json  upstream disciplines, skills, governance routes
    data/taxonomy/platform_extension.json              what the platform adds (society line, extra disciplines)

Optional inputs, only for two extra sections of the markdown (never fed back into taxonomy.json):
    data/taxonomy/direction_skill_affinity.json        section 9, direction × skill affinity
    data/taxonomy/reclass_z.csv                        section 10, where the old Z01–Z12 nodes went

Outputs:
    data/taxonomy/taxonomy.json   the one file the rest of the platform reads
    docs/分类体系.md               the same content as tables for people

Order when the taxonomy changes: build_taxonomy.py, then build_deliverables.py, then build_taxonomy.py again
(so section 9 picks up the regenerated affinity table).

Standard library only. The output is deterministic: running it twice gives identical files.
"""
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def load(rel):
    with open(os.path.join(ROOT, rel), encoding="utf-8") as f:
        return json.load(f)


def build():
    poc = load("sources/timeline/poc_taxonomy.json")
    up = load("sources/timeline/upstream_disciplines_skills.json")
    ext = load("data/taxonomy/platform_extension.json")

    sectors = [{"id": s["id"], "title": s["title_zh"], "title_en": s.get("title_en", ""), "line": "industry", "source": "upstream"}
               for s in poc["sectors"]]
    sectors += [{"id": s["id"], "title": s["title"], "title_en": "", "line": "society", "source": "platform"} for s in ext["sectors"]]

    extra = {x["direction"]: x for x in ext.get("direction_skills_extra", [])}
    directions = []
    for d in poc["directions"]:
        row = {"id": d["id"], "title": d["title_zh"], "title_en": d.get("title_en", ""), "sector": d["sector"],
               "line": "industry", "source": "upstream"}
        if d["id"] in extra:
            row["skills_extra"] = extra[d["id"]]["skills"]
            row["skills_extra_why"] = extra[d["id"]]["why"]
        directions.append(row)
    for d in ext["directions"]:
        directions.append({"id": d["id"], "title": d["title"], "title_en": "", "sector": d["sector"], "line": "society",
                           "source": "platform", "scope": d["scope"], "legacy": d["legacy"], "skills": d["skills"]})

    disciplines = [{"id": x["id"], "title": x["title"], "source": "upstream"} for x in up["disciplines"]]
    disciplines += [{"id": x["id"], "title": x["title"], "source": "platform"} for x in ext["disciplines"]]
    skills = [{"id": x["id"], "title": x["title"], "discipline": x["discipline"], "source": "upstream"} for x in up["skills"]]
    skills += [{"id": x["id"], "title": x["title"], "discipline": x["discipline"], "source": "platform", "scope": x["scope"]}
               for x in ext["skills"]]

    tax = {
        "version": 2,
        "lines": [
            {"id": "industry", "title": "产业线", "level1": "产业主线", "level2": "技术方向"},
            {"id": "society", "title": "社会议题线", "level1": "议题大类", "level2": "社会议题"},
            {"id": "discipline", "title": "学科线", "level1": "一级学科", "level2": "二级技能"},
        ],
        "sectors": sectors,
        "directions": directions,
        "disciplines": disciplines,
        "skills": skills,
        "governance": {
            "families": [{"id": f["id"], "title": f["title_zh"], "title_en": f.get("title_en", "")} for f in poc["families"]],
            "levels": up["governance_levels"],
            "routes": up["governance_routes"],
            "capabilities": up["governance_capabilities"],
        },
        "principles": ext["principles"],
        "legacy_map": ext["legacy_map"],
        "legacy_map_note": ext["legacy_map_note"],
        "provenance": {"upstream": up["provenance"], "timeline": load("sources/timeline/SOURCE.json")},
    }
    check(tax)
    return tax


def check(tax):
    problems = []
    for kind in ("sectors", "directions", "disciplines", "skills"):
        ids = [x["id"] for x in tax[kind]]
        dup = sorted({i for i in ids if ids.count(i) > 1})
        if dup:
            problems.append(f"{kind}: duplicate ids {dup}")
    sec = {x["id"] for x in tax["sectors"]}
    dirs = {x["id"] for x in tax["directions"]}
    disc = {x["id"] for x in tax["disciplines"]}
    sk = {x["id"] for x in tax["skills"]}
    for d in tax["directions"]:
        if d["sector"] not in sec:
            problems.append(f"direction {d['id']}: unknown sector {d['sector']}")
        for s in d.get("skills", []) + d.get("skills_extra", []):
            if s not in sk:
                problems.append(f"direction {d['id']}: unknown skill {s}")
    for s in tax["skills"]:
        if s["discipline"] not in disc:
            problems.append(f"skill {s['id']}: unknown discipline {s['discipline']}")
    seen = set()
    for m in tax["legacy_map"]:
        seen.add(m["legacy"])
        if m["rule"] not in ("all", "per_node"):
            problems.append(f"legacy {m['legacy']}: unknown rule {m['rule']}")
        if m["rule"] == "all" and len(m["to"]) != 1:
            problems.append(f"legacy {m['legacy']}: rule 'all' needs exactly one target")
        for t in m["to"]:
            if t not in dirs:
                problems.append(f"legacy {m['legacy']}: unknown target {t}")
    # A society issue's "legacy" list must name exactly the old codes whose legacy_map targets include it.
    for d in tax["directions"]:
        if d["line"] != "society":
            continue
        feeds = sorted(m["legacy"] for m in tax["legacy_map"] if d["id"] in m["to"])
        if sorted(d["legacy"]) != feeds:
            problems.append(f"direction {d['id']}: legacy {d['legacy']} but legacy_map sends {feeds} to it")
    want = {f"Z{i:02d}" for i in range(1, 13)}
    if seen != want:
        problems.append(f"legacy_map must cover Z01..Z12 exactly; missing {sorted(want - seen)}, extra {sorted(seen - want)}")
    if problems:
        sys.exit("taxonomy is inconsistent:\n  " + "\n  ".join(problems))


def markdown(tax):
    sec = {s["id"]: s for s in tax["sectors"]}
    dirs = {d["id"]: d for d in tax["directions"]}
    disc = {d["id"]: d for d in tax["disciplines"]}
    sk = {s["id"]: s for s in tax["skills"]}
    src = lambda x: "上游" if x["source"] == "upstream" else "平台扩展"
    n = lambda kind, source, line=None: sum(1 for x in tax[kind] if x["source"] == source and (line is None or x.get("line") == line))
    name = lambda i: f"{i} {dirs[i]['title']}"
    out = []
    w = out.append

    w("# 分类体系")
    w("")
    w("本文件由 `scripts/taxonomy/build_taxonomy.py` 生成，不要手改。要改分类，改 `data/taxonomy/platform_extension.json` 后重新运行脚本。")
    w("")
    w("## 1. 总览")
    w("")
    w("| 线 | 一级 | 二级 | 来源 |")
    w("|---|---|---|---|")
    w(f"| 学科线 | {n('disciplines', 'upstream')} 个一级学科 | {n('skills', 'upstream')} 个二级技能 | 上游年表 |")
    w(f"| 学科线（扩展） | {n('disciplines', 'platform')} 个一级学科 | {n('skills', 'platform')} 个二级技能 | 平台扩展 |")
    w(f"| 产业线 | {n('sectors', 'upstream', 'industry')} 条产业主线 | {n('directions', 'upstream', 'industry')} 个技术方向 | 上游年表 |")
    w(f"| 社会议题线 | {n('sectors', 'platform', 'society')} 个议题大类 | {n('directions', 'platform', 'society')} 个社会议题 | 平台扩展，承接原 Z01–Z12 |")
    w(f"| 治理线 | 2 个层级、{len(tax['governance']['routes'])} 条企业治理路线 | {len(tax['governance']['families'])} 个技术家族、{len(tax['governance']['capabilities'])} 项企业治理能力 | 上游年表 |")
    w("")
    w("上游的学科、技能、产业主线、技术方向一律不改。平台扩展的编号带 X 或以 Z 加字母开头，一眼能分开：`DISCX1`、`KX01`、`ZA1`。")
    w("")
    w("## 2. 学科线：一级学科 → 二级技能")
    w("")
    w("| 一级学科 | 学科编号 | 技能编号 | 二级技能 | 来源 |")
    w("|---|---|---|---|---|")
    for d in tax["disciplines"]:
        first = True
        for s in [s for s in tax["skills"] if s["discipline"] == d["id"]]:
            w(f"| {d['title'] if first else ''} | {d['id'] if first else ''} | {s['id']} | {s['title']} | {src(s)} |")
            first = False
    w("")
    w("扩展技能的范围说明：")
    w("")
    w("| 技能编号 | 二级技能 | 所属学科 | 范围 |")
    w("|---|---|---|---|")
    for s in tax["skills"]:
        if s["source"] == "platform":
            w(f"| {s['id']} | {s['title']} | {disc[s['discipline']]['title']} | {s['scope']} |")
    w("")
    w("## 3. 产业线：产业主线 → 技术方向")
    w("")
    w("| 产业主线 | 方向编号 | 技术方向 | 英文名 |")
    w("|---|---|---|---|")
    for s in tax["sectors"]:
        if s["line"] != "industry":
            continue
        first = True
        for d in [d for d in tax["directions"] if d["sector"] == s["id"]]:
            w(f"| {s['title'] if first else ''} | {d['id']} | {d['title']} | {d['title_en']} |")
            first = False
    w("")
    w("因并入 Z 类节点而补充了相关技能的方向：")
    w("")
    w("| 方向 | 补充的技能 | 原因 |")
    w("|---|---|---|")
    for d in tax["directions"]:
        if d.get("skills_extra"):
            w(f"| {name(d['id'])} | {'、'.join(sk[x]['id'] + ' ' + sk[x]['title'] for x in d['skills_extra'])} | {d['skills_extra_why']} |")
    w("")
    w("## 4. 社会议题线：议题大类 → 社会议题")
    w("")
    w("| 议题大类 | 议题编号 | 社会议题 | 范围 | 承接的原编号 | 相关技能 |")
    w("|---|---|---|---|---|---|")
    for s in tax["sectors"]:
        if s["line"] != "society":
            continue
        first = True
        for d in [d for d in tax["directions"] if d["sector"] == s["id"]]:
            skills = "、".join(f"{x} {sk[x]['title']}" for x in d["skills"])
            w(f"| {(s['id'] + ' ' + s['title']) if first else ''} | {d['id']} | {d['title']} | {d['scope']} | {'、'.join(d['legacy'])} | {skills} |")
            first = False
    w("")
    w("各议题“范围”里的“判据”说明它和相邻议题的分界。归类的总原则：")
    w("")
    for i, p in enumerate(tax["principles"], 1):
        w(f"{i}. {p}")
    w("")
    w("## 5. 原 Z01–Z12 的去向")
    w("")
    w("| 原编号 | 节点数 | 去向 | 方式 |")
    w("|---|---|---|---|")
    for m in tax["legacy_map"]:
        how = "整组改到目标" if m["rule"] == "all" else "逐个节点判定"
        w(f"| {m['legacy']} | {m['nodes']} | {'；'.join(name(t) for t in m['to'])} | {how} |")
    w("")
    w(tax["legacy_map_note"])
    w("")
    w("## 6. 治理线")
    w("")
    w("| 技术家族编号 | 技术家族 |")
    w("|---|---|")
    for f in tax["governance"]["families"]:
        w(f"| {f['id']} | {f['title']} |")
    w("")
    w("| 治理层级或路线 | 编号 | 企业治理能力 |")
    w("|---|---|---|")
    for lv in tax["governance"]["levels"]:
        w(f"| {lv['id']} {lv['title']} | | |")
    for r in tax["governance"]["routes"]:
        first = True
        for c in [c for c in tax["governance"]["capabilities"] if c["route"] == r["id"]]:
            w(f"| {(r['id'] + ' ' + r['title']) if first else ''} | {c['id']} | {c['title']} |")
            first = False
    w("")
    w("治理路线和治理能力只从上游读取了一次，使用前需对照上游文件复核。")
    w("")
    w("## 7. 节点上怎么写")
    w("")
    w("| 栏 | 内容 | 个数 |")
    w("|---|---|---|")
    w("| 主方向 | 一个技术方向或一个社会议题的编号 | 恰好 1 个 |")
    w("| 副方向 | 其它相关的技术方向或社会议题 | 0 到 3 个 |")
    w("| 技能 | 相关的二级技能 | 0 到 4 个 |")
    w("| 原技术方向 | 导入时 Excel 里的编号，只读，用于追溯 | 1 个 |")
    w("")
    w("## 8. 出处")
    w("")
    p = tax["provenance"]["upstream"]
    w(f"- 学科、技能、治理路线：{p['repository']} 的 `{p['file']}`（`{p['section']}` 部分），读取于 {p['read_on']}。{p['method']}")
    t = tax["provenance"]["timeline"]
    w(f"- 产业主线、技术方向、技术家族：同一仓库，提交 `{t['commit']}`，截至 {t['as_of']}。")
    w(f"- 授权：{t['licence']}。{t['copyright']}。")
    w("")
    out += derived_sections(tax)
    return "\n".join(out)


def derived_sections(tax):
    """Sections built from files derived after the taxonomy: the affinity table and the Z reclassification.

    Both files are optional; when absent the section is skipped. They never feed back into taxonomy.json.
    """
    import csv
    dirs = {d["id"]: d for d in tax["directions"]}
    out = []
    w = out.append
    aff_path = os.path.join(ROOT, "data/taxonomy/direction_skill_affinity.json")
    if os.path.exists(aff_path):
        aff = load("data/taxonomy/direction_skill_affinity.json")
        w("## 9. 方向×技能关联")
        w("")
        w("完整数据和口径见 `data/taxonomy/direction_skill_affinity.json`（由 `scripts/taxonomy/build_affinity.py` 生成）。"
          "技术方向按历史年表的共现统计：count 是同时挂了该方向和该技能的事件数，weight 是该技能在该方向事件的全部技能标签中所占比例；"
          f"每个方向的事件数 {aff['summary']['events_per_direction_min']}–{aff['summary']['events_per_direction_max']} 条，"
          f"中位 {aff['summary']['events_per_direction_median']} 条，count 为 1 的共现可能是噪声。社会议题取分类表规定的相关技能，平均分配权重。")
        w("")
        w("下表每个方向列出共现次数最多的前 3 个技能（括号里是次数）。")
        w("")
        w("| 方向 | 事件数 | 主要技能 | 补充技能 |")
        w("|---|---|---|---|")
        for a in aff["directions"]:
            top = "、".join(f"{s['skill']} {s['title']}" + (f"（{s['count']}）" if s["count"] is not None else "") for s in a["skills"][:3])
            extra = "、".join(f"{s['skill']} {s['title']}" for s in a.get("skills_extra", []))
            w(f"| {a['direction']} {a['title']} | {a['events'] if a['events'] is not None else '—'} | {top} | {extra} |")
        w("")
    rc_path = os.path.join(ROOT, "data/taxonomy/reclass_z.csv")
    if os.path.exists(rc_path):
        with open(rc_path, encoding="utf-8-sig", newline="") as f:
            rows = list(csv.DictReader(f))
        order = [d["id"] for d in tax["directions"]]
        w("## 10. 原 Z 类节点的归类结果")
        w("")
        w("逐节点清单见 `data/taxonomy/reclass_z.csv`，验收材料由 `scripts/taxonomy/build_deliverables.py` 生成到 `deliverables/归类验收材料.md`（不进 git）。")
        w("")
        w("| 原编号 | 节点数 | 实际去向及个数 | 纠错 |")
        w("|---|---|---|---|")
        for m in tax["legacy_map"]:
            mine = [r for r in rows if r["原方向"] == m["legacy"]]
            c = {}
            for r in mine:
                c[r["新方向"]] = c.get(r["新方向"], 0) + 1
            dist = "；".join(f"{d} {dirs[d]['title']} {c[d]}" for d in sorted(c, key=order.index))
            w(f"| {m['legacy']} | {len(mine)} | {dist} | {sum(1 for r in mine if r['方式'] == '纠错')} |")
        w(f"| 合计 | {len(rows)} | | {sum(1 for r in rows if r['方式'] == '纠错')} |")
        w("")
    return out


def main():
    tax = build()
    with open(os.path.join(ROOT, "data/taxonomy/taxonomy.json"), "w", encoding="utf-8") as f:
        json.dump(tax, f, ensure_ascii=False, indent=1)
        f.write("\n")
    os.makedirs(os.path.join(ROOT, "docs"), exist_ok=True)
    with open(os.path.join(ROOT, "docs/分类体系.md"), "w", encoding="utf-8") as f:
        f.write(markdown(tax))
    c = lambda kind: len(tax[kind])
    print(f"taxonomy.json: {c('disciplines')} disciplines, {c('skills')} skills, {c('sectors')} sectors, {c('directions')} directions")


if __name__ == "__main__":
    main()
