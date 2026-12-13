#!/usr/bin/env python3
"""把 cyberpunk2048data 的发布包（“奇点纪元”情景图谱的快照）导入本仓库。

只用 Python 标准库，Python 3.9 起可用。放在上游仓库的 data/scenario/ 下运行。

发布包是一个目录，里面有：
  scenario-graph.json   节点、连线、终局、墓碑记录、平台扩展的分类，以及格式版本、来源、内容校验值、字段说明
  csv/*.csv             同样的内容，中文表头，Excel 可直接打开
  manifest.json         每个文件的 SHA-256 和字节数

脚本做的事：
  1. 取包：默认离线，用 --package 指向本地的包目录（或其中的 manifest.json）；也可以用 --url 给出包目录的网址。
  2. 核对：manifest.json 里每个文件的字节数和 SHA-256、scenario-graph.json 的内容校验值、条数。
     任何一项不对就报错退出（退出码 1），不写任何文件。
  3. 检查分类：包里节点用到的方向、技能编号，要么在本地的分类里（--taxonomy 指向上游的年表数据文件，
     默认 data/timeline/history.json），要么在包自带的平台扩展里。对不上的列出来作为警告，不拦。
     包所依据的上游提交与本地不一致时也给警告。
  4. 写入 --dest（默认 data/scenario/）：包里的文件原样拷过去，再写一个 SOURCE.json，记下来自哪个仓库、
     版本号、提交、校验值，以及许可证、版权和上游材料的署名（转用快照时要保留）。上次导入留下、这次包里已经没有的文件会删掉；目录里别的文件（例如本脚本、说明）不动。
     同一个包导入两次，结果逐字节相同。

用法：
  python3 data/scenario/import_scenario.py --package ~/Downloads/v0.1.0
  python3 data/scenario/import_scenario.py --url https://example.org/releases/v0.1.0/
  python3 data/scenario/import_scenario.py --package ./v0.1.0 --taxonomy data/timeline/history.json --dry-run

退出码：0 成功（可能有警告）；1 包没通过核对或写入失败；2 参数不对。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple

FORMAT = "cyberpunk2048data/scenario-graph"
MANIFEST_FORMAT = "cyberpunk2048data/release-manifest"
SUPPORTED_FORMAT_VERSION = 1
GRAPH_FILE = "scenario-graph.json"
MANIFEST_FILE = "manifest.json"
SOURCE_FILE = "SOURCE.json"
DEFAULT_TAXONOMY = "data/timeline/history.json"
DEFAULT_DEST = "data/scenario"
DOWNLOAD_TIMEOUT = 60


class PackageError(Exception):
    """包没通过核对。"""


# ---------------------------------------------------------------- 工具


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def canonical_json(value: Any) -> bytes:
    """规范写法：与发布包算内容校验值的写法逐字节相同（键按码位排序、无空白、UTF-8）。"""
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def load_json(path: Path) -> Any:
    try:
        with path.open("r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError) as e:
        raise PackageError("读不了 {}：{}".format(path.name, e))


def safe_relpath(p: Any) -> str:
    """清单里的路径必须是包内的相对路径，不能跑到包外面去。"""
    if not isinstance(p, str) or p == "":
        raise PackageError("清单里有空的或不是字符串的路径")
    if p.startswith("/") or "\\" in p or ":" in p:
        raise PackageError("清单里的路径不合规矩：{}".format(p))
    parts = p.split("/")
    if any(part in ("", ".", "..") for part in parts):
        raise PackageError("清单里的路径不合规矩：{}".format(p))
    return p


def dump_json(value: Any) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


# ---------------------------------------------------------------- 取包


def locate_package(arg: str) -> Path:
    """--package 可以是包目录、包里的 manifest.json 或 scenario-graph.json。返回包目录。"""
    p = Path(arg).expanduser()
    if p.is_dir():
        root = p
    elif p.is_file():
        root = p.parent
    else:
        raise PackageError("找不到发布包：{}".format(arg))
    if not (root / MANIFEST_FILE).is_file():
        raise PackageError("{} 里没有 {}".format(root, MANIFEST_FILE))
    return root


def fetch_package(url: str, workdir: Path) -> Path:
    """从网址取包：先取 manifest.json，再按清单逐个取文件，放进 workdir。支持 http(s) 和 file://。"""
    base = url
    if base.endswith("/" + MANIFEST_FILE):
        base = base[: -len(MANIFEST_FILE)]
    if not base.endswith("/"):
        base += "/"

    def get(rel: str) -> bytes:
        target = urllib.parse.urljoin(base, urllib.parse.quote(rel))
        try:
            with urllib.request.urlopen(target, timeout=DOWNLOAD_TIMEOUT) as resp:
                return resp.read()
        except Exception as e:  # 网络错误的种类很多，统一报出
            raise PackageError("取不到 {}：{}".format(target, e))

    manifest_bytes = get(MANIFEST_FILE)
    (workdir / MANIFEST_FILE).write_bytes(manifest_bytes)
    try:
        manifest = json.loads(manifest_bytes.decode("utf-8"))
    except ValueError as e:
        raise PackageError("{} 不是合法的 JSON：{}".format(MANIFEST_FILE, e))
    for entry in manifest.get("files", []) if isinstance(manifest, dict) else []:
        rel = safe_relpath(entry.get("path") if isinstance(entry, dict) else None)
        target = workdir.joinpath(*rel.split("/"))
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(get(rel))
    return workdir


