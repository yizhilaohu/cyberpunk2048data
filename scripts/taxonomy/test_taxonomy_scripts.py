"""Tests for the taxonomy scripts.

    python3 -m unittest discover -s scripts/taxonomy -p 'test_*.py' -v

Fast tests only (a few seconds); no network. The full cell-by-cell check of the deliverable is
check_updated_xlsx.py, which takes about two minutes and is run separately.
"""
import collections
import copy
import io
import json
import os
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import build_affinity  # noqa: E402
import build_deliverables as bd  # noqa: E402
from common import AFFINITY, LEGACY, RECLASS, RECLASS_COLUMNS, ROOT, TAXONOMY, load_json, load_nodes_edges, load_reclass, load_taxonomy, node_key  # noqa: E402
from xlsx_patch import Package, patch_sheet  # noqa: E402



def rb(path):
    with open(path, "rb") as f:
        return f.read()


TAX = load_taxonomy()
NODES, _EDGES = load_nodes_edges()
RECLASS_ROWS = load_reclass()


class ReclassFile(unittest.TestCase):
    def test_counts_and_ids(self):
        z = {n["编号"] for n in NODES if n["年表技术方向"] in LEGACY}
        self.assertEqual(len(RECLASS_ROWS), 1347)
        self.assertEqual({r["编号"] for r in RECLASS_ROWS}, z)

    def test_validates_clean(self):
        self.assertEqual(bd.validate_reclass(RECLASS_ROWS, NODES, TAX), [])

    def test_targets_exist_and_no_legacy(self):
        dirs = {d["id"] for d in TAX["directions"]}
        for r in RECLASS_ROWS:
            self.assertIn(r["新方向"], dirs)
            self.assertNotIn(r["新方向"], LEGACY)

    def test_rule_all_goes_to_target_unless_correction(self):
        rules = {m["legacy"]: m for m in TAX["legacy_map"]}
        for r in RECLASS_ROWS:
            m = rules[r["原方向"]]
            if m["rule"] == "all" and r["方式"] != "纠错":
                self.assertEqual(r["新方向"], m["to"][0], r["编号"])

    def test_file_format(self):
        raw = rb(RECLASS)
        self.assertTrue(raw.startswith(b"\xef\xbb\xbf"), "UTF-8 BOM")
        self.assertTrue(raw.endswith(b"\n"))
        self.assertNotIn(b"\r", raw)
        self.assertEqual(list(RECLASS_ROWS[0].keys()), RECLASS_COLUMNS)
        ids = [r["编号"] for r in RECLASS_ROWS]
        self.assertEqual(ids, sorted(ids, key=node_key))


class ValidatorCatchesProblems(unittest.TestCase):
    def broken(self, mutate):
        rows = copy.deepcopy(RECLASS_ROWS)
        mutate(rows)
        return bd.validate_reclass(rows, NODES, TAX)

    def test_missing_row(self):
        self.assertTrue(self.broken(lambda rows: rows.pop()))

    def test_legacy_target(self):
        def m(rows):
            rows[0]["新方向"] = "Z02"
        self.assertTrue(self.broken(m))

    def test_unknown_target(self):
        def m(rows):
            rows[0]["新方向"] = "Q99"
        self.assertTrue(self.broken(m))

    def test_wrong_way(self):
        def m(rows):
            r = next(r for r in rows if r["方式"] == "整组")
            r["方式"] = "逐个判定"
        self.assertTrue(self.broken(m))

    def test_correction_needs_reason(self):
        def m(rows):
            r = next(r for r in rows if r["方式"] == "纠错")
            r["理由"] = ""
        self.assertTrue(self.broken(m))

    def test_rule_all_moved_without_marking(self):
        def m(rows):
            r = next(r for r in rows if r["原方向"] == "Z01" and r["方式"] == "整组")
            r["新方向"], r["新方向名称"] = "ZA2", "社会保障与再分配"
        self.assertTrue(self.broken(m))


