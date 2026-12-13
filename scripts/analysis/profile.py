"""数据画像：一条命令重跑诊断报告里的全部数字。

    python3 scripts/analysis/profile.py            # 写 reports/数据画像/ 和 deliverables/数据画像.xlsx
    python3 scripts/analysis/profile.py --no-xlsx  # 只写 reports/

只读 data/、schema/、sources/，不改任何数据文件。只用 Python 标准库。输出是确定的：跑两次逐字节相同。
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from common import Data, Out, OUT_DIR, XLSX_PATH  # noqa: E402
import sec_time  # noqa: E402
import sec_topic  # noqa: E402
import sec_structure  # noqa: E402
import sec_endings  # noqa: E402
import sec_evidence  # noqa: E402
import sec_text  # noqa: E402
import sec_org  # noqa: E402
import sec_labels  # noqa: E402
import sec_paths  # noqa: E402
import sec_judgments  # noqa: E402
import sec_coverage  # noqa: E402

SECTIONS = [sec_time, sec_topic, sec_structure, sec_endings, sec_evidence, sec_text, sec_org, sec_labels, sec_paths, sec_judgments, sec_coverage]


def main(argv):
    d = Data()
    out = Out()
    out.num("总.节点", len(d.nodes))
    out.num("总.连线", len(d.edges))
    out.num("总.终局", len(d.endings))
    for s in SECTIONS:
        s.run(d, out)
    out.write(OUT_DIR)
    if "--no-xlsx" not in argv:
        import build_xlsx
        build_xlsx.build(out, XLSX_PATH)
    print(f"已写 {OUT_DIR}（{len(out.tables)} 张表，{len(out.numbers)} 个关键数字）")
    if "--no-xlsx" not in argv:
        print(f"已写 {XLSX_PATH}")


if __name__ == "__main__":
    main(sys.argv[1:])
