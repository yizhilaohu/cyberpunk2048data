"""import_scenario.py 的测试。只用标准库，不联网。

运行：python3 -m unittest discover -s integrations/upstream/tests -v
样例包在 integrations/upstream/fixtures/sample/，由 packages/graph-core/test/release.test.ts 生成并核对。
"""

from __future__ import annotations

import ast
import hashlib
import importlib.util
import csv
import io
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Dict, List

HERE = Path(__file__).resolve().parent
SCRIPT = HERE.parent / "import_scenario.py"
FIXTURES = HERE.parent / "fixtures"
SAMPLE = FIXTURES / "sample"
TAXONOMY = FIXTURES / "upstream_taxonomy.json"
UPSTREAM_COMMIT = "1111111111111111111111111111111111111111"

spec = importlib.util.spec_from_file_location("import_scenario", str(SCRIPT))
assert spec is not None and spec.loader is not None
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)  # type: ignore[union-attr]


def snapshot(root: Path) -> Dict[str, bytes]:
    if not root.exists():
        return {}
    return {p.relative_to(root).as_posix(): p.read_bytes() for p in sorted(root.rglob("*")) if p.is_file()}


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class ImportTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.pkg = self.tmp / "pkg"
        shutil.copytree(str(SAMPLE), str(self.pkg))
        self.dest = self.tmp / "dest"

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def run_script(self, *args: str, cwd: Path = None) -> subprocess.CompletedProcess:  # type: ignore[assignment]
        return subprocess.run(
            [sys.executable, str(SCRIPT), *args],
            cwd=str(cwd or self.tmp),
            capture_output=True,
            text=True,
            encoding="utf-8",
        )

    def run_import(self, *extra: str, package: Path = None) -> subprocess.CompletedProcess:  # type: ignore[assignment]
        return self.run_script(
            "--package",
            str(package or self.pkg),
            "--dest",
            str(self.dest),
            "--taxonomy",
            str(TAXONOMY),
            "--upstream-commit",
            UPSTREAM_COMMIT,
            *extra,
        )

    def assert_ok(self, r: subprocess.CompletedProcess) -> None:
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

    def assert_refused(self, r: subprocess.CompletedProcess, needle: str) -> None:
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn(needle, r.stderr)
        self.assertIn("没有写任何文件", r.stderr)

    # -- 改包用的小工具

    def manifest(self) -> dict:
        return json.loads((self.pkg / "manifest.json").read_text(encoding="utf-8"))

    def write_manifest(self, m: dict) -> None:
        (self.pkg / "manifest.json").write_text(json.dumps(m, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    def reseal(self) -> None:
        """改了包里的文件之后，按实际内容重写清单里的字节数和校验值（模拟一个“清单自洽但内容被改”的包）。"""
        m = self.manifest()
        for e in m["files"]:
            data = (self.pkg / e["path"]).read_bytes()
            e["bytes"] = len(data)
            e["sha256"] = sha(data)
        self.write_manifest(m)

    def graph(self) -> dict:
        return json.loads((self.pkg / "scenario-graph.json").read_text(encoding="utf-8"))

    def write_graph(self, g: dict) -> None:
        (self.pkg / "scenario-graph.json").write_text(json.dumps(g, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


class HappyPathTest(ImportTestCase):
    def test_imports_files_byte_for_byte_and_writes_source(self) -> None:
        r = self.run_import()
        self.assert_ok(r)
        self.assertNotIn("警告", r.stdout)
        self.assertIn("节点 4，连线 3，终局 1，终点节点 1，墓碑记录 1", r.stdout)
        got = snapshot(self.dest)
        want = snapshot(self.pkg)
        self.assertEqual(sorted(got), sorted(list(want) + ["SOURCE.json"]))
        for rel, data in want.items():
            self.assertEqual(got[rel], data, rel)
        source = json.loads(got["SOURCE.json"].decode("utf-8"))
        graph = self.graph()
        self.assertEqual(source["content_sha256"], graph["content_sha256"])
        self.assertEqual(source["version"], "v0.0.1-sample")
        self.assertEqual(source["commit"], graph["release"]["commit"])
        self.assertEqual(source["repository"], graph["release"]["repository"])
        self.assertEqual(source["based_on"]["commit"], UPSTREAM_COMMIT)
        self.assertEqual(source["counts"], graph["counts"])
        # 许可证、版权和上游署名随快照一起写下。
        self.assertEqual(source["license"], graph["license"])
        self.assertEqual(source["license"]["spdx"], "CC-BY-NC-4.0")
        self.assertEqual(source["license"]["copyright"], "Copyright (c) 2026 样例团队")
        self.assertEqual(source["attribution"], graph["attribution"])
        self.assertEqual(source["attribution"][0]["copyright"], "Copyright (c) 2026 样例上游作者")
        self.assertIn("许可证 CC-BY-NC-4.0，Copyright (c) 2026 样例团队", r.stdout)
        self.assertIn("上游署名：upstream，Copyright (c) 2026 样例上游作者，CC BY-NC 4.0", r.stdout)
        self.assertEqual([f["path"] for f in source["files"]], sorted(want))
        for f in source["files"]:
            self.assertEqual(f["sha256"], sha(want[f["path"]]))
            self.assertEqual(f["bytes"], len(want[f["path"]]))
        self.assertTrue(got["SOURCE.json"].endswith(b"\n"))

    def test_exclusion_edges_pass(self) -> None:
        # 第四种关系“互斥”：脚本对关系没有白名单，含互斥线的包照常导入，不报警告。
        edges = self.graph()["content"]["edges"]
        rels = {e["relation"] for e in edges}
        self.assertIn("互斥", rels)
        self.assertLessEqual(rels, {"前提", "促进", "抑制", "互斥"})
        allowed = [f for f in self.graph()["fields"]["edge"] if f["key"] == "relation"][0]["values"]
        self.assertEqual(sorted(allowed), sorted(["前提", "促进", "抑制", "互斥"]))
        r = self.run_import()
        self.assert_ok(r)
        self.assertNotIn("警告", r.stdout)
        self.assertIn("连线 3", r.stdout)

    def test_same_package_twice_is_byte_identical(self) -> None:
        self.assert_ok(self.run_import())
        first = snapshot(self.dest)
        self.assert_ok(self.run_import())
        self.assertEqual(snapshot(self.dest), first)
        other = self.tmp / "other"
        r = self.run_script("--package", str(self.pkg), "--dest", str(other), "--taxonomy", str(TAXONOMY))
        self.assert_ok(r)
        self.assertEqual(snapshot(other), first)

    def test_package_may_name_manifest_or_graph_file(self) -> None:
        self.assert_ok(self.run_import())
        want = snapshot(self.dest)
        for name in ("manifest.json", "scenario-graph.json"):
            shutil.rmtree(str(self.dest))
            self.assert_ok(self.run_import(package=self.pkg / name))
            self.assertEqual(snapshot(self.dest), want)

    def test_default_dest_is_data_scenario(self) -> None:
        r = self.run_script("--package", str(self.pkg), "--taxonomy", str(TAXONOMY))
        self.assert_ok(r)
        self.assertTrue((self.tmp / "data" / "scenario" / "SOURCE.json").is_file())

    def test_dry_run_writes_nothing(self) -> None:
        r = self.run_import("--dry-run")
        self.assert_ok(r)
        self.assertIn("没有写文件", r.stdout)
        self.assertFalse(self.dest.exists())

    def test_file_url(self) -> None:
        self.assert_ok(self.run_import())
        want = snapshot(self.dest)
        shutil.rmtree(str(self.dest))
        url = self.pkg.as_uri() + "/"
        r = self.run_script("--url", url, "--dest", str(self.dest), "--taxonomy", str(TAXONOMY), "--upstream-commit", UPSTREAM_COMMIT)
        self.assert_ok(r)
        self.assertEqual(snapshot(self.dest), want)
        # 网址也可以直接写到 manifest.json。
        shutil.rmtree(str(self.dest))
        r = self.run_script("--url", (self.pkg / "manifest.json").as_uri(), "--dest", str(self.dest), "--taxonomy", str(TAXONOMY))
        self.assert_ok(r)
        self.assertEqual(snapshot(self.dest), want)

    def test_stale_files_removed_other_files_kept(self) -> None:
        self.assert_ok(self.run_import())
        (self.dest / "README.md").write_text("上游自己的说明", encoding="utf-8")
        (self.dest / "import_scenario.py").write_text("# 脚本本身", encoding="utf-8")
        # 新版本的包少了墓碑记录表。
        (self.pkg / "csv" / "tombstones.csv").unlink()
        m = self.manifest()
        m["files"] = [e for e in m["files"] if e["path"] != "csv/tombstones.csv"]
        self.write_manifest(m)
        r = self.run_import()
        self.assert_ok(r)
        self.assertIn("删掉上次导入留下的 csv/tombstones.csv", r.stdout)
        self.assertFalse((self.dest / "csv" / "tombstones.csv").exists())
        self.assertTrue((self.dest / "csv" / "nodes.csv").exists())
        self.assertEqual((self.dest / "README.md").read_text(encoding="utf-8"), "上游自己的说明")
        self.assertTrue((self.dest / "import_scenario.py").exists())
        self.assertEqual([p.name for p in self.dest.iterdir() if p.name.startswith(".import-")], [])

    def test_csv_opens_with_stdlib_csv(self) -> None:
        raw = (self.pkg / "csv" / "nodes.csv").read_bytes()
        self.assertTrue(raw.startswith(b"\xef\xbb\xbf"))
        rows = list(csv.reader(io.StringIO(raw.decode("utf-8-sig"), newline="")))
        header = rows[0]
        self.assertEqual(header[0], "编号")
        n1 = dict(zip(header, rows[1]))
        self.assertEqual(n1["编号"], "N1")
        self.assertEqual(n1["注意"], '含逗号, "引号"\n和换行')
        self.assertEqual(len(rows), 1 + self.graph()["counts"]["nodes"])


class RefusalTest(ImportTestCase):
    """包不对时退出码 1，一个文件也不写；已有的快照原样不动。"""

    def flip_byte(self, rel: str, offset: int) -> None:
        p = self.pkg / rel
        data = bytearray(p.read_bytes())
        data[offset] ^= 0x01
        p.write_bytes(bytes(data))

    def test_one_flipped_byte_in_graph_is_refused(self) -> None:
        size = (self.pkg / "scenario-graph.json").stat().st_size
        for offset in (0, size // 2, size - 2):
            with self.subTest(offset=offset):
                shutil.rmtree(str(self.pkg))
                shutil.copytree(str(SAMPLE), str(self.pkg))
                self.flip_byte("scenario-graph.json", offset)
                self.assert_refused(self.run_import(), "SHA-256 不对：scenario-graph.json")
                self.assertFalse(self.dest.exists())

    def test_one_flipped_byte_in_csv_is_refused(self) -> None:
        self.flip_byte("csv/nodes.csv", 10)
        self.assert_refused(self.run_import(), "SHA-256 不对：csv/nodes.csv")
        self.assertFalse(self.dest.exists())

    def test_refusal_leaves_existing_snapshot_untouched(self) -> None:
        self.assert_ok(self.run_import())
        before = snapshot(self.dest)
        self.flip_byte("csv/edges.csv", 5)
        self.assert_refused(self.run_import(), "csv/edges.csv")
        self.assertEqual(snapshot(self.dest), before)

    def test_size_mismatch(self) -> None:
        with (self.pkg / "csv" / "endings.csv").open("ab") as f:
            f.write(b"x")
        self.assert_refused(self.run_import(), "字节数不对：csv/endings.csv")

    def test_missing_file(self) -> None:
        (self.pkg / "csv" / "edges.csv").unlink()
        self.assert_refused(self.run_import(), "缺文件：csv/edges.csv")

    def test_tampered_manifest_is_refused(self) -> None:
        m = self.manifest()
        m["files"][0]["sha256"] = "0" * 64
        self.write_manifest(m)
        self.assert_refused(self.run_import(), "SHA-256 不对")

    def test_content_checksum_checked_even_if_manifest_resealed(self) -> None:
        g = self.graph()
        g["content"]["nodes"][0]["name"] = "被改过的名字"
        self.write_graph(g)
        self.reseal()
        self.assert_refused(self.run_import(), "内容校验值不对")
        self.assertFalse(self.dest.exists())

    def test_counts_checked(self) -> None:
        g = self.graph()
        g["counts"]["nodes"] = 5
        self.write_graph(g)
        self.reseal()
        self.assert_refused(self.run_import(), "nodes 的条数不对")

    def test_manifest_and_graph_must_agree(self) -> None:
        m = self.manifest()
        m["version"] = "v9.9.9"
        self.write_manifest(m)
        self.assert_refused(self.run_import(), "版本号不一致")

    def test_path_traversal_refused(self) -> None:
        for bad in ("../evil.txt", "/etc/passwd", "csv/../../x", "a\\b", "C:/x", "./csv/nodes.csv"):
            with self.subTest(path=bad):
                m = json.loads((SAMPLE / "manifest.json").read_text(encoding="utf-8"))
                m["files"].append({"path": bad, "bytes": 0, "sha256": sha(b"")})
                self.write_manifest(m)
                self.assert_refused(self.run_import(), "路径不合规矩")
                self.assertFalse(self.dest.exists())
                self.assertFalse((self.tmp / "evil.txt").exists())

    def test_newer_format_version_refused(self) -> None:
        m = self.manifest()
        m["format_version"] = 2
        self.write_manifest(m)
        self.assert_refused(self.run_import(), "比本脚本支持的 1 新")

    def test_wrong_format_refused(self) -> None:
        m = self.manifest()
        m["format"] = "something/else"
        self.write_manifest(m)
        self.assert_refused(self.run_import(), "format 不是")

    def test_not_a_package(self) -> None:
        empty = self.tmp / "empty"
        empty.mkdir()
        self.assert_refused(self.run_import(package=empty), "没有 manifest.json")
        self.assert_refused(self.run_import(package=self.tmp / "nope"), "找不到发布包")

    def test_tampered_file_url_refused(self) -> None:
        self.flip_byte("scenario-graph.json", 100)
        r = self.run_script("--url", self.pkg.as_uri(), "--dest", str(self.dest), "--taxonomy", str(TAXONOMY))
        self.assert_refused(r, "SHA-256 不对")
        self.assertFalse(self.dest.exists())

    def test_unreachable_url_refused(self) -> None:
        r = self.run_script("--url", (self.tmp / "missing").as_uri(), "--dest", str(self.dest))
        self.assert_refused(r, "取不到")


class WarningTest(ImportTestCase):
    def write_taxonomy(self, data: dict, name: str = "tax.json") -> Path:
        p = self.tmp / name
        p.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        return p

    def test_unknown_codes_are_listed_but_do_not_block(self) -> None:
        full = json.loads(TAXONOMY.read_text(encoding="utf-8"))
        full["directions"] = [d for d in full["directions"] if d["id"] != "C10"]
        tax = self.write_taxonomy(full)
        r = self.run_script("--package", str(self.pkg), "--dest", str(self.dest), "--taxonomy", str(tax), "--upstream-commit", UPSTREAM_COMMIT)
        self.assert_ok(r)
        self.assertIn("警告：包里有 1 个方向或技能编号", r.stdout)
        self.assertIn("C10（N2）", r.stdout)
        self.assertTrue((self.dest / "SOURCE.json").is_file())

    def test_platform_extension_codes_are_accepted(self) -> None:
        # ZA1、KX01、旧编号 Z01 不在上游分类里，但在包自带的平台扩展里，不报。
        r = self.run_import()
        self.assert_ok(r)
        for code in ("ZA1", "KX01", "Z01"):
            self.assertNotIn(code, r.stdout)

    def test_skill_codes_are_checked(self) -> None:
        tax = self.write_taxonomy({"directions": [{"id": "A01"}, {"id": "C10"}], "skills": []})
        r = self.run_script("--package", str(self.pkg), "--dest", str(self.dest), "--taxonomy", str(tax), "--upstream-commit", UPSTREAM_COMMIT)
        self.assert_ok(r)
        self.assertIn("K01（N1）", r.stdout)

    def test_taxonomy_may_be_a_directory_or_repeated(self) -> None:
        d = self.tmp / "timeline"
        d.mkdir()
        self.write_taxonomy({"directions": [{"id": "A01"}, {"id": "C10"}]}, "timeline/poc_taxonomy.json")
        self.write_taxonomy({"skills": [{"id": "K01"}]}, "timeline/skills.json")
        r = self.run_script("--package", str(self.pkg), "--dest", str(self.dest), "--taxonomy", str(d), "--upstream-commit", UPSTREAM_COMMIT)
        self.assert_ok(r)
        self.assertNotIn("警告", r.stdout)
        r = self.run_script(
            "--package", str(self.pkg), "--dest", str(self.dest),
            "--taxonomy", str(d / "poc_taxonomy.json"), "--taxonomy", str(d / "skills.json"),
            "--upstream-commit", UPSTREAM_COMMIT,
        )
        self.assert_ok(r)
        self.assertNotIn("警告", r.stdout)

    def test_default_taxonomy_from_repo(self) -> None:
        repo = self.tmp / "upstream"
        (repo / "data" / "timeline").mkdir(parents=True)
        shutil.copyfile(str(TAXONOMY), str(repo / "data" / "timeline" / "history.json"))
        r = self.run_script("--package", str(self.pkg), "--dest", str(self.dest), "--repo", str(repo), "--upstream-commit", UPSTREAM_COMMIT)
        self.assert_ok(r)
        self.assertNotIn("警告", r.stdout)

    def test_missing_taxonomy_skips_check_with_a_note(self) -> None:
        r = self.run_script("--package", str(self.pkg), "--dest", str(self.dest), "--upstream-commit", UPSTREAM_COMMIT)
        self.assert_ok(r)
        self.assertIn("跳过方向、技能编号的核对", r.stdout)

    def test_missing_taxonomy_file_is_an_error(self) -> None:
        r = self.run_script("--package", str(self.pkg), "--dest", str(self.dest), "--taxonomy", str(self.tmp / "nope.json"))
        self.assert_refused(r, "找不到分类文件")

    def test_upstream_commit_mismatch_warns(self) -> None:
        r = self.run_script("--package", str(self.pkg), "--dest", str(self.dest), "--taxonomy", str(TAXONOMY), "--upstream-commit", "2" * 40)
        self.assert_ok(r)
        self.assertIn("发布包依据的上游提交是 " + UPSTREAM_COMMIT, r.stdout)
        self.assertIn("本地是 " + "2" * 40, r.stdout)

    def test_short_commit_prefix_matches(self) -> None:
        r = self.run_script("--package", str(self.pkg), "--dest", str(self.dest), "--taxonomy", str(TAXONOMY), "--upstream-commit", UPSTREAM_COMMIT[:7])
        self.assert_ok(r)
        self.assertNotIn("警告", r.stdout)

    def test_unknown_local_commit_notes(self) -> None:
        # cwd 是临时目录，不是 git 仓库。
        r = self.run_script("--package", str(self.pkg), "--dest", str(self.dest), "--taxonomy", str(TAXONOMY))
        self.assert_ok(r)
        self.assertIn("无法确定本地的提交", r.stdout)

    @unittest.skipIf(shutil.which("git") is None, "本机没有 git")
    def test_local_commit_from_git_head(self) -> None:
        repo = self.tmp / "upstream"
        repo.mkdir()
        g = ["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"]
        subprocess.run(g + ["init", "-q"], check=True)
        (repo / "f.txt").write_text("x", encoding="utf-8")
        subprocess.run(g + ["add", "f.txt"], check=True)
        subprocess.run(g + ["commit", "-q", "-m", "init"], check=True)
        head = subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
        r = self.run_script("--package", str(self.pkg), "--dest", str(self.dest), "--taxonomy", str(TAXONOMY), "--repo", str(repo))
        self.assert_ok(r)
        self.assertIn("本地是 " + head, r.stdout)


class CliTest(ImportTestCase):
    def test_help(self) -> None:
        r = self.run_script("--help")
        self.assertEqual(r.returncode, 0)
        for opt in ("--package", "--url", "--dest", "--taxonomy", "--repo", "--upstream-commit", "--dry-run", "退出码"):
            self.assertIn(opt, r.stdout)

    def test_usage_errors_exit_2(self) -> None:
        self.assertEqual(self.run_script().returncode, 2)
        self.assertEqual(self.run_script("--package", "a", "--url", "b").returncode, 2)


class UnitTest(unittest.TestCase):
    def test_canonical_json_reproduces_package_checksum(self) -> None:
        g = json.loads((SAMPLE / "scenario-graph.json").read_text(encoding="utf-8"))
        self.assertEqual(sha(mod.canonical_json(g["content"])), g["content_sha256"])

    def test_canonical_json_sorts_by_code_point(self) -> None:
        self.assertEqual(mod.canonical_json({"\uffff": 1, "\U0001F600": 2, "b": 3, "a": 4}), '{"a":4,"b":3,"\uffff":1,"\U0001F600":2}'.encode("utf-8"))

    def test_safe_relpath(self) -> None:
        self.assertEqual(mod.safe_relpath("csv/nodes.csv"), "csv/nodes.csv")
        for bad in ("", "/a", "a/../b", "..", "a\\b", "C:x", "./a", "a//b", "a/", None, 3):
            with self.subTest(path=bad):
                with self.assertRaises(mod.PackageError):
                    mod.safe_relpath(bad)

    def test_collect_ids(self) -> None:
        out: set = set()
        mod.collect_ids({"directions": [{"id": "A01", "x": {"id": "K01"}}], "id": "TOP", "list": [[{"id": "S1"}]], "n": {"id": 3}}, out)
        self.assertEqual(out, {"A01", "K01", "TOP", "S1"})


class SourceCodeTest(unittest.TestCase):
    """导入脚本只用标准库，并且能在 Python 3.9 上跑。"""

    ALLOWED = {
        "__future__", "argparse", "hashlib", "json", "os", "shutil", "subprocess", "sys",
        "tempfile", "urllib", "pathlib", "typing",
    }

    def setUp(self) -> None:
        self.src = SCRIPT.read_text(encoding="utf-8")
        self.tree = ast.parse(self.src)

    def imported_modules(self) -> List[str]:
        mods: List[str] = []
        for node in ast.walk(self.tree):
            if isinstance(node, ast.Import):
                mods.extend(a.name.split(".")[0] for a in node.names)
            elif isinstance(node, ast.ImportFrom):
                self.assertEqual(node.level, 0, "不许相对导入")
                mods.append((node.module or "").split(".")[0])
        return mods

    def test_only_standard_library_imports(self) -> None:
        mods = set(self.imported_modules())
        self.assertLessEqual(mods, self.ALLOWED, "导入了白名单以外的模块：{}".format(sorted(mods - self.ALLOWED)))
        stdlib = getattr(sys, "stdlib_module_names", None)  # Python 3.10 起才有
        if stdlib is not None:
            self.assertLessEqual(mods, set(stdlib))

    def test_no_dynamic_imports(self) -> None:
        for node in ast.walk(self.tree):
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
                self.assertNotIn(node.func.id, ("__import__", "exec", "eval"))
        self.assertNotIn("importlib", self.src)

    def test_parses_as_python_39(self) -> None:
        ast.parse(self.src, feature_version=(3, 9))
        self.assertIn("from __future__ import annotations", self.src)
        for node in ast.walk(self.tree):
            self.assertNotEqual(type(node).__name__, "Match", "match 语句要 Python 3.10")

    def test_header_explains_usage(self) -> None:
        doc = ast.get_docstring(self.tree) or ""
        for word in ("--package", "--url", "--taxonomy", "--dest", "SOURCE.json", "退出码", "Python 3.9"):
            self.assertIn(word, doc)


if __name__ == "__main__":
    unittest.main()