class Affinity(unittest.TestCase):
    def test_deterministic_and_matches_file(self):
        a = build_affinity.dumps(build_affinity.build())
        b = build_affinity.dumps(build_affinity.build())
        self.assertEqual(a, b)
        self.assertEqual(a, rb(AFFINITY).decode("utf-8"), "committed affinity file is stale")

    def test_shape(self):
        aff = load_json(AFFINITY)
        rows = {r["direction"]: r for r in aff["directions"]}
        self.assertEqual(len(rows), 123)
        industry = [r for r in rows.values() if r["line"] == "industry"]
        self.assertEqual(len(industry), 104)
        for r in industry:
            self.assertTrue(r["skills"], r["direction"])
            self.assertGreaterEqual(r["events"], 3)
            self.assertEqual(sum(s["count"] for s in r["skills"]), r["skill_tags"])
            self.assertAlmostEqual(sum(s["weight"] for s in r["skills"]), 1, delta=0.001 * len(r["skills"]))
        for d in ("A08", "C10", "E06"):
            want = next(x for x in TAX["directions"] if x["id"] == d)["skills_extra"]
            self.assertEqual([s["skill"] for s in rows[d]["skills_extra"]], want)
        for d in TAX["directions"]:
            if d["line"] == "society":
                self.assertEqual([s["skill"] for s in rows[d["id"]]["skills"]], d["skills"])

    def test_counts_by_hand(self):
        """R04 运动控制与安全控制: recount from facts.json directly."""
        facts = load_json(build_affinity.FACTS)
        evs = [e for e in facts if any(x["id"] == "R04" for x in e["domains"])]
        c = collections.Counter(x["id"] for e in evs for x in e["domains"] if x["id"].startswith("K"))
        row = next(r for r in load_json(AFFINITY)["directions"] if r["direction"] == "R04")
        self.assertEqual(row["events"], len(evs))
        self.assertEqual({s["skill"]: s["count"] for s in row["skills"]}, dict(c))


def tiny_workbook():
    """An inline-string workbook shaped like the team file, including an empty <c t="inlineStr"></c> cell."""
    sheet = ('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:C3"/>'
             '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
             '<cols><col width="12" customWidth="1" min="1" max="1"/></cols><sheetData>'
             '<row r="1"><c r="A1" s="1" t="inlineStr"><is><t>编号</t></is></c><c r="B1" s="1" t="inlineStr"><is><t>名字</t></is></c>'
             '<c r="C1" s="1" t="inlineStr"><is><t>年表技术方向</t></is></c></row>'
             '<row r="2"><c r="A2" t="inlineStr"><is><t>N001</t></is></c><c r="B2" t="inlineStr"></c><c r="C2" t="inlineStr"><is><t>Z02</t></is></c></row>'
             '<row r="3"><c r="A3" t="inlineStr"><is><t>N002</t></is></c><c r="B3" t="inlineStr"><is><t>b</t></is></c><c r="C3" t="inlineStr"><is><t>R04</t></is></c></row>'
             '</sheetData><autoFilter ref="A1:C3"/></worksheet>')
    wb = ('<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets>'
          '<sheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" name="节点" sheetId="1" state="visible" r:id="rId1"/>'
          '</sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">\'节点\'!$A$1:$C$3</definedName></definedNames></workbook>')
    rels = ('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet1.xml" Id="rId1"/>'
            '<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml" Id="rId2"/></Relationships>')
    ct = ('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
          '<Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
          '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>')
    styles = ('<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/></font><font><b val="1"/></font></fonts>'
              '<fills count="2"><fill><patternFill/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
              '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
              '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0"/></cellXfs></styleSheet>')
    top = ('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
           '<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml" Id="rId1"/></Relationships>')
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("[Content_Types].xml", ct)
        z.writestr("_rels/.rels", top)
        z.writestr("xl/workbook.xml", wb)
        z.writestr("xl/_rels/workbook.xml.rels", rels)
        z.writestr("xl/styles.xml", styles)
        z.writestr("xl/worksheets/sheet1.xml", sheet)
    return buf.getvalue()


