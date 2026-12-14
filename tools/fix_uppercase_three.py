#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""修复 resource/zh_rcv.db 中「三」的大写被误转为「参」的问题。

背景
────
恢复本繁体库（zh_hant_rcv.db）的纲目一级序号使用财务大写数字：

    壹 貳 參 肆 伍 陸 柒 捌 玖 拾 拾壹 拾貳 拾參 拾肆

对应的简体正字是：

    壹 贰 叁 肆 伍 陆 柒 捌 玖 拾 拾壹 拾贰 拾叁 拾肆

但 zh_rcv.db 是用「參→参」这种无上下文替换从繁体转来的，于是把序号
「參」也转换成了「参」（参 = 参与/参加，不是数字），并连带把约翰三书的
缩写「約參」转成了「约参」。本脚本把简体库中真正作数字/书卷缩写使用的
「参」改回「叁」。

范围（只改这四处上下文，正文里的「参孙」「参与」「参透」「参…」对照
标记一律不动）：

1. book_name.acronym_name ＝ 约参        → 约叁        （约翰三书缩写）
2. bead.bead / footnote.note 里的 约参  → 约叁        （串珠、注解引经）
3. footnote_link.text 里的 约参        → 约叁        （与注解正文保持一致；
   等长替换，start/end 偏移不变）
4. outline.level = 1 的纲目一级序号     → 参　→ 叁　；拾参　→ 拾叁　
   （含「（参　…续」形式的接续条）

用法::

    python tools/fix_uppercase_three.py            # 只报告，不改库
    python tools/fix_uppercase_three.py --apply    # 实际写入
"""
from __future__ import annotations

import argparse
import re
import sqlite3
import sys
from pathlib import Path

DB = Path(__file__).resolve().parent.parent / "resource" / "zh_rcv.db"

# 一级序号前缀：（参　/ 参　/ 拾参　/ 拾叁　（已修则跳过）
_OUTLINE_NUM = re.compile(r"^(（?)(拾?)(参)(\u3000)")


def _replace_abbr(conn: sqlite3.Connection, apply: bool) -> int:
    n = conn.execute(
        "SELECT COUNT(*) FROM book_name WHERE acronym_name = '约参'"
    ).fetchone()[0]
    if apply and n:
        conn.execute(
            "UPDATE book_name SET acronym_name = '约叁' WHERE acronym_name = '约参'"
        )
    return n


def _replace_in_column(
    conn: sqlite3.Connection, table: str, column: str, apply: bool
) -> int:
    rows = conn.execute(
        f'SELECT rowid, "{column}" FROM "{table}" WHERE "{column}" LIKE \'%约参%\''
    ).fetchall()
    if apply:
        for rid, val in rows:
            conn.execute(
                f'UPDATE "{table}" SET "{column}" = ? WHERE rowid = ?',
                (str(val).replace("约参", "约叁"), rid),
            )
    return len(rows)


def _replace_outline(conn: sqlite3.Connection, apply: bool) -> int:
    rows = conn.execute(
        "SELECT rowid, outline FROM outline WHERE level = 1"
        " AND (outline LIKE '参　%' OR outline LIKE '（参　%'"
        "      OR outline LIKE '拾参　%' OR outline LIKE '（拾参　%')"
    ).fetchall()
    if apply:
        for rid, val in rows:
            text = str(val)
            m = _OUTLINE_NUM.match(text)
            if not m:
                continue
            head, ten, _can, space = m.groups()
            # 「拾参　」→「拾叁　」；「参　」→「叁　」；保留「（」前缀
            fixed = f"{head}{ten}叁{space}{text[m.end():]}"
            conn.execute(
                "UPDATE outline SET outline = ? WHERE rowid = ?",
                (fixed, rid),
            )
    return len(rows)


def main() -> int:
    ap = argparse.ArgumentParser(description="修复简体恢复本「参」/「叁」误转")
    ap.add_argument("--apply", action="store_true", help="实际写入（默认只报告）")
    ap.add_argument("--db", default=str(DB), help="目标数据库（默认 resource/zh_rcv.db）")
    args = ap.parse_args()

    path = Path(args.db)
    if not path.exists():
        print(f"数据库不存在：{path}")
        return 1

    conn = sqlite3.connect(str(path))
    try:
        tasks = [
            ("book_name.acronym_name（约参→约叁）", _replace_abbr(conn, args.apply)),
            ("bead.bead（约参→约叁）", _replace_in_column(conn, "bead", "bead", args.apply)),
            ("footnote.note（约参→约叁）", _replace_in_column(conn, "footnote", "note", args.apply)),
            ("footnote_link.text（约参→约叁）",
             _replace_in_column(conn, "footnote_link", "text", args.apply)),
            ("outline.level=1 序号（参→叁、拾参→拾叁）", _replace_outline(conn, args.apply)),
        ]
        total = 0
        for label, n in tasks:
            total += n
            print(f"  {'修改' if args.apply else '待修'} {n:>4} 处  {label}")
        if args.apply:
            conn.commit()
            print(f"已写入 {total} 处修改：{path}")
        else:
            print(f"共 {total} 处待修改（未写入；加 --apply 生效）")

        left = conn.execute(
            "SELECT (SELECT COUNT(*) FROM book_name WHERE acronym_name = '约参')"
            " + (SELECT COUNT(*) FROM bead WHERE bead LIKE '%约参%')"
            " + (SELECT COUNT(*) FROM footnote WHERE note LIKE '%约参%')"
            " + (SELECT COUNT(*) FROM footnote_link WHERE text LIKE '%约参%')"
            " + (SELECT COUNT(*) FROM outline WHERE level = 1"
            "    AND (outline LIKE '参　%' OR outline LIKE '（参　%'"
            "         OR outline LIKE '拾参　%' OR outline LIKE '（拾参　%'))"
        ).fetchone()[0]
        print(f"  残余待修：{left} 处")
        return 0 if left == 0 or not args.apply else 2
    finally:
        conn.close()


if __name__ == "__main__":
    sys.exit(main())
