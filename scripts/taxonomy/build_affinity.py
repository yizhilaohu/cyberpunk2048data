"""Build the direction × skill affinity table.

    python3 scripts/taxonomy/build_affinity.py

Inputs:  sources/timeline/facts.json, data/taxonomy/taxonomy.json
Output:  data/taxonomy/direction_skill_affinity.json

Standard library only. Deterministic: same inputs give a byte-identical file.
The method is written into the output file itself (key "method").
"""
import collections
import json

from common import AFFINITY, FACTS, load_json, load_taxonomy

ROUND = 4

METHOD = {
    "summary": "104 个技术方向按历史年表的共现统计；19 个社会议题直接取分类表里各议题的相关技能。",
    "industry": [
        "数据：sources/timeline/facts.json 的全部 1,182 条事件。每条事件的 domains 里同时挂着技术方向编号（A01…T08）和技能编号（K01…K51），另有治理标签（POL、CIV、I11 等），后者不参与统计。",
        "一条事件只要 domains 里含某方向（不论 level 是 direct、method_example 还是 partial_precedent），就算该方向的一条事件；技能同理。level 不加权。",
        "events：挂了该方向的事件数。events_with_skills：其中至少挂了一个技能的事件数。skill_tags：这些事件里技能标签的总个数（一条事件挂 3 个技能算 3）。",
        "count：挂了该方向、同时挂了该技能的事件数（原始共现次数）。",
        "weight = count / skill_tags，即该方向的事件里所有技能标签中这个技能占的比例；同一方向各技能的 weight 相加为 1（四舍五入到 4 位小数后可能差一点）。",
        "lift = (count / events_with_skills) / (全库挂该技能的事件数 / 全库挂了任一技能的事件数)。大于 1 表示这个技能在该方向比在全库更常见，用来识别被普遍性技能（例如 K21 智能体与闭环工程）掩盖的特征技能。保留 3 位小数。",
        "每个方向的事件只有 3 到 100 多条，count 为 1 的共现很可能是噪声；使用时请同时看 count，不要只看 weight。",
        "skills 按 count 从大到小排，同数按技能编号排。",
        "A08、C10、E06 三个方向因并入 Z 类节点，分类表里另有 skills_extra（见 taxonomy.json）。它们单独列在 skills_extra 里，不进入 weight 的计算，也没有 count：它们是分类表规定的相关技能，不是统计结果。用作'关联相关'时，与 skills 里的技能同等对待。",
    ],
    "society": [
        "19 个社会议题（ZA1…ZE3）没有历史年表事件，不做统计。",
        "skills 直接取 taxonomy.json 里该议题的 skills，顺序照抄；count 为 null，weight 在该议题的技能间平均分配（1/n）。",
    ],
}


def build():
    tax = load_taxonomy()
    facts = load_json(FACTS)
    skill_title = {s["id"]: s["title"] for s in tax["skills"]}
    industry = [d for d in tax["directions"] if d["line"] == "industry"]
    society = [d for d in tax["directions"] if d["line"] == "society"]
    dir_ids = {d["id"] for d in industry}

    events_by_dir = collections.defaultdict(list)
    skill_event_total = collections.Counter()
    events_with_any_skill = 0
    for ev in facts:
        ids = sorted({x["id"] for x in ev["domains"]})
        ks = [i for i in ids if i in skill_title]
        ds = [i for i in ids if i in dir_ids]
        if ks:
            events_with_any_skill += 1
            skill_event_total.update(ks)
        for d in ds:
            events_by_dir[d].append(ks)

    rows = []
    for d in industry:
        evs = events_by_dir.get(d["id"], [])
        counts = collections.Counter(k for ks in evs for k in ks)
        with_skills = sum(1 for ks in evs if ks)
        tags = sum(counts.values())
        skills = []
        for k, c in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0])):
            lift = (c / with_skills) / (skill_event_total[k] / events_with_any_skill)
            skills.append({"skill": k, "title": skill_title[k], "count": c,
                           "weight": round(c / tags, ROUND), "lift": round(lift, 3)})
        row = {"direction": d["id"], "title": d["title"], "line": "industry", "sector": d["sector"],
               "basis": "timeline", "events": len(evs), "events_with_skills": with_skills, "skill_tags": tags,
               "skills": skills}
        if d.get("skills_extra"):
            row["skills_extra"] = [{"skill": k, "title": skill_title[k]} for k in d["skills_extra"]]
            row["skills_extra_why"] = d["skills_extra_why"]
        rows.append(row)
    for d in society:
        n = len(d["skills"])
        rows.append({"direction": d["id"], "title": d["title"], "line": "society", "sector": d["sector"],
                     "basis": "taxonomy", "events": None, "events_with_skills": None, "skill_tags": None,
                     "skills": [{"skill": k, "title": skill_title[k], "count": None,
                                 "weight": round(1 / n, ROUND), "lift": None} for k in d["skills"]]})

    ev_counts = [r["events"] for r in rows if r["line"] == "industry"]
    out = {
        "version": 1,
        "method": METHOD,
        "inputs": {
            "facts": "sources/timeline/facts.json",
            "facts_events": len(facts),
            "facts_events_with_skills": events_with_any_skill,
            "taxonomy": "data/taxonomy/taxonomy.json",
            "licence": tax["provenance"]["timeline"]["licence"],
            "copyright": tax["provenance"]["timeline"]["copyright"],
        },
        "summary": {
            "industry_directions": len(industry),
            "industry_directions_with_skills": sum(1 for r in rows if r["line"] == "industry" and r["skills"]),
            "events_per_direction_min": min(ev_counts),
            "events_per_direction_median": sorted(ev_counts)[len(ev_counts) // 2],
            "events_per_direction_max": max(ev_counts),
            "society_directions": len(society),
        },
        "directions": rows,
    }
    return out


def dumps(obj):
    """One direction per line block: indent=1 keeps diffs readable and output deterministic."""
    return json.dumps(obj, ensure_ascii=False, indent=1) + "\n"


def main():
    out = build()
    with open(AFFINITY, "w", encoding="utf-8", newline="\n") as f:
        f.write(dumps(out))
    s = out["summary"]
    print(f"direction_skill_affinity.json: {s['industry_directions']} industry directions "
          f"({s['industry_directions_with_skills']} with skills, events per direction "
          f"{s['events_per_direction_min']}–{s['events_per_direction_max']}, median {s['events_per_direction_median']}), "
          f"{s['society_directions']} society issues")


if __name__ == "__main__":
    main()