class XlsxPatch(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.src = os.path.join(self.dir, "in.xlsx")
        with open(self.src, "wb") as f:
            f.write(tiny_workbook())

    def run_patch(self, out):
        pkg = Package(self.src)
        xml = pkg.read("xl/worksheets/sheet1.xml")

        def row_fn(r, body):
            if "<t>Z02</t>" in body:
                return body.replace("<t>Z02</t>", "<t>ZA2</t>"), ["Z02", "改了"]
            return body, ["R04", None]
        xml, old_last, new_last, last_row = patch_sheet(xml, ["原技术方向", "归类理由"], row_fn, 4, [12, 40])
        pkg.write("xl/worksheets/sheet1.xml", xml)
        wbx = pkg.read("xl/workbook.xml").replace(f"$A$1:${old_last}${last_row}<", f"$A$1:${new_last}${last_row}<")
        pkg.write("xl/workbook.xml", wbx)
        pkg.add_sheet("Z对应表", ["编号", "新方向"], [("N001", "ZA2")], [10, 8], "1", pkg.add_wrap_style(), (1,))
        pkg.save(out)

    def test_patch_keeps_empty_cells_and_reads_back(self):
        import openpyxl
        out = os.path.join(self.dir, "out.xlsx")
        self.run_patch(out)
        with zipfile.ZipFile(out) as z:
            xml = z.read("xl/worksheets/sheet1.xml").decode()
        self.assertIn('<c r="B2" t="inlineStr"></c>', xml, "empty inline-string cell must survive")
        self.assertIn('<autoFilter ref="A1:E3"/>', xml)
        wb = openpyxl.load_workbook(out)
        self.assertEqual(wb.sheetnames, ["节点", "Z对应表"])
        ws = wb["节点"]
        self.assertEqual([c.value for c in ws[1]], ["编号", "名字", "年表技术方向", "原技术方向", "归类理由"])
        self.assertEqual([c.value for c in ws[2]], ["N001", None, "ZA2", "Z02", "改了"])
        self.assertEqual([c.value for c in ws[3]], ["N002", "b", "R04", "R04", None])
        self.assertEqual(ws["D1"].font.b, True)
        self.assertEqual(wb["Z对应表"]["B2"].value, "ZA2")
        self.assertEqual(wb["Z对应表"].freeze_panes, "A2")

    def test_patch_is_deterministic(self):
        a, b = os.path.join(self.dir, "a.xlsx"), os.path.join(self.dir, "b.xlsx")
        self.run_patch(a)
        self.run_patch(b)
        self.assertEqual(rb(a), rb(b))


class UpdatedWorkbookCheck(unittest.TestCase):
    """Runs check_updated_xlsx.py (about 6 s each) on the deliverable and on tampered copies."""
    SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "check_updated_xlsx.py")

    @classmethod
    def setUpClass(cls):
        # deliverables/ is not committed: build it on a fresh checkout.
        if not os.path.exists(bd.OUT_UPDATED_XLSX):
            bd.main()

    def check(self, path):
        import subprocess
        return subprocess.run([sys.executable, self.SCRIPT, "--new", path], capture_output=True, text=True)

    def tampered(self, edit):
        src = bd.OUT_UPDATED_XLSX
        dst = os.path.join(tempfile.mkdtemp(), "t.xlsx")
        with zipfile.ZipFile(src) as z, zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as o:
            for i in z.infolist():
                d = z.read(i.filename)
                if i.filename == "xl/worksheets/sheet2.xml":
                    d = edit(d.decode()).encode()
                o.writestr(i, d)
        return dst

    def test_deliverable_passes(self):
        r = self.check(bd.OUT_UPDATED_XLSX)
        self.assertEqual(r.returncode, 0, r.stdout[-2000:])

    def test_changed_value_is_caught(self):
        r = self.check(self.tampered(lambda s: s.replace("<t>E001</t>", "<t>E00X</t>", 1)))
        self.assertEqual(r.returncode, 1)
        self.assertIn("不通过 连线", r.stdout)

    def test_dropped_empty_cell_is_caught(self):
        """openpyxl sees no difference here; the byte-level part check must."""
        r = self.check(self.tampered(lambda s: s.replace('<c r="M2" t="inlineStr"></c>', "", 1)))
        self.assertEqual(r.returncode, 1)
        self.assertIn("不通过 除允许改动的", r.stdout)

