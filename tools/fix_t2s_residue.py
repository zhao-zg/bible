# -*- coding: utf-8 -*-
"""修复简体恢复本文本中机械繁转简遗留的两个「异体/漏转」用字。

1. `夠` → `够`
   `够` 的繁体写法本作 `彀`/`搆`，简体规范字是 `够`。库内 167 处作 `够`，
   另有 10 处残留繁体异体 `夠`（「够不上」「能够到」等），逐条属误留。

2. `彼後` → `彼后`、`以後` → `以后`
   全库 `後` 已转成 `后` 共 469 处（以及 `彼后` 443 处），仅这两处漏转；
   其中 `彼後` 属经卷缩写（同「约参/约叁」同一类问题）。

这些都是「一简对多繁」范围内、经人工逐条核对确认的残留：`够`、`后`
在库里已是绝对多数用法，替换不改变任何经意。

用法：
    python tools/fix_t2s_residue.py            # 只检查并打印将改动的片段
    python tools/fix_t2s_residue.py --write    # 实际写回 resource/zh_rcv.db
"""
from __future__ import annotations

import argparse
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DB_PATH = ROOT / "resource" / "zh_rcv.db"

# (表, 文本列, 旧字串, 新字串, 说明)
RULES = (
    ("footnote", "note", "夠", "够", "够：繁体异体 夠 应为规范简体 够"),
    ("footnote", "note", "彼後", "彼后", "彼后：经卷缩写漏转"),
    ("footnote", "note", "以後", "以后", "以后：常用词漏转"),
    ("footnote_link", "text", "夠", "够", "够：繁体异体 夠 应为规范简体 够"),
    ("footnote_link", "text", "彼後", "彼后", "彼后：经卷缩写漏转"),
    ("footnote_link", "text", "以後", "以后", "以后：常用词漏转"),
)


def contextual(old: str, new: str, text: str, width: int = 7) -> str:
    i = text.find(old)
    while i >= 0:
        yield (
            f"…{text[max(0, i - width):i]}【{old}→{new}】"
            f"{text[i + len(old):i + len(old) + width]}…"
        )
        i = text.find(old, i + len(old))


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--write", action="store_true", help="写回数据库")
    ap.add_argument("--db", default=str(DB_PATH), help="目标数据库（默认 resource/zh_rcv.db）")
    args = ap.parse_args()

    path = Path(args.db)
    if not path.exists():
        print(f"数据库不存在：{path}")
        return 1
    db = sqlite3.connect(str(path))
    total = 0
    for table, column, old, new, desc in RULES:
        rows = list(db.execute(f"SELECT _id, {column} FROM {table} WHERE {column} LIKE ?", (f"%{old}%",)))
        if not rows:
            continue
        print(f"[{desc}] {table}.{column}: {len(rows)} 行")
        changed = 0
        for row_id, text in rows:
            fixed = text.replace(old, new)
            changed += text.count(old)
            for ctx in contextual(old, new, text):
                print(f"   #{row_id} {ctx}")
            if args.write:
                db.execute(f"UPDATE {table} SET {column} = ? WHERE _id = ?", (fixed, row_id))
        print(f"   → 替换 {changed} 处")
        total += changed
    if total == 0:
        print("未发现需要修复的残留用字。")
        db.close()
        return 0
    if not args.write:
        db.close()
        print(f"\n共 {total} 处待修复（dry-run，未写库）：{path}")
        return 0

    db.commit()
    before = db.execute("PRAGMA integrity_check").fetchone()[0]
    print(f"integrity_check: {before}")
    db.close()
    print(f"\n已修复 {total} 处：{path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