# ---------------------------------------------------------------- 核对


def verify_package(root: Path) -> Tuple[Dict[str, Any], Dict[str, Any], bytes]:
    """核对清单和内容。全部通过返回 (清单, 图谱, 清单的原始字节)；有任何问题抛 PackageError，列出全部问题。"""
    manifest_bytes = (root / MANIFEST_FILE).read_bytes()
    try:
        manifest = json.loads(manifest_bytes.decode("utf-8"))
    except ValueError as e:
        raise PackageError("{} 不是合法的 JSON：{}".format(MANIFEST_FILE, e))
    if not isinstance(manifest, dict) or manifest.get("format") != MANIFEST_FORMAT:
        raise PackageError("{} 的 format 不是 {}".format(MANIFEST_FILE, MANIFEST_FORMAT))
    version = manifest.get("format_version")
    if not isinstance(version, int) or version > SUPPORTED_FORMAT_VERSION:
        raise PackageError("清单的格式版本 {} 比本脚本支持的 {} 新，请换新版的导入脚本".format(version, SUPPORTED_FORMAT_VERSION))

    problems: List[str] = []
    entries = manifest.get("files")
    if not isinstance(entries, list) or not entries:
        raise PackageError("清单里没有文件列表")
    seen: Set[str] = set()
    for entry in entries:
        if not isinstance(entry, dict):
            problems.append("清单里有一项不是对象")
            continue
        rel = safe_relpath(entry.get("path"))
        if rel in seen:
            problems.append("清单里重复列出：{}".format(rel))
        seen.add(rel)
        path = root.joinpath(*rel.split("/"))
        if not path.is_file():
            problems.append("缺文件：{}".format(rel))
            continue
        data = path.read_bytes()
        if len(data) != entry.get("bytes"):
            problems.append("字节数不对：{}（清单 {}，实际 {}）".format(rel, entry.get("bytes"), len(data)))
        if sha256_bytes(data) != entry.get("sha256"):
            problems.append("SHA-256 不对：{}".format(rel))
    if GRAPH_FILE not in seen:
        problems.append("清单里没有 {}".format(GRAPH_FILE))
    if problems:
        raise PackageError("发布包没通过核对：\n  " + "\n  ".join(problems))

    graph = load_json(root / GRAPH_FILE)
    if not isinstance(graph, dict) or graph.get("format") != FORMAT:
        raise PackageError("{} 的 format 不是 {}".format(GRAPH_FILE, FORMAT))
    gv = graph.get("format_version")
    if not isinstance(gv, int) or gv > SUPPORTED_FORMAT_VERSION:
        raise PackageError("图谱的格式版本 {} 比本脚本支持的 {} 新，请换新版的导入脚本".format(gv, SUPPORTED_FORMAT_VERSION))
    content = graph.get("content")
    if not isinstance(content, dict):
        raise PackageError("{} 里没有 content".format(GRAPH_FILE))
    actual = sha256_bytes(canonical_json(content))
    if actual != graph.get("content_sha256"):
        problems.append("内容校验值不对：文件里写的是 {}，按内容算出 {}".format(graph.get("content_sha256"), actual))
    if manifest.get("content_sha256") != graph.get("content_sha256"):
        problems.append("清单和图谱里的内容校验值不一致")
    release = graph.get("release") if isinstance(graph.get("release"), dict) else {}
    if release.get("version") != manifest.get("version"):
        problems.append("清单和图谱里的版本号不一致：{} / {}".format(manifest.get("version"), release.get("version")))
    if release.get("commit") != manifest.get("commit"):
        problems.append("清单和图谱里的提交不一致")
    counts = graph.get("counts") if isinstance(graph.get("counts"), dict) else {}
    for key in ("nodes", "edges", "endings", "tombstones"):
        items = content.get(key)
        if not isinstance(items, list):
            problems.append("content 里没有 {}".format(key))
        elif counts.get(key) != len(items):
            problems.append("{} 的条数不对：counts 写 {}，实际 {}".format(key, counts.get(key), len(items)))
    if problems:
        raise PackageError("发布包没通过核对：\n  " + "\n  ".join(problems))
    return manifest, graph, manifest_bytes