class TaxonomyV2(unittest.TestCase):
    """Taxonomy v2: counts, upstream untouched, legacy notes consistent with reclass_z.csv."""

    def test_counts(self):
        self.assertEqual([len(TAX[k]) for k in ("disciplines", "skills", "sectors", "directions")], [19, 73, 16, 123])
        society = [d for d in TAX["directions"] if d["line"] == "society"]
        self.assertEqual(len(society), 19)
        for new in ("ZB6", "ZC5", "ZE1", "ZE2", "ZE3"):
            self.assertIn(new, {d["id"] for d in society})
        self.assertEqual({s["id"] for s in TAX["skills"]} >= {"KX21", "KX22"}, True)

    def test_upstream_untouched(self):
        poc = load_json(os.path.join(ROOT, "sources/timeline/poc_taxonomy.json"))
        up = load_json(os.path.join(ROOT, "sources/timeline/upstream_disciplines_skills.json"))
        mine = lambda kind: [(x["id"], x["title"]) for x in TAX[kind] if x["source"] == "upstream"]
        self.assertEqual(mine("directions"), [(d["id"], d["title_zh"]) for d in poc["directions"]])
        self.assertEqual(mine("sectors"), [(d["id"], d["title_zh"]) for d in poc["sectors"]])
        self.assertEqual(mine("skills"), [(d["id"], d["title"]) for d in up["skills"]])
        self.assertEqual(mine("disciplines"), [(d["id"], d["title"]) for d in up["disciplines"]])

    def test_build_is_stable(self):
        import build_taxonomy
        built = json.dumps(build_taxonomy.build(), ensure_ascii=False, indent=1) + "\n"
        self.assertEqual(built, rb(TAXONOMY).decode("utf-8"), "taxonomy.json is stale; run build_taxonomy.py")

    def test_every_per_node_target_is_used(self):
        used = collections.defaultdict(set)
        for r in RECLASS_ROWS:
            used[r["原方向"]].add(r["新方向"])
        for m in TAX["legacy_map"]:
            for t in m["to"]:
                self.assertIn(t, used[m["legacy"]], f"{m['legacy']} lists {t} but no node goes there")

class ApplyToGraph(unittest.TestCase):
    """The graph data agrees with reclass_z.csv (and node_labels.csv when present), in canonical form."""

    def test_graph_is_up_to_date(self):
        import apply_to_graph
        files, problems = apply_to_graph.plan()
        self.assertEqual(problems, [])
        stale = [os.path.basename(p) for p, (old, new) in files.items() if old != new]
        self.assertEqual(stale, [], "run apply_to_graph.py")

    def test_serializer_matches_canonical_form(self):
        import glob
        import apply_to_graph
        order = apply_to_graph.node_field_order()
        n = 0
        for path in sorted(glob.glob(apply_to_graph.NODES_GLOB)):
            with open(path, encoding="utf-8") as f:
                for line in f.read().split("\n")[:-1]:
                    rec = json.loads(line, object_pairs_hook=collections.OrderedDict)
                    self.assertEqual(apply_to_graph.canonical_line(rec, order), line)
                    n += 1
        self.assertGreaterEqual(n, 4649)  # 4,649 from the workbook plus nodes added later

    def test_only_z_nodes_and_decided_doubts_leave_their_original_direction(self):
        import apply_to_graph
        from common import load_labels
        decided = {r["编号"]: apply_to_graph.decision(r.get("疑问处理", "")) for r in (load_labels() or [])}
        files, _ = apply_to_graph.plan()
        for old, _new in files.values():
            for line in old.split("\n")[:-1]:
                rec = json.loads(line)
                dec = decided.get(rec["id"])
                if dec is not None:
                    self.assertEqual(rec["direction"], dec[0], rec["id"])
                    self.assertIn(apply_to_graph.change_log_line(*dec), rec.get("change_log", ""), rec["id"])
                elif rec["direction_original"] not in LEGACY:
                    self.assertEqual(rec["direction"], rec["direction_original"], rec["id"])
                else:
                    self.assertNotIn(rec["direction"], LEGACY, rec["id"])

    def test_decision_parsing_and_change_log(self):
        import apply_to_graph
        self.assertEqual(apply_to_graph.decision("改为 ZB2（原 A05）：陈述的是耐药，不涉及 AI"), ("ZB2", "A05", "陈述的是耐药，不涉及 AI"))
        self.assertIsNone(apply_to_graph.decision("不改：陈述的就是 AI 辅助诊断"))
        self.assertIsNone(apply_to_graph.decision(""))
        self.assertEqual(apply_to_graph.change_log_line("ZB2", "A05", "x"), "主方向由 A05 改为 ZB2：x")