# ---------------------------------------------------------------- 分类


def collect_ids(value: Any, out: Set[str]) -> None:
    """收集 JSON 里所有对象的 id 字段。上游的年表数据把学科、技能、主线、方向都写成带 id 的对象。"""
    stack = [value]
    while stack:
        v = stack.pop()
        if isinstance(v, dict):
            i = v.get("id")
            if isinstance(i, str):
                out.add(i)
            stack.extend(v.values())
        elif isinstance(v, list):
            stack.extend(v)


def load_local_codes(paths: Iterable[Path]) -> Set[str]:
    codes: Set[str] = set()
    for p in paths:
        files = sorted(p.rglob("*.json")) if p.is_dir() else [p]
        for f in files:
            try:
                with f.open("r", encoding="utf-8") as fh:
                    collect_ids(json.load(fh), codes)
            except (OSError, ValueError) as e:
                raise PackageError("读不了分类文件 {}：{}".format(f, e))
    return codes


def package_codes(graph: Dict[str, Any]) -> Set[str]:
    """包自带的平台扩展：社会议题线、扩展学科和技能、旧编号。"""
    ext = graph["content"].get("taxonomy_extension") or {}
    codes: Set[str] = set()
    for key in ("sectors", "directions", "disciplines", "skills"):
        for item in ext.get(key) or []:
            if isinstance(item, dict) and isinstance(item.get("id"), str):
                codes.add(item["id"])
    for item in ext.get("legacy_map") or []:
        if isinstance(item, dict) and isinstance(item.get("legacy"), str):
            codes.add(item["legacy"])
    return codes


def used_codes(graph: Dict[str, Any]) -> Dict[str, List[str]]:
    """节点用到的方向、技能编号 → 用到它的节点。所属门槛是节点编号时不算。"""
    nodes = graph["content"]["nodes"]
    node_ids = {n.get("id") for n in nodes if isinstance(n, dict)}
    used: Dict[str, List[str]] = {}

    def add(code: Any, node_id: str) -> None:
        if isinstance(code, str) and code:
            used.setdefault(code, []).append(node_id)

    for n in nodes:
        if not isinstance(n, dict):
            continue
        nid = str(n.get("id"))
        add(n.get("direction"), nid)
        add(n.get("direction_original"), nid)
        for key in ("directions_secondary", "skills"):
            for code in n.get(key) or []:
                add(code, nid)
        threshold = n.get("threshold")
        if isinstance(threshold, str) and threshold not in node_ids:
            add(threshold, nid)
    return used


def taxonomy_warnings(graph: Dict[str, Any], local: Optional[Set[str]]) -> List[str]:
    if local is None:
        return ["没有找到本地的分类文件（--taxonomy），跳过方向、技能编号的核对"]
    known = local | package_codes(graph)
    missing = {code: nodes for code, nodes in used_codes(graph).items() if code not in known}
    if not missing:
        return []
    lines = ["包里有 {} 个方向或技能编号既不在本地分类里，也不在包自带的平台扩展里：".format(len(missing))]
    for code in sorted(missing):
        nodes = sorted(set(missing[code]))
        shown = "、".join(nodes[:5]) + ("等 {} 个节点".format(len(nodes)) if len(nodes) > 5 else "")
        lines.append("  {}（{}）".format(code, shown))
    return ["\n".join(lines)]