class NodeLabels(unittest.TestCase):
    """data/taxonomy/node_labels.csv: one row per node, codes valid, limits respected, applied to the graph."""

    @classmethod
    def setUpClass(cls):
        from common import load_labels
        cls.rows = load_labels()
        if cls.rows is None:
            raise unittest.SkipTest("node_labels.csv 还没有生成")

    def test_one_row_per_node_sorted(self):
        import build_label_review
        nodes = build_label_review.load_graph_nodes()
        ids = [r["编号"] for r in self.rows]
        self.assertEqual(sorted(ids, key=node_key), ids)
        # The labelling round covered the 4,649 nodes of the original workbook; nodes added later are not in it.
        self.assertTrue(set(ids) <= set(nodes))
        self.assertEqual(len(ids), 4649)
        for r in self.rows:
            self.assertEqual(r["主方向"], nodes[r["编号"]]["direction"], r["编号"])
            self.assertEqual(r["名字"], nodes[r["编号"]]["name"], r["编号"])

    def test_codes_and_limits(self):
        from common import LABEL_COLUMNS, split_list
        dirs = {d["id"] for d in TAX["directions"]}
        skills = {s["id"] for s in TAX["skills"]}
        self.assertEqual(list(self.rows[0].keys()), LABEL_COLUMNS)
        for r in self.rows:
            sec, sk = split_list(r["副方向"]), split_list(r["技能"])
            self.assertLessEqual(len(sec), 3, r["编号"])
            self.assertLessEqual(len(sk), 4, r["编号"])
            self.assertEqual(len(set(sec)), len(sec), r["编号"])
            self.assertEqual(len(set(sk)), len(sk), r["编号"])
            self.assertNotIn(r["主方向"], sec, r["编号"])
            self.assertTrue(set(sec) <= dirs, r["编号"])
            self.assertTrue(set(sk) <= skills, r["编号"])
            self.assertIn(r["把握"], ("高", "中", "低"))
            if r["把握"] != "高":
                self.assertTrue(r["理由"], r["编号"])

    def test_file_format(self):
        from common import LABELS
        raw = rb(LABELS)
        self.assertTrue(raw.startswith(b"\xef\xbb\xbf"))
        self.assertTrue(raw.endswith(b"\n"))
        self.assertNotIn(b"\r", raw)


class LabelReviewHelpers(unittest.TestCase):
    def test_agreement(self):
        import build_label_review as blr
        mine = {"N1": (["A01"], ["K01", "K02"]), "N2": ([], ["K03"]), "N3": (["G06"], [])}
        second = {"N1": (["A01"], ["K01"]), "N2": (["ZA1"], ["K03"]), "N3": ([], [])}
        a = blr.agreement(mine, second)
        self.assertEqual(a["副方向"]["exact"], 1)
        self.assertEqual(a["技能"]["exact"], 2)
        self.assertEqual(a["技能"]["overlap"], 3)
        self.assertAlmostEqual(a["技能"]["jaccard"], (0.5 + 1 + 1) / 3)
        self.assertAlmostEqual(a["副方向"]["precision_vs_second"], 1 / 2)

    def test_robot_figure(self):
        import build_label_review as blr
        nodes = {"N1": {"name": "人形机器人进入家庭", "criteria": "", "direction": "A07"},
                 "N2": {"name": "护理", "criteria": "具身智能护理员", "direction": "ZB1"},
                 "N3": {"name": "机器人本体量产", "criteria": "", "direction": "R01"},
                 "N4": {"name": "机器人税", "criteria": "", "direction": "ZA2"}}
        lab = {"N1": {"副方向": "R01", "技能": ""}, "N2": {"副方向": "", "技能": "K31"}, "N3": {"副方向": "", "技能": ""},
               "N4": {"副方向": "", "技能": "KX16"}}
        f = blr.robot_figure(nodes, lab, {"K31": "DISC07", "KX16": "DISC08"})
        self.assertEqual(f["hits"], ["N1", "N2", "N4"])
        self.assertEqual(f["either"], ["N1", "N2"])

    def test_sample_is_fixed(self):
        import build_label_review as blr
        ids = [f"N{i}" for i in range(1, 5000)]
        self.assertEqual(blr.self_check_sample(ids), blr.self_check_sample(list(reversed(ids))))
        self.assertEqual(len(blr.self_check_sample(ids)), 200)


if __name__ == "__main__":
    unittest.main()