def local_commit(repo: Path, given: Optional[str]) -> Optional[str]:
    if given:
        return given
    try:
        out = subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"], capture_output=True, text=True, check=True)
        return out.stdout.strip() or None
    except (OSError, subprocess.CalledProcessError):
        return None


def commit_warnings(graph: Dict[str, Any], local: Optional[str]) -> List[str]:
    based = graph.get("based_on") if isinstance(graph.get("based_on"), dict) else {}
    want = based.get("commit")
    if not want:
        return ["发布包没有写明所依据的上游提交"]
    if local is None:
        return ["无法确定本地的提交（不是 git 仓库，也没给 --upstream-commit），跳过提交的比较"]
    if not (want.startswith(local) or local.startswith(want)):
        return ["发布包依据的上游提交是 {}，本地是 {}；分类可能已经变了，请看上面的编号核对".format(want, local)]
    return []


# ---------------------------------------------------------------- 写入


def source_record(manifest: Dict[str, Any], graph: Dict[str, Any], manifest_bytes: bytes) -> Dict[str, Any]:
    release = graph.get("release") or {}
    based = graph.get("based_on") or {}
    files = [{"path": e["path"], "bytes": e["bytes"], "sha256": e["sha256"]} for e in manifest["files"]]
    files.append({"path": MANIFEST_FILE, "bytes": len(manifest_bytes), "sha256": sha256_bytes(manifest_bytes)})
    files.sort(key=lambda e: e["path"])
    return {
        "description": "本目录里的情景图谱快照由 import_scenario.py 从 cyberpunk2048data 的发布包导入，不要手改；要更新就导入新版本的包。许可证和版权见 license，其中上游材料的署名见 attribution，转用时都要保留。",
        "project": release.get("project"),
        "repository": release.get("repository"),
        "version": release.get("version"),
        "commit": release.get("commit"),
        "commit_date": release.get("commit_date"),
        "format": graph.get("format"),
        "format_version": graph.get("format_version"),
        "content_sha256": graph.get("content_sha256"),
        "based_on": {"repository": based.get("repository"), "commit": based.get("commit"), "timeline_as_of": based.get("timeline_as_of")},
        "license": graph.get("license"),
        "attribution": graph.get("attribution") or [],
        "counts": graph.get("counts"),
        "files": files,
    }


def write_snapshot(root: Path, manifest: Dict[str, Any], graph: Dict[str, Any], manifest_bytes: bytes, dest: Path) -> Tuple[List[str], List[str]]:
    """把包里的文件和 SOURCE.json 写进 dest。先写到临时目录，再逐个替换。返回 (写入的文件, 删掉的旧文件)。"""
    dest.mkdir(parents=True, exist_ok=True)
    new_files = sorted(e["path"] for e in manifest["files"]) + [MANIFEST_FILE]
    old_files: List[str] = []
    old_source = dest / SOURCE_FILE
    if old_source.is_file():
        try:
            old = json.loads(old_source.read_text(encoding="utf-8"))
            old_files = [safe_relpath(e["path"]) for e in old.get("files", []) if isinstance(e, dict)]
        except (OSError, ValueError, KeyError, PackageError):
            old_files = []
    stage = Path(tempfile.mkdtemp(prefix=".import-", dir=str(dest)))
    try:
        for rel in new_files:
            target = stage.joinpath(*rel.split("/"))
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(str(root.joinpath(*rel.split("/"))), str(target))
        (stage / SOURCE_FILE).write_bytes(dump_json(source_record(manifest, graph, manifest_bytes)))
        written = new_files + [SOURCE_FILE]
        for rel in written:
            final = dest.joinpath(*rel.split("/"))
            final.parent.mkdir(parents=True, exist_ok=True)
            os.replace(str(stage.joinpath(*rel.split("/"))), str(final))
    finally:
        shutil.rmtree(str(stage), ignore_errors=True)
    removed = []
    for rel in sorted(set(old_files) - set(new_files) - {SOURCE_FILE}):
        p = dest.joinpath(*rel.split("/"))
        if p.is_file():
            p.unlink()
            removed.append(rel)
            # 顺手删掉因此变空的子目录（不会删到 dest 本身）。
            parent = p.parent
            while parent != dest and parent.is_dir() and not any(parent.iterdir()):
                parent.rmdir()
                parent = parent.parent
    return written, removed


# ---------------------------------------------------------------- 主程序


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="import_scenario.py",
        description="把 cyberpunk2048data 的发布包（情景图谱快照）核对后导入本仓库。只用 Python 标准库。",
        epilog="退出码：0 成功（可能有警告）；1 包没通过核对或写入失败；2 参数不对。",
    )
    src = p.add_mutually_exclusive_group(required=True)
    src.add_argument("--package", metavar="路径", help="本地的发布包目录，或其中的 manifest.json（默认方式，离线）")
    src.add_argument("--url", metavar="网址", help="发布包目录的网址（http、https 或 file://），先下载到临时目录再核对")
    p.add_argument("--dest", metavar="目录", default=DEFAULT_DEST, help="写到哪里（默认 {}）".format(DEFAULT_DEST))
    p.add_argument(
        "--taxonomy",
        metavar="路径",
        action="append",
        help="本地的分类文件或目录（上游的年表数据，如 {}），可给多个；不给时找 --repo 下的默认文件".format(DEFAULT_TAXONOMY),
    )
    p.add_argument("--repo", metavar="目录", default=".", help="上游仓库的根目录，用来找默认分类文件和当前提交（默认当前目录）")
    p.add_argument("--upstream-commit", metavar="提交", help="本地上游的提交编号；不给时用 git rev-parse HEAD")
    p.add_argument("--dry-run", action="store_true", help="只核对、只报告，不写文件")
    return p


def run(argv: Optional[List[str]] = None) -> int:
    args = build_parser().parse_args(argv)
    workdir: Optional[str] = None
    try:
        if args.url:
            workdir = tempfile.mkdtemp(prefix="scenario-package-")
            root = fetch_package(args.url, Path(workdir))
            where = args.url
        else:
            root = locate_package(args.package)
            where = str(root)
        manifest, graph, manifest_bytes = verify_package(root)

        repo = Path(args.repo)
        tax_paths: List[Path] = [Path(t) for t in args.taxonomy] if args.taxonomy else []
        if not tax_paths and (repo / DEFAULT_TAXONOMY).is_file():
            tax_paths = [repo / DEFAULT_TAXONOMY]
        for t in tax_paths:
            if not t.exists():
                raise PackageError("找不到分类文件：{}".format(t))
        local = load_local_codes(tax_paths) if tax_paths else None
        warnings = taxonomy_warnings(graph, local) + commit_warnings(graph, local_commit(repo, args.upstream_commit))

        release = graph["release"]
        counts = graph["counts"]
        print("发布包：{}".format(where))
        print("  版本 {}，提交 {}（{}）".format(release.get("version"), release.get("commit"), release.get("commit_date")))
        print(
            "  节点 {}，连线 {}，终局 {}，终点节点 {}，墓碑记录 {}".format(
                counts.get("nodes"), counts.get("edges"), counts.get("endings"), counts.get("terminal_nodes"), counts.get("tombstones")
            )
        )
        print("  内容校验值 {}（已核对）".format(graph.get("content_sha256")))
        lic = graph.get("license") if isinstance(graph.get("license"), dict) else {}
        if lic.get("spdx"):
            print("  许可证 {}，{}".format(lic.get("spdx"), lic.get("copyright")))
        for a in graph.get("attribution") or []:
            if isinstance(a, dict):
                print("  上游署名：{}，{}，{}".format(a.get("source"), a.get("copyright"), a.get("license")))
        for w in warnings:
            print("警告：" + w)
        if args.dry_run:
            print("只核对（--dry-run），没有写文件。")
            return 0
        dest = Path(args.dest)
        written, removed = write_snapshot(root, manifest, graph, manifest_bytes, dest)
        print("写入 {}：{} 个文件".format(dest, len(written)))
        for rel in removed:
            print("  删掉上次导入留下的 {}".format(rel))
        return 0
    except PackageError as e:
        print("导入失败：{}".format(e), file=sys.stderr)
        print("没有写任何文件。", file=sys.stderr)
        return 1
    except OSError as e:
        print("导入失败：{}".format(e), file=sys.stderr)
        return 1
    finally:
        if workdir is not None:
            shutil.rmtree(workdir, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(run())
