#!/usr/bin/env python3
"""
从圣经数据库（SQLite）导出 JSON 数据，支持多语言版本：
- bible-text.json   经文（带 {注解序号} / [串珠字母] 标记，仅 CG）
- bible-notes.json  注解（仅 CG）
- bible-xrefs.json  串珠/交叉引用（仅 CG）
- bible-books.json  书卷名映射（简称和全名）
- bible/01.json ~ bible/66.json  按书卷分片（含经文+注解+串珠，仅 CG）
- bible/zh-rcv/{NN}.json   恢复本版本分片
- bible/zh-cuv/{NN}.json   和合本版本分片
- bible/en-darby/{NN}.json  Darby 版本分片
- bible/en-kjv/{NN}.json    KJV 版本分片
- bible/en-rcv/{NN}.json   英文恢复本版本分片
- bible/ko-rcv/{NN}.json   韩文恢复本版本分片
- bible/zh-hant-rcv/{NN}.json  繁体恢复本版本分片
- bible/zh-hant-cuv/{NN}.json  繁体和合本版本分片
- bible-versions.json       版本元数据
- reading-plans.json        读经计划整合
- bible-topics.json         书卷主题（仅 CG）
- bible-intro.json          书卷简介（仅 CG）
- bible-outlines.json       书卷大纲（仅 CG）

用法：
    python export_bible_sql_json.py
    python export_bible_sql_json.py --sqlite-db path/to/zh_rcv.db --out-dir output/data
"""

from __future__ import annotations

import argparse
import bisect
import json
import os
import re
import sqlite3
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Tuple


HERE = Path(__file__).resolve().parent
DEFAULT_SQLITE_DB = HERE / "resource" / "zh_rcv.db"
DEFAULT_OUT_DIR = HERE / "output" / "data"
RESOURCE_DIR = HERE / "resource"
I18N_JSON_PATH = HERE / "src" / "static" / "data" / "book-names-i18n.json"

BIBLE_VERSIONS = [
    {"db": "zh_rcv.db", "table": "content", "lang": "zh-rcv", "label": "恢复本(简)",
     "has_notes": True, "has_xrefs": True,
     "col_map": {"book": "book_index", "chap": "chapter", "sec": "section", "text": "content"}},
    {"db": "zh_cuv.db", "table": "wlunv", "lang": "zh-cuv", "label": "和合本(简)",
     "has_notes": False, "has_xrefs": False,
     "col_map": {"book": "engs", "chap": "chap", "sec": "sec", "text": "txt"}},
    {"db": "en_darby.db", "table": "darby", "lang": "en-darby", "label": "英文达秘译本",
     "has_notes": False, "has_xrefs": False,
     "col_map": {"book": "engs", "chap": "chap", "sec": "sec", "text": "txt"}},
    {"db": "en_kjv.db", "table": "nstrkjv", "lang": "en-kjv", "label": "钦定英文译本",
     "has_notes": False, "has_xrefs": False,
     "col_map": {"book": "engs", "chap": "chap", "sec": "sec", "text": "txt"}},
    {"db": "en_rcv.db", "table": "rcv_verse_eng", "lang": "en-rcv", "label": "恢复本(英)",
     "has_notes": False, "has_xrefs": False,
     "col_map": {"book": "engs", "chap": "chap", "sec": "sec", "text": "txt"}},
    {"db": "ko_rcv.db", "table": "korean_rcv", "lang": "ko-rcv", "label": "恢复本(韩)",
     "has_notes": False, "has_xrefs": False,
     "col_map": {"book": "engs", "chap": "chap", "sec": "sec", "text": "txt"}},
    {"db": "zh_hant_rcv.db", "table": "rcv_verse_big5", "lang": "zh-hant-rcv", "label": "恢复本(繁)",
     "has_notes": True, "has_xrefs": True,
     "col_map": {"book": "engs", "chap": "chap", "sec": "sec", "text": "txt"}},
    {"db": "zh_hant_cuv.db", "table": "cuv_big5", "lang": "zh-hant-cuv", "label": "和合本(繁)",
     "has_notes": False, "has_xrefs": False,
     "col_map": {"book": "engs", "chap": "chap", "sec": "sec", "text": "txt"}},
    {"db": "strongs.db", "table": "unv", "lang": "he-el", "label": "词典",
     "has_notes": False, "has_xrefs": False,
     "col_map": {"book": "engs", "chap": "chap", "sec": "sec", "text": "txt"},
     "source": "parsing", "style": "sn_orig", "keep_chinese": True},
    {"db": "strongs.db", "table": "unv", "lang": "he-orig", "label": "原文",
     "has_notes": False, "has_xrefs": False,
     "col_map": {"book": "engs", "chap": "chap", "sec": "sec", "text": "txt"},
     "source": "parsing", "style": "pure_orig"},
]

READING_PLAN_FILES = [
    # 四档周期计划，与正版 APK 的 Plan0920.sqlite 一致
    # （由 import_plan0920.py 生成；每档每天两条：旧约 + 新约）
    ("one", "一年一次", "plan-one.json", "zh-CN"),
    ("two", "两年一次", "plan-two.json", "zh-CN"),
    ("four", "四个月一次", "plan-four.json", "zh-CN"),
    ("six", "半年一次", "plan-six.json", "zh-CN"),
]


# ──────────────────────────── engs → book_index 映射 ────────────────

def build_engs_to_index(resource_dir: Path) -> Dict[str, int]:
    """从任意非主库版本 DB 的 main 表构建 engs -> book_index (1-66) 映射。
    所有版本 DB 的 main 表结构相同，engs 值一致。"""
    for ver in BIBLE_VERSIONS:
        if ver["lang"] == "zh-rcv":
            continue  # zh_rcv.db 没有 main 表
        db_path = resource_dir / ver["db"]
        if not db_path.exists():
            continue
        conn = sqlite3.connect(str(db_path))
        try:
            rows = conn.execute("SELECT id, engs FROM main ORDER BY id").fetchall()
            if rows:
                return {str(engs): int(idx) for idx, engs in rows}
        finally:
            conn.close()
    return {}


def build_index_to_engs(resource_dir: Path) -> Dict[int, str]:
    """反向映射：book_index (1-66) -> engs。"""
    m = build_engs_to_index(resource_dir)
    return {v: k for k, v in m.items()}


# ──────────────────────────── 数据结构 ────────────────────────────

@dataclass(frozen=True)
class VerseKey:
    book_index: int
    chapter: int
    section: int


# ──────────────────────────── 工具函数 ────────────────────────────

def cn_num_to_int(s: str) -> Optional[int]:
    """将中文数字或阿拉伯数字字符串转为整数。"""
    if s is None:
        return None
    s = s.strip()
    if not s:
        return None
    if s.isdigit():
        return int(s)

    cn = {
        "零": 0, "〇": 0, "○": 0,
        "一": 1, "二": 2, "三": 3, "四": 4, "五": 5,
        "六": 6, "七": 7, "八": 8, "九": 9,
    }

    if "百" in s or "十" in s:
        val = 0
        if "百" in s:
            i = s.index("百")
            h = s[:i]
            val += (cn.get(h, 1) if h else 1) * 100
            s = s[i + 1:]
        if "十" in s:
            i = s.index("十")
            t = s[:i]
            val += (cn.get(t, 0) if t else 1) * 10
            s = s[i + 1:]
        for ch in s:
            val += cn.get(ch, 0)
        return val

    digits: List[int] = []
    for ch in s:
        d = cn.get(ch)
        if d is None:
            return None
        digits.append(d)
    if len(digits) == 1:
        return digits[0]
    if len(digits) == 2:
        return digits[0] * 10 + digits[1]
    if len(digits) == 3:
        return digits[0] * 100 + digits[1] * 10 + digits[2]
    return None


def load_book_acronym_map(conn: sqlite3.Connection) -> Dict[int, str]:
    """取 1..66 书卷简称，优先中文简称。"""
    rows = conn.execute(
        """
        SELECT book_index, acronym_name, name, _id
        FROM book_name
        WHERE book_index BETWEEN 1 AND 66
        ORDER BY book_index, _id
        """
    ).fetchall()

    grouped: Dict[int, List[Tuple[str, str]]] = defaultdict(list)
    for book_index, acronym_name, name, _id in rows:
        grouped[int(book_index)].append((str(acronym_name or ""), str(name or "")))

    result: Dict[int, str] = {}
    han_re = re.compile(r"[\u4e00-\u9fff]")

    for book_index in range(1, 67):
        candidates = grouped.get(book_index, [])
        if not candidates:
            result[book_index] = str(book_index)
            continue

        chosen = None
        for acro, _name in candidates:
            if han_re.search(acro):
                chosen = acro
                break
        if not chosen:
            chosen = candidates[0][0]
        result[book_index] = chosen

    return result


def load_book_full_name_map(conn: sqlite3.Connection) -> Dict[int, str]:
    """取 1..66 书卷全名，优先中文全名。"""
    rows = conn.execute(
        """
        SELECT book_index, name, _id
        FROM book_name
        WHERE book_index BETWEEN 1 AND 66
        ORDER BY book_index, _id
        """
    ).fetchall()

    grouped: Dict[int, List[str]] = defaultdict(list)
    for book_index, name, _id in rows:
        grouped[int(book_index)].append(str(name or ""))

    result: Dict[int, str] = {}
    han_re = re.compile(r"[\u4e00-\u9fff]")

    for book_index in range(1, 67):
        candidates = grouped.get(book_index, [])
        if not candidates:
            result[book_index] = str(book_index)
            continue
        chosen = None
        for name in candidates:
            if han_re.search(name):
                chosen = name
                break
        if not chosen:
            chosen = candidates[0]
        result[book_index] = chosen

    return result


def build_book_token_map(book_map: Dict[int, str]) -> Dict[str, str]:
    """构造串珠文本里的书卷识别映射。"""
    token_map: Dict[str, str] = {}
    for _idx, abbr in book_map.items():
        token_map[abbr] = abbr

    aliases = {
        # 注意：不添加 "约一"→"约壹"、"约二"→"约贰"、"约三"→"约叁" 的别名
        # 因为串珠原文中 "约一3" 表示 约翰福音(约) 第一章(一) 第3节，
        # 而非 约翰一书(约壹)；DB原文中 1/2/3 John 始终用 约壹/约贰/约叁
        "约壹": "约壹",
        "约贰": "约贰",
        "约叁": "约叁",
        "王上": "王上", "王下": "王下",
        "撒上": "撒上", "撒下": "撒下",
        "代上": "代上", "代下": "代下",
        "林前": "林前", "林后": "林后",
        "帖前": "帖前", "帖后": "帖后",
        "提前": "提前", "提后": "提后",
        "彼前": "彼前", "彼后": "彼后",
    }
    token_map.update(aliases)
    return token_map


def normalize_xrefs(raw: str, token_map: Dict[str, str]) -> str:
    """将串珠原文尽量归一为 '书1:1,书1:2' 形式。"""
    if not raw:
        return ""

    text = raw.strip()
    text = re.sub(r"^[参见參見]\s*", "", text)
    text = (
        text.replace("，", ",")
        .replace("；", ",")
        .replace("、", ",")
        .replace("。", "")
        .replace("：", ":")
        .replace("～", "-")
    )

    parts = [p.strip() for p in text.split(",") if p.strip()]
    out: List[str] = []
    cur_book: Optional[str] = None
    cur_chapter: Optional[int] = None

    tokens = sorted(token_map.keys(), key=len, reverse=True)

    for part in parts:
        p = re.sub(r"^[参见參見]\s*", "", part)
        if not p:
            continue

        book = None
        for tk in tokens:
            if p.startswith(tk):
                book = token_map[tk]
                p = p[len(tk):]
                break

        if book:
            cur_book = book

        m = re.match(
            r"^([一二三四五六七八九十百零〇○\d]+):"
            r"([一二三四五六七八九十百零〇○\d]+"
            r"(?:-[一二三四五六七八九十百零〇○\d]+)?)$",
            p,
        )
        if m:
            ch = cn_num_to_int(m.group(1))
            if ch is None:
                out.append(part)
                continue
            cur_chapter = ch
            vr = m.group(2)
            if "-" in vr:
                a, b = vr.split("-", 1)
                va = cn_num_to_int(a)
                vb = cn_num_to_int(b)
                if va is None or vb is None or not cur_book:
                    out.append(part)
                else:
                    out.append(f"{cur_book}{ch}:{va}-{vb}")
            else:
                vv = cn_num_to_int(vr)
                if vv is None or not cur_book:
                    out.append(part)
                else:
                    out.append(f"{cur_book}{ch}:{vv}")
            continue

        m = re.match(
            r"^([一二三四五六七八九十百零〇○]+)"
            r"(\d+(?:-\d+)?[上中下]?)$",
            p,
        )
        if m and cur_book:
            ch = cn_num_to_int(m.group(1))
            if ch is not None:
                cur_chapter = ch
                vr = m.group(2)
                mod = ""
                if vr and vr[-1] in "上中下":
                    mod = vr[-1]
                    vr = vr[:-1]
                if "-" in vr:
                    a, b = vr.split("-", 1)
                    va = cn_num_to_int(a)
                    vb = cn_num_to_int(b)
                    if va is not None and vb is not None:
                        out.append(f"{cur_book}{ch}:{va}-{vb}")
                        continue
                else:
                    vv = cn_num_to_int(vr)
                    if vv is not None:
                        out.append(f"{cur_book}{ch}:{vv}{mod}")
                        continue

        m = re.match(
            r"^(\d+)"
            r"([一二三四五六七八九十百零〇○]+"
            r"(?:-[一二三四五六七八九十百零〇○]+)?)$",
            p,
        )
        if m and cur_book:
            ch = cn_num_to_int(m.group(1))
            if ch is not None:
                cur_chapter = ch
                vr = m.group(2)
                if "-" in vr:
                    a, b = vr.split("-", 1)
                    va = cn_num_to_int(a)
                    vb = cn_num_to_int(b)
                    if va is not None and vb is not None:
                        out.append(f"{cur_book}{ch}:{va}-{vb}")
                        continue
                else:
                    vv = cn_num_to_int(vr)
                    if vv is not None:
                        out.append(f"{cur_book}{ch}:{vv}")
                        continue

        m = re.match(
            r"^([一二三四五六七八九十百零〇○\d]+"
            r"(?:-[一二三四五六七八九十百零〇○\d]+)?)$",
            p,
        )
        if m and cur_book and cur_chapter is not None:
            vr = m.group(1)
            if "-" in vr:
                a, b = vr.split("-", 1)
                va = cn_num_to_int(a)
                vb = cn_num_to_int(b)
                if va is not None and vb is not None:
                    out.append(f"{cur_book}{cur_chapter}:{va}-{vb}")
                    continue
            else:
                vv = cn_num_to_int(vr)
                if vv is not None:
                    out.append(f"{cur_book}{cur_chapter}:{vv}")
                    continue

        out.append(part)

    return ",".join(out)


def apply_markers(
    verse_text: str,
    note_rows: Iterable[Tuple[int, int]],
    bead_rows: Iterable[Tuple[int, str]],
) -> str:
    """将 {seq} / [letter] 按 location 插入经文中。"""
    if not verse_text:
        return verse_text

    events: Dict[int, List[Tuple[int, str]]] = defaultdict(list)

    for location, seq in note_rows:
        if location is None or seq is None:
            continue
        events[int(location)].append((0, "{" + str(seq) + "}"))

    for location, letter in bead_rows:
        if location is None or letter is None:
            continue
        events[int(location)].append((1, "[" + str(letter) + "]"))

    chars = list(verse_text)
    out: List[str] = []

    for i, ch in enumerate(chars, start=1):
        if i in events:
            for _prio, token in sorted(events[i], key=lambda x: x[0]):
                out.append(token)
        out.append(ch)

    tail_positions = [p for p in events.keys() if p > len(chars)]
    for p in sorted(tail_positions):
        for _prio, token in sorted(events[p], key=lambda x: x[0]):
            out.append(token)

    return "".join(out)


# ──────────────────────── 数据预加载 ─────────────────────────

# 正版 QuoteFragment.setListView() 的硬编码：约壹一6 注5「…三4（二次）、7、8、9、10、22」
# 被括注拆成两个可点区间，后一区间的裸节号属于第三章。
_REGION_CHAPTER_OVERRIDES = {(62, 1, 6, "7、8、9、10、22"): 3}

# 串珠互指：「见6a」= 本章第 6 节的串珠 a（正版 Quote.start() 查出后递归解析）
_BEAD_POINTER_RE = re.compile(r"^[参见參見]\s*(\d{1,3})([a-z])$")


def build_region_context(conn: sqlite3.Connection) -> dict:
    """区间解析要用的两张索引：各节注号表（「X与注」取全部注解）、串珠原文（「见6a」）。"""
    note_nums: Dict[Tuple[int, int, int], List[int]] = defaultdict(list)
    for b, ch, sec, seq in conn.execute(
        "SELECT book_index, chapter, section, seq FROM footnote "
        "WHERE note IS NOT NULL AND TRIM(note) != '' "
        "ORDER BY book_index, chapter, section, seq"
    ):
        key = (int(b), int(ch), int(sec))
        if int(seq) not in note_nums[key]:
            note_nums[key].append(int(seq))
    beads: Dict[Tuple[int, int, int, str], str] = {}
    for b, ch, sec, seq, bead in conn.execute(
        "SELECT book_index, chapter, section, seq, bead FROM bead ORDER BY _id"
    ):
        beads.setdefault((int(b), int(ch), int(sec), str(seq)), str(bead or ""))
    return {"note_nums": note_nums, "note_keys": sorted(note_nums), "beads": beads}


def _note_targets(parser, n, ctx: Optional[dict]) -> List[List[int]]:
    """注解指针 → [[书, 章, 节, 注号, 段号], ...]。

    不带注号的「X注 / X与注」展开为 X 范围内的全部注解（正版 searchRangeFootnote）。
    """
    if n.num and not n.to:
        return [[n.book, n.chapter, n.verse, n.num, n.para or 0]]
    if not ctx:
        return [[n.book, n.chapter, n.verse, n.num, n.para or 0]] if n.num else []
    if n.num:                              # 「26注1至28注1」：两端之间的全部注解
        lo, hi = (n.book, n.chapter, n.verse), (n.book, n.chapter, n.to[0])
        keys = ctx["note_keys"]
        out = []
        for i in range(bisect.bisect_left(keys, lo), bisect.bisect_right(keys, hi)):
            for num in ctx["note_nums"][keys[i]]:
                if (keys[i] == lo and num < n.num) or (keys[i] == hi and num > n.to[1]):
                    continue
                out.append([keys[i][0], keys[i][1], keys[i][2], num, 0])
        return out
    if n.scope is None:
        return []
    rng = _range_of(parser, n.scope)
    if len(rng) == 2:                      # 篇题
        lo = hi = (rng[0], rng[1], 0)
    elif len(rng) in (3, 4):               # 单节 / 整章
        lo, hi = (rng[0], rng[1], rng[2] or 1), (rng[0], rng[1], rng[2] or 999)
    elif len(rng) == 6:
        lo, hi = (rng[0], rng[1], rng[2] or 1), (rng[3], rng[4], rng[5] or 999)
    elif len(rng) == 8:
        lo, hi = (rng[0], rng[1], rng[2]), (rng[4], rng[5], rng[6] or 999)
    else:
        return []
    keys = ctx["note_keys"]
    out: List[List[int]] = []
    for i in range(bisect.bisect_left(keys, lo), bisect.bisect_right(keys, hi)):
        b, ch, sec = keys[i]
        out.extend([b, ch, sec, num, 0] for num in ctx["note_nums"][keys[i]])
    return out


def resolve_region(parser, book: int, chapter: int, verse: int, text: str,
                   ctx: Optional[dict] = None, _depth: int = 0) -> List[dict]:
    """解析正版的一个可点区间（或一条串珠原文）。

    与正版一致：区间文本整体是引用串，以该注解/串珠所属的 (书, 章, 节) 为上下文
    独立解析，区间之间互不继承。返回按位置排序、互不重叠的
    [{s, e, r?, x?, n?}]（s/e 为 text 内坐标）。
    """
    if parser is None or not text:
        return []
    bare = text.strip().strip('"').strip()
    m = _BEAD_POINTER_RE.match(bare)
    if m:
        target = (ctx or {}).get("beads", {}).get((book, chapter, int(m.group(1)), m.group(2)))
        if not target or _depth >= 3:
            return []
        sub = resolve_region(parser, book, chapter, verse, target, ctx, _depth + 1)
        merged = _join_items(sub)
        if merged:
            merged.update(s=0, e=len(text))
        return [merged] if merged else []

    ctx_chapter = chapter
    for (ob, oc, ov, prefix), och in _REGION_CHAPTER_OVERRIDES.items():
        if (ob, oc, ov) == (book, chapter, verse) and bare.startswith(prefix):
            ctx_chapter = och
    try:
        result = parser.parse(text, book, ctx_chapter, region=True, ctx_verse=verse)
    except Exception:
        return []
    off = getattr(result, "offset", 0) or 0
    items: List[dict] = []
    for r in result.refs:
        item = {"s": r.lo + off, "e": r.hi + off, "r": _ref_token(parser, r)}
        rng = _range_of(parser, r)
        if rng:
            item["x"] = _encode_ranges([rng])
        items.append(item)
    for n in result.notes:
        targets = _note_targets(parser, n, ctx)
        if targets:
            items.append({"s": n.lo + off, "e": n.hi + off, "n": _encode_ranges(targets)})
    items = [it for it in items if 0 <= it["s"] < it["e"] <= len(text)]
    items.sort(key=lambda it: (it["s"], it["e"]))
    out: List[dict] = []
    for it in items:                       # 前端不渲染重叠区间：重叠的并成一个
        if out and it["s"] < out[-1]["e"]:
            merged = _join_items([out[-1], it])
            merged.update(s=out[-1]["s"], e=max(out[-1]["e"], it["e"]))
            out[-1] = merged
        else:
            out.append(it)
    return out


def _join_items(items: List[dict]) -> dict:
    """把若干区间项的目标合成一项（去重、保持顺序）。"""
    merged: dict = {}
    for key, sep in (("r", ","), ("x", ";"), ("n", ";")):
        parts: List[str] = []
        for it in items:
            for p in str(it.get(key) or "").split(sep):
                if p and p not in parts:
                    parts.append(p)
        if parts:
            merged[key] = sep.join(parts)
    return merged


# ── 正版漏识别引用的补充 ─────────────────────────────────────────────
# 正版 footnote_link 只标出一部分括号引用：「（王下二四～二五；）」
# 「（四四；）」「（四五～四六。）」「（亚十二～十四，罗九27～29。）」这些在正版里
# 都不可点。这里在正版区间之外，对括号组按「整段都是引用串」的同一语法
# （region=True）再解析一遍，只补「书卷缩写开头」或「纯章号」的引用——
# 散文里的数字（「三这数字」「一倍（十二、）二倍（二十四、）」）不算引经。
# 另外，散文里不带括号的整章引用（「乃是六～十一章神…」「十七章的巴比伦」
# 「十七、十八章」）正版区间表也漏标，按当前书卷上下文补成整章引用；数量/指代
# 说法（「头二章」「末后十四章」「后十二章」「短短三章」「这一章」）不是引经，
# 按前导词排除。
_SUPP_MAX_NOTE_TARGETS = 60          # 注指针目标过多时只保留引经、不挂「注」
_CN_NUMERALS = "〇○零一二三四五六七八九十百"
_SUPP_PAREN_RE = re.compile(r"[（(]([^（()）]{1,80})[）)]")
_SUPP_BARE_CHAPTER_RE = re.compile(
    rf"^[{_CN_NUMERALS}]+(?:[～~\-—][{_CN_NUMERALS}]+)?(?:章)?[上下]?$"
)
# 散文里不带括号的整章提及（「乃是六～十一章」「十七章的巴比伦」「十七、十八章」）：
# 只认带「章」后缀、解析结果是整章/整章范围/顿号章列表的写法。
_SUPP_PROSE_CHAPTER_RE = re.compile(
    rf"第?[{_CN_NUMERALS}]+(?:[、和与及～~\-—－至到][{_CN_NUMERALS}]+)*章"
)
# 章号前的数量/指代词：「头二章」「末后十四章」「后十二章」「短短三章」「这一章」
# 「末了的二十七章」「全书全部六章」「本书用了十章」
_SUPP_PROSE_CHAPTER_QUANTITY = (
    "头", "頭", "末", "后", "後", "前", "共", "短", "整", "余", "餘", "剩", "这", "這",
    "那", "每", "哪", "某", "同", "全", "约", "約", "近", "几", "幾", "数", "數",
    "总", "總", "上", "下", "只", "有", "达", "達",
    "末了", "末后", "末後", "末後的", "末了的", "最后", "最後", "全部", "全书",
    "全書", "总共", "總共", "短短", "整整", "用了", "其余", "其餘", "剩下", "剩余",
    "剩餘", "前后", "前後", "上下", "头一", "頭一",
)
# 「参十八。」「见十六，」（繁体为「參/見」）：参/见 + 裸章号（可带章范围）
_SUPP_SEE_CHAPTER_RE = re.compile(
    rf"^(?:参|參|见|見)\s*(?:[0-9０-９]+|[{_CN_NUMERALS}]+)"
    rf"(?:\s*[～~\-—－]\s*(?:[0-9０-９]+|[{_CN_NUMERALS}]+))?\s*[。，、；：]?$"
)
_SUPP_REF_GAP_RE = re.compile(r"^[，、；;：:\s　]*$")
_SUPP_LEAD_WORDS = ("见", "参", "比较", "对照", "并", "或", "及", "和", "与", "另见")
_SUPP_RATIO_CHARS = ("倍", "乘")     # 「十二乘一倍（十二、）二倍（二十四、）或五倍（六十，）」


def _supplement_book_acronyms(parser) -> List[str]:
    """所有书卷缩写，长的在前（避免「撒下」被「撒」抢先匹配）。"""
    return sorted(
        {str(b[1]) for b in parser.books.values() if b and b[1]},
        key=len, reverse=True,
    )


def _supplement_book_led(text: str, idx: int, acronyms: List[str]) -> bool:
    """idx 起的引用是否以书卷缩写开头（允许「见 / 参 / 比较」等前导词）。"""
    seg = text[idx:]
    for word in _SUPP_LEAD_WORDS:
        if seg.startswith(word):
            seg = seg[len(word):].lstrip("　 ，、")
            break
    return any(seg.startswith(acr) for acr in acronyms)


def _supplement_chapter_only(items: List[dict]) -> bool:
    """裸章号括号组只接受整章 / 章范围，避免把散文里的节号当章号。"""
    for it in items:
        token = str(it.get("r") or "")
        if not token:
            return False
        if not (token.endswith(":0") or "-" in token):
            return False
    return True


def _supplement_group_items(parser, book: int, chapter: int, verse: int,
                            inner: str, text: str, start: int,
                            acronyms: List[str], ctx) -> List[dict]:
    """解析一个括号组 → 候选区间（已排除散文数字等误识别），坐标平移到整条注文。"""
    bare = inner.strip()
    # 「（3；）」这类「数字+标点」的括号组是本节上下文里的节号引用（如赛42:4 的「（3；）」）
    if re.fullmatch(r"[0-9０-９]+\s*[。，、；：]", bare):
        items = resolve_region(parser, book, chapter, verse, inner, ctx)
        if len(items) == 1 and ":" in str(items[0].get("r") or "") \
                and not str(items[0].get("r") or "").endswith(":0"):
            item = dict(items[0])
            item["s"] = item["s"] + start
            item["e"] = item["e"] + start
            return [item]
        return []
    core = bare.rstrip("；;。，,、：:")
    if not any("\u4e00" <= c <= "\u9fff" for c in core):
        return []
    # 单字章号（「（一；）」「（三。）」「（五；）」）只在括号内带句读标点时才是引用；
    # 「(一)」「(二)」「(三)」这类无标点的列表序号不做补充，避免整篇注文满屏假链接
    if len(core) < 2 and (bare == core or not _SUPP_BARE_CHAPTER_RE.match(core)):
        return []
    gap_end = start + len(inner) + 1          # 括号内文字之后的「）」
    before = text[start - 2:start - 1] if start >= 2 else ""   # 括号前的字（start-1 是「（」）
    after = text[gap_end:gap_end + 1]
    # 单字章号还要求左括号前是句读标点（或行首/分段符）：正文夹在词句中的
    # 「见证（二，）」「承担责任（五，）」「成了人（六，）」是数字象征
    # （二这数字表征见证），不是第二章/第五章/第六章
    if len(core) == 1 and before and before not in "。，、；：！？ˍ \t\n　":
        return []
    if core[-1] in _SUPP_RATIO_CHARS or before in _SUPP_RATIO_CHARS \
            or after in _SUPP_RATIO_CHARS:
        return []
    # 「（参十八。）」「（见十六，）」：参/见 + 裸章号（可带范围）是明确的同卷互引，
    # 不带书卷缩写，只有「参/见」前缀，不能用书卷缩写规则判断。
    if _SUPP_SEE_CHAPTER_RE.match(bare):
        items = resolve_region(parser, book, chapter, verse, inner, ctx)
        if len(items) == 1:
            item = dict(items[0])
            item["s"] += start
            item["e"] += start
            return [item]
        return []
    items = resolve_region(parser, book, chapter, verse, inner, ctx)
    if not items:
        return []
    kept: List[dict] = []
    if _SUPP_BARE_CHAPTER_RE.match(core):
        if not _supplement_chapter_only(items):
            return []
        kept = list(items)
        # 章号后的上/下修饰（「（二下；）」「（十九上；）」）：解析器只把章号本身
        # 记为引用，与正版「六上」的区间一致，把修饰字一并纳入可点区间
        if core[-1] in "上下" and len(kept) == 1 \
                and re.fullmatch(rf"[{_CN_NUMERALS}]+[上下]", core):
            if kept[0]["s"] == 0 and kept[0]["e"] == len(core) - 1:
                kept[0] = dict(kept[0])
                kept[0]["e"] = len(core)
    else:
        # 组内引用必须是同一串引用（间隔只有标点），否则「（就如诗三九5的“一生”）」
        # 里的「一」也会被当成章号。组首允许省略书卷的续引（如「15～16，见太二四31」）。
        prev_hi = None
        for it in items:
            ref = str(it.get("r") or "")
            ok = _supplement_book_led(inner, it["s"], acronyms)
            if not ok and prev_hi is not None:
                ok = bool(_SUPP_REF_GAP_RE.match(inner[prev_hi:it["s"]]))
            if not ok and prev_hi is None and it["s"] == 0 \
                    and ("-" in ref or (":" in ref and not ref.endswith(":0"))):
                ok = True
            if not ok:
                if prev_hi is None:
                    return []
                continue          # 组内后续散文数字（如「见创世记生命读经第二篇」）：丢弃该条
            kept.append(it)
            prev_hi = it["e"]
    out: List[dict] = []
    for it in kept:
        item = dict(it)
        item["s"] = it["s"] + start
        item["e"] = it["e"] + start
        out.append(item)
    return out


def _supplement_overflow_as_verse_ref(parser, b: int, ch: int, sec: int,
                                      text: str, item: dict, ctx) -> Optional[dict]:
    """注指针目标过多（如「见利一～七注」139 条）时退化为纯引经区间。

    去掉尾部「注」后按同一文法解析出整章范围，区间仍覆盖原文字（含「注」），
    点击只列经文，不再挂出上百条注解。
    """
    frag = text[int(item["s"]):int(item["e"])]
    core = re.sub(r"[注註]\s*[。，、；：]?$", "", frag).rstrip("。，、；：")
    if not core:
        return None
    items = resolve_region(parser, b, ch, sec, core, ctx)
    if len(items) != 1:
        return None
    it = items[0]
    if int(it["s"]) != 0 or int(it["e"]) != len(core):
        return None
    if not (it.get("r") or it.get("x")):
        return None
    out = dict(it)
    out.pop("n", None)
    out["s"] = int(item["s"])
    out["e"] = int(item["e"])
    return out


def _supplement_missing_refs(parser, notes: Dict[int, tuple],
                             spans_by_note: Dict[int, List[dict]],
                             ctx) -> tuple:
    """给正版漏识别的括号引用与散文整章提及补可点区间。返回 (补充区间数, 涉及的注数)。"""
    acronyms = _supplement_book_acronyms(parser)
    added_spans = 0
    added_notes = 0
    for note_id, (b, ch, sec, raw) in notes.items():
        text = raw.strip()
        if not text:
            continue
        existing = list(spans_by_note.get(note_id) or [])
        covered = [(int(it["s"]), int(it["e"])) for it in existing]
        candidates: List[dict] = []
        for m in _SUPP_PAREN_RE.finditer(text):
            for item in _supplement_group_items(
                parser, b, ch, sec, m.group(1), text, m.span(1)[0], acronyms, ctx
            ):
                targets = str(item.get("n") or "")
                if targets and targets.count(";") + 1 > _SUPP_MAX_NOTE_TARGETS:
                    item.pop("n", None)      # 目标过多时退化为纯引经
                    if not item.get("r") and not item.get("x"):
                        fb = _supplement_overflow_as_verse_ref(
                            parser, b, ch, sec, text, item, ctx)
                        if fb:
                            item = fb
                if not item.get("r") and not item.get("x") and not item.get("n"):
                    continue
                lo, hi = item["s"], item["e"]
                if any(lo < ce and cs < hi for cs, ce in covered):
                    continue                 # 正版区间优先，补的区间不与它重叠
                covered.append((lo, hi))
                candidates.append(item)
        # 非括号的整章提及。这类引用常出现在散文中（如「乃是六～十一章神
        # 对地所执行…」「十七章的巴比伦」「十七、十八章」），正版区间和括号组规则
        # 都覆盖不到。只接受解析结果为整章/整章范围/顿号章列表的写法，并要求匹配
        # 位置不被书卷名/缩写引导，避免把「马太五至七章」里的「五至七」按上下文
        # 当成另卷引用；「头二章」「末后十四章」「后十二章」「短短三章」「这一章」
        # 这类数量/指代说法不是引经，按前导词排除。
        for m in _SUPP_PROSE_CHAPTER_RE.finditer(text):
            lo, hi = m.span()
            if any(lo < ce and cs < hi for cs, ce in covered):
                continue
            before = text[max(0, lo - 12):lo]
            if any(before.endswith(acr) for acr in acronyms):
                continue
            if any(before.endswith(book[0]) for book in parser.books.values()
                   if book and book[0]):
                continue
            # 附近刚提到另一卷书（「约翰福音，特别在十四至十六章」）时，
            # 裸章指那卷书，不能按当前注的上下文书补链。
            near_before = text[max(0, lo - 25):lo]
            if any(idx != b and book and book[0] and book[0] in near_before
                   for idx, book in parser.books.items()):
                continue
            if before.endswith(_SUPP_PROSE_CHAPTER_QUANTITY):
                continue
            if (lo > 0 and text[lo - 1] in _SUPP_RATIO_CHARS) \
                    or (hi < len(text) and text[hi] in _SUPP_RATIO_CHARS):
                continue
            token = m.group(0).strip()
            core = token.rstrip("章").rstrip()
            if not core:
                continue
            items = resolve_region(parser, b, ch, sec, core, ctx)
            if not items or not _supplement_chapter_only(items):
                continue
            start_s = 1 if core.startswith("第") else 0
            if int(items[0]["s"]) != start_s or int(items[-1]["e"]) != len(core):
                continue
            if not all(it.get("r") or it.get("x") for it in items):
                continue
            item = _join_items(items)
            item["s"] = lo
            item["e"] = lo + len(token)      # 连同「章」一起可点
            covered.append((lo, lo + len(token)))
            candidates.append(item)
        if not candidates:
            continue
        merged = existing + candidates
        merged.sort(key=lambda it: (int(it["s"]), int(it["e"])))
        spans_by_note[note_id] = merged
        added_spans += len(candidates)
        added_notes += 1
    return added_spans, added_notes


def _preload_note_refs(
    conn: sqlite3.Connection,
    parser,
    region_ctx: Optional[dict] = None,
    supplement: bool = True,
) -> Dict[int, List[dict]]:
    """预解析注解内可点的引经区间。

    可点位置取自正版：footnote_link 表（由 import_apk_links.py 按正版
    FootNoteFragment 的坐标算法从 footnote_all_link_10 精确导入）。每个区间以
    注解所属的 (书, 章, 节) 为上下文独立解析，一个区间只生成一个可点 span，
    点击列出其中全部经文和注解目标。

    正版自身漏识别的引用（如「（四四；）」「（王下二四～二五；）」、散文中
    的「六～十一章」）由 _supplement_missing_refs 补上；supplement=False
    时与正版逐字一致。

    返回 { footnote._id: [ {s,e,r,x,n} ] }：
      s/e = 注文（去首尾空白后）内的字符区间（0-based，end 排他）
      r   = 该区间的引用串（如 "弗1:10"）
      x   = 结构化区间编码（前端检索用，见 _build_ref_ranges）
      n   = 注解指针编码（如「创十九37注2一段」→ "1,19,37,2,1"）
    缺少 footnote_link 表时降级为全文扫描（_preload_note_refs_fulltext）。
    """
    if parser is None:
        return {}
    try:
        links = conn.execute(
            "SELECT note_id, start, end FROM footnote_link ORDER BY note_id, start"
        ).fetchall()
    except sqlite3.Error:
        links = []
    if not links:
        print("  ⚠ 缺少 footnote_link（正版可点区间），降级为全文扫描；"
              "请先运行 import_apk_links.py")
        return _preload_note_refs_fulltext(conn, parser)
    if region_ctx is None:
        region_ctx = build_region_context(conn)

    notes = {
        int(nid): (int(b), int(ch), int(sec), str(note or ""))
        for nid, b, ch, sec, note in conn.execute(
            "SELECT _id, book_index, chapter, section, note FROM footnote"
        )
    }
    out: Dict[int, List[dict]] = defaultdict(list)
    for note_id, start, end in links:
        meta = notes.get(int(note_id))
        if meta is None:
            continue
        b, ch, sec, raw = meta
        start, end = int(start), int(end)
        if not (0 <= start < end <= len(raw)):
            continue
        lead = len(raw) - len(raw.lstrip())      # 导出的注文会 strip()
        item = _join_items(resolve_region(parser, b, ch, sec, raw[start:end], region_ctx))
        if item and start >= lead:
            item.update(s=start - lead, e=end - lead)
            out[int(note_id)].append(item)
    if supplement:
        added_spans, added_notes = _supplement_missing_refs(parser, notes, out, region_ctx)
        if added_spans:
            print(f"    补充引经区间：{added_spans} 个（{added_notes} 条注，"
                  f"正版漏识别的括号/裸章范围引用）")
    return dict(out)


def _preload_note_refs_fulltext(
    conn: sqlite3.Connection,
    parser,
) -> Dict[int, List[dict]]:
    """降级路径：没有正版区间表时，在完整注解正文上启发式扫描引用。"""
    try:
        rows = conn.execute(
            "SELECT _id, book_index, chapter, section, note FROM footnote ORDER BY _id"
        ).fetchall()
    except sqlite3.Error:
        return {}

    out: Dict[int, List[dict]] = {}
    for note_id, b, ch, sec, note in rows:
        raw = str(note or "")
        if not raw:
            continue
        result = _parse_text(parser, int(b), int(ch), raw)
        if result is None:
            continue
        off = getattr(result, "offset", 0) or 0
        items: List[dict] = []
        for r in result.refs:
            lo, hi = r.lo + off, r.hi + off
            if lo < 0 or hi <= lo or hi > len(raw):
                continue
            item = {"s": lo, "e": hi, "r": _ref_token(parser, r)}
            rng = _range_of(parser, r)
            if rng:
                item["x"] = _encode_ranges([rng])
            items.append(item)
        for n in result.notes:
            lo, hi = n.lo + off, n.hi + off
            if lo < 0 or hi <= lo or hi > len(raw) or not n.num:
                continue
            verse = n.verse or int(sec)      # verse=0 = 本节回退（「见注5下半」无前置节引用）
            items.append({
                "s": lo, "e": hi,
                "n": _encode_ranges([[n.book, n.chapter, verse, n.num, n.para or 0]]),
            })
        if items:
            items.sort(key=lambda it: (it["s"], it["e"]))
            out[int(note_id)] = items
    return out


def _parse_text(parser, book: int, chapter: int, text: str):
    """解析一次，供引用串 / 区间 / 注解指针三种产物共用。"""
    if parser is None or not text:
        return None
    try:
        return parser.parse(text, book, chapter)
    except Exception:
        return None


def _format_refs(parser, book: int, chapter: int, text: str) -> str:
    """把区间文本解析成前端可直接使用的引用串（与 data-refs 同款语法）。"""
    return _refs_from_parse(_parse_text(parser, book, chapter, text), parser)


def _ref_token(parser, r) -> str:
    """单条引用 → 前端可直接使用的引用串（与 data-refs 同款语法）。"""
    acr = parser.books.get(r.book, ("", str(r.book), 1))[1]
    p1 = r.part if r.part in ("上", "中", "下") else ""
    p2 = r.part2 if r.part2 in ("上", "中", "下") else ""
    if r.v1 == 0:  # 整章；诗篇篇题（part=标题）只显示标题行
        if r.chapter2:
            acr2 = parser.books[r.book2][1] if r.book2 else acr
            token = f"{acr}{r.chapter}-{acr2}{r.chapter2}"
        elif r.part == "标题":
            token = f"{acr}{r.chapter}:0T"
        else:
            token = f"{acr}{r.chapter}:0"
    elif r.chapter2 or (p1 and r.v2 and r.v2 != r.v1):
        # 跨章节区间 / 起点带半节的区间：书c:v1[半节]-书c2:v2[半节]
        token = (f"{acr}{r.chapter}:{r.v1}{p1}"
                 f"-{acr}{r.chapter2 or r.chapter}:{r.v2}{p2}")
    elif r.v2 and r.v2 != r.v1:
        token = f"{acr}{r.chapter}:{r.v1}-{r.v2}{p2}"
    else:
        token = f"{acr}{r.chapter}:{r.v1}{p1}"
    return token


def _refs_from_parse(result, parser) -> str:
    if result is None or parser is None:
        return ""
    parts: List[str] = []
    for r in result.refs:
        if not parser.valid(r):
            continue
        token = _ref_token(parser, r)
        if token not in parts:
            parts.append(token)
    return ",".join(parts)


_REF_UNIT = {"上": 1, "下": 2}   # 与 content.flag 一致；中无数据，按整节处理


def _build_ref_ranges(parser, book: int, chapter: int, text: str) -> List[List[int]]:
    """把区间文本解析成结构化区间（与权威 App 的「书/章/节」三元组模型对齐）。

    变长编码（省体积）：
      [b,c]                仅章标题（诗篇篇题，:0 行）
      [b,c,v]              单节（v=0 为整章）
      [b,c,v,u]            单节 + 半节修饰（u=1 上 / 2 下）
      [b,c,v1,b2,c2,v2]    区间（端点 v=0 表示章边界）
      [b1,c1,v1,u1,b2,c2,v2,u2]  带半节修饰的区间
    前端按 book*1e6+chapter*1e3+verse 的整数键做区间过滤，整章/跨章/跨卷
    都由同一段比较覆盖，不依赖引用串的书写形态；普通区间不含 :0 标题行。
    """
    if parser is None or not text:
        return []
    return _ranges_from_parse(_parse_text(parser, book, chapter, text), parser)


def _range_of(parser, r) -> List[int]:
    """单条引用 → 结构化区间（变长编码，见 _build_ref_ranges）。空表示不可用。"""
    if not parser.valid(r):
        return []
    u1 = _REF_UNIT.get(r.part or "", 0)
    u2 = _REF_UNIT.get(r.part2 or "", 0)
    if r.v1 == 0 and r.part == "标题" and not r.chapter2:
        rng = [r.book, r.chapter]       # 仅篇题
    elif r.v1 == 0:                     # 整章 / 章范围（可跨卷）
        b2 = r.book2 or r.book
        c2 = r.chapter2 or r.chapter
        rng = [r.book, r.chapter, 0] if (b2 == r.book and c2 == r.chapter) else \
              [r.book, r.chapter, 0, b2, c2, 0]
    elif r.chapter2:                    # 跨章节区间
        rng = [r.book, r.chapter, r.v1, u1,
               r.book, r.chapter2, r.v2 or 0, u2]
        if not rng[3] and not rng[7]:
            rng = [rng[0], rng[1], rng[2], rng[4], rng[5], rng[6]]
    elif r.v2 and r.v2 != r.v1:         # 同章节区间
        rng = [r.book, r.chapter, r.v1, r.book, r.chapter, r.v2]
        if u1 or u2:
            rng = [r.book, r.chapter, r.v1, u1, r.book, r.chapter, r.v2, u2]
    else:                               # 单节
        rng = [r.book, r.chapter, r.v1, u1] if u1 else [r.book, r.chapter, r.v1]
    if r.v1 and r.v2 and r.v2 < r.v1 and not r.chapter2:
        return []                       # 源区间被截断（如「腓二5～1」）：与权威 App 的 BETWEEN 结果一致为空
    return rng


def _ranges_from_parse(result, parser) -> List[List[int]]:
    if result is None or parser is None:
        return []
    out: List[List[int]] = []
    for r in result.refs:
        rng = _range_of(parser, r)
        if rng and rng not in out:
            out.append(rng)
    return out


def _encode_ranges(ranges: List[List[int]]) -> str:
    """把区间数组编码为紧凑字符串："b,c,v;b,c,v1,b2,c2,v2"（缩进输出下体积最小）。"""
    return ";".join(",".join(str(n) for n in rng) for rng in ranges)


def _notes_from_parse(result) -> List[List[int]]:
    """注解指针 → [[book, chapter, verse, num, para], ...]（para=0 表示未写段号）。"""
    if result is None:
        return []
    out: List[List[int]] = []
    for n in getattr(result, "notes", []) or []:
        row = [n.book, n.chapter, n.verse, n.num, n.para or 0]
        if row not in out:
            out.append(row)
    return out


def _preload_footnotes(
    conn: sqlite3.Connection,
) -> Tuple[
    Dict[Tuple[int, int, int, int], List[Tuple[int, int]]],
    Dict[VerseKey, Dict[str, str]],
    Dict[VerseKey, Dict[str, int]],
]:
    """预取全部 footnote 数据，返回 (标记映射, 注解内容映射, 注文 _id 映射)。"""
    footnote_by_flag: Dict[Tuple[int, int, int, int], List[Tuple[int, int]]] = defaultdict(list)
    notes_by_base: Dict[VerseKey, Dict[str, str]] = defaultdict(dict)
    noteid_by_base: Dict[VerseKey, Dict[str, int]] = defaultdict(dict)

    rows = conn.execute(
        """
        SELECT _id, book_index, chapter, section, flag, location, seq, note
        FROM footnote
        ORDER BY book_index, chapter, section, flag, seq, location
        """
    ).fetchall()
    for nid, b, ch, sec, flag, loc, seq, note in rows:
        key_flag = (int(b), int(ch), int(sec), int(flag))
        if loc is not None and seq is not None:
            footnote_by_flag[key_flag].append((int(loc), int(seq)))
        if note is not None:
            note_text = str(note).strip()
            if note_text:
                base = VerseKey(int(b), int(ch), int(sec))
                notes_by_base[base][str(seq)] = note_text
                if nid is not None:
                    noteid_by_base[base][str(seq)] = int(nid)

    return footnote_by_flag, notes_by_base, noteid_by_base


def _preload_beads(
    conn: sqlite3.Connection,
    token_map: Dict[str, str],
    do_normalize: bool,
    ref_parser=None,
    region_ctx: Optional[dict] = None,
) -> Tuple[
    Dict[Tuple[int, int, int, int], List[Tuple[int, str]]],
    Dict[VerseKey, Dict[str, str]],
    Dict[VerseKey, Dict[str, Dict[str, object]]],
]:
    """预取全部 bead 数据，返回 (标记映射, 串珠内容映射, 权威引用映射)。

    串珠内容（bead 字段）保持既有归一化行为；
    权威引用映射形如 {base: {seq: {"r": "约1:1", "x": "43,1,1", "n": "43,1,2,1,0"}}}，
    每条串珠原文按正版口径整条解析（resolve_region，与注解可点区间同一入口）。
    """
    bead_by_flag: Dict[Tuple[int, int, int, int], List[Tuple[int, str]]] = defaultdict(list)
    xrefs_by_base: Dict[VerseKey, Dict[str, str]] = defaultdict(dict)
    bead_refs_by_base: Dict[VerseKey, Dict[str, Dict[str, object]]] = defaultdict(dict)
    if ref_parser is not None and region_ctx is None:
        region_ctx = build_region_context(conn)

    rows = conn.execute(
        """
        SELECT book_index, chapter, section, flag, location, seq, bead
        FROM bead
        ORDER BY book_index, chapter, section, flag, seq, location
        """
    ).fetchall()
    for b, ch, sec, flag, loc, seq, bead_text in rows:
        key_flag = (int(b), int(ch), int(sec), int(flag))
        if loc is not None and seq is not None:
            bead_by_flag[key_flag].append((int(loc), str(seq)))
        if bead_text is not None:
            raw = str(bead_text).strip()
            if raw:
                base = VerseKey(int(b), int(ch), int(sec))
                text = normalize_xrefs(raw, token_map) if do_normalize else raw
                xrefs_by_base[base][str(seq)] = text
                entry = _join_items([
                    it for it in resolve_region(ref_parser, int(b), int(ch), int(sec), raw, region_ctx)
                    if it.get("x") or it.get("n")      # 越界/不存在的引用不进串珠列表
                ])
                if entry:
                    bead_refs_by_base[base][str(seq)] = {
                        "r": entry.get("r", ""), "x": entry.get("x", ""), "n": entry.get("n", ""),
                    }

    return bead_by_flag, xrefs_by_base, bead_refs_by_base


def _get_verse_markers(
    b: int, ch: int, sec: int, flag: int,
    footnote_by_flag: Dict,
    bead_by_flag: Dict,
) -> Tuple[List[Tuple[int, int]], List[Tuple[int, str]]]:
    """获取某节经文的所有标记（注解 + 串珠），处理 flag 合并。"""
    note_rows = list(footnote_by_flag.get((b, ch, sec, flag), []))
    if flag != 0:
        note_rows.extend(footnote_by_flag.get((b, ch, sec, 0), []))

    bead_rows = list(bead_by_flag.get((b, ch, sec, flag), []))
    if flag != 0:
        bead_rows.extend(bead_by_flag.get((b, ch, sec, 0), []))

    return note_rows, bead_rows


# ──────────────────────── 导出：全局 JSON ─────────────────────────

def export_global_json(
    conn: sqlite3.Connection,
    out_dir: Path,
    book_map: Dict[int, str],
    token_map: Dict[str, str],
    footnote_by_flag: Dict,
    notes_by_base: Dict,
    bead_by_flag: Dict,
    xrefs_by_base: Dict,
) -> None:
    """导出 bible-text.json, bible-notes.json, bible-xrefs.json。"""

    # ---- bible-text.json ----
    bible_text: Dict[str, str] = {}
    content_rows = conn.execute(
        """
        SELECT book_index, chapter, section, flag, content
        FROM content
        ORDER BY book_index, chapter, section, flag
        """
    ).fetchall()

    for b, ch, sec, flag, content in content_rows:
        b, ch, sec, flag = int(b), int(ch), int(sec), int(flag)
        verse = str(content or "")

        suffix = ""
        if flag == 1:
            suffix = "上"
        elif flag == 2:
            suffix = "下"
        elif flag == 3:
            suffix = "中"

        book_abbr = book_map.get(b, str(b))
        key = f"{book_abbr}{ch}:{sec}{suffix}"

        note_rows, bead_rows = _get_verse_markers(
            b, ch, sec, flag, footnote_by_flag, bead_by_flag,
        )
        bible_text[key] = apply_markers(verse, note_rows, bead_rows)

    # ---- bible-notes.json ----
    bible_notes: Dict[str, List[str]] = {}
    for base, seq_map in notes_by_base.items():
        if not seq_map:
            continue
        book_abbr = book_map.get(base.book_index, str(base.book_index))
        key = f"{book_abbr}{base.chapter}:{base.section}"
        sorted_items = sorted(seq_map.items(), key=lambda kv: int(kv[0]))
        bible_notes[key] = [v for _, v in sorted_items]

    # ---- bible-xrefs.json ----
    bible_xrefs: Dict[str, Dict[str, str]] = {}
    for base, seq_map in xrefs_by_base.items():
        if not seq_map:
            continue
        book_abbr = book_map.get(base.book_index, str(base.book_index))
        key = f"{book_abbr}{base.chapter}:{base.section}"
        sorted_items = sorted(seq_map.items(), key=lambda kv: kv[0])
        bible_xrefs[key] = {k: v for k, v in sorted_items}

    # ---- 写入 ----
    _write_json(out_dir / "bible-text.json", bible_text)
    _write_json(out_dir / "bible-notes.json", bible_notes)
    _write_json(out_dir / "bible-xrefs.json", bible_xrefs)

    print(f"  bible-text.json   : {len(bible_text)} 节")
    print(f"  bible-notes.json  : {len(bible_notes)} 节")
    print(f"  bible-xrefs.json  : {len(bible_xrefs)} 节")


# ──────────────────────── 导出：书卷名映射 ────────────────────────

def export_books_json(
    out_dir: Path,
    book_acronym_map: Dict[int, str],
    book_full_name_map: Dict[int, str],
) -> None:
    """导出 bible-books.json：书卷名映射。"""
    books = []
    for idx in range(1, 67):
        books.append({
            "index": idx,
            "acronym": book_acronym_map.get(idx, str(idx)),
            "name": book_full_name_map.get(idx, str(idx)),
        })

    _write_json(out_dir / "bible-books.json", books)
    print(f"  bible-books.json  : {len(books)} 卷")


# ──────────────────────── 导出：按书卷分片 ────────────────────────

def export_shard_json(
    conn: sqlite3.Connection,
    out_dir: Path,
    book_acronym_map: Dict[int, str],
    book_full_name_map: Dict[int, str],
    footnote_by_flag: Dict,
    notes_by_base: Dict,
    bead_by_flag: Dict,
    xrefs_by_base: Dict,
    noteid_by_base: Optional[Dict] = None,
    refs_by_note_id: Optional[Dict[int, List[dict]]] = None,
    ref_parser=None,
    bead_refs_by_base: Optional[Dict] = None,
    shard_subdir: str = "",
) -> None:
    """按 66 卷书分别导出 JSON 文件。

    shard_subdir=""    -> bible/01.json ~ 66.json（主版本，含注解/串珠）
    shard_subdir="xx"  -> bible/xx/01.json ~ 66.json（次主版本，同样含注解/串珠）
    """
    shard_dir = (out_dir / "bible" / shard_subdir) if shard_subdir else (out_dir / "bible")
    shard_dir.mkdir(parents=True, exist_ok=True)

    # 预加载全部经文
    content_rows = conn.execute(
        """
        SELECT book_index, chapter, section, flag, content
        FROM content
        ORDER BY book_index, chapter, section, flag
        """
    ).fetchall()

    # 按 book_index 分组
    content_by_book: Dict[int, List[Tuple[int, int, int, str]]] = defaultdict(list)
    for b, ch, sec, flag, content in content_rows:
        content_by_book[int(b)].append((int(ch), int(sec), int(flag), str(content or "")))

    for book_idx in range(1, 67):
        book_data = _build_book_shard(
            book_idx,
            book_acronym_map,
            book_full_name_map,
            content_by_book.get(book_idx, []),
            footnote_by_flag,
            notes_by_base,
            bead_by_flag,
            xrefs_by_base,
            noteid_by_base,
            refs_by_note_id,
            ref_parser,
            bead_refs_by_base,
        )
        filename = f"{book_idx:02d}.json"
        _write_json(shard_dir / filename, book_data)

    label = f"bible/{shard_subdir}/*.json" if shard_subdir else "bible/*.json"
    print(f"  {label:20s}: 66 个分片文件")


def _build_book_shard(
    book_idx: int,
    book_acronym_map: Dict[int, str],
    book_full_name_map: Dict[int, str],
    verses: List[Tuple[int, int, int, str]],
    footnote_by_flag: Dict,
    notes_by_base: Dict,
    bead_by_flag: Dict,
    xrefs_by_base: Dict,
    noteid_by_base: Optional[Dict] = None,
    refs_by_note_id: Optional[Dict[int, List[dict]]] = None,
    ref_parser=None,
    bead_refs_by_base: Optional[Dict] = None,
) -> dict:
    """构建单卷书的数据对象。"""
    # 按章节组织经文
    chapters_map: Dict[int, List[dict]] = defaultdict(list)

    for ch, sec, flag, content in verses:
        note_rows, bead_rows = _get_verse_markers(
            book_idx, ch, sec, flag, footnote_by_flag, bead_by_flag,
        )
        marked_content = apply_markers(content, note_rows, bead_rows)

        # 获取该节的注解
        base = VerseKey(book_idx, ch, sec)
        footnotes = []
        seq_map = notes_by_base.get(base, {})
        for seq_str in sorted(seq_map.keys(), key=lambda s: int(s)):
            note_text = seq_map[seq_str]
            # 找到对应的 location
            loc = _find_note_location(
                book_idx, ch, sec, flag, int(seq_str), footnote_by_flag,
            )
            note_obj = {
                "seq": int(seq_str),
                "location": loc,
                "note": note_text,
            }
            if refs_by_note_id and noteid_by_base:
                nid = noteid_by_base.get(base, {}).get(str(seq_str))
                refs = refs_by_note_id.get(nid) if nid is not None else None
                if refs:
                    note_obj["refs"] = refs
            footnotes.append(note_obj)

        # 获取该节的串珠
        beads = []
        xref_map = xrefs_by_base.get(base, {})
        for seq_str in sorted(xref_map.keys()):
            bead_text = xref_map[seq_str]
            loc = _find_bead_location(
                book_idx, ch, sec, flag, seq_str, bead_by_flag,
            )
            bead_obj = {
                "seq": seq_str,
                "location": loc,
                "bead": bead_text,
            }
            if bead_refs_by_base:
                xentry = bead_refs_by_base.get(base, {}).get(seq_str)
            elif ref_parser is not None:
                _res = _parse_text(ref_parser, book_idx, ch, bead_text)
                xentry = {
                    "r": _refs_from_parse(_res, ref_parser),
                    "x": _encode_ranges(_ranges_from_parse(_res, ref_parser)),
                    "n": _encode_ranges(_notes_from_parse(_res)),
                }
            else:
                xentry = None
            if xentry and (xentry.get("r") or xentry.get("n")):
                if xentry.get("r"):
                    bead_obj["xrefs"] = xentry["r"]
                if xentry.get("x"):
                    bead_obj["xr"] = xentry["x"]
                if xentry.get("n"):
                    bead_obj["nr"] = xentry["n"]
            beads.append(bead_obj)

        verse_obj = {
            "section": sec,
            "flag": flag,
            "content": marked_content,
        }
        if footnotes:
            verse_obj["footnotes"] = footnotes
        if beads:
            verse_obj["beads"] = beads

        chapters_map[ch].append(verse_obj)

    # 构建 chapters 数组
    chapters = []
    for ch_num in sorted(chapters_map.keys()):
        chapters.append({
            "chapter": ch_num,
            "verses": chapters_map[ch_num],
        })

    return {
        "book_index": book_idx,
        "book_name": book_full_name_map.get(book_idx, str(book_idx)),
        "book_acronym": book_acronym_map.get(book_idx, str(book_idx)),
        "chapters": chapters,
    }


def _find_note_location(
    b: int, ch: int, sec: int, flag: int, seq: int,
    footnote_by_flag: Dict,
) -> Optional[int]:
    """从 footnote_by_flag 中查找指定 seq 的 location。"""
    for f in ([flag, 0] if flag != 0 else [0]):
        entries = footnote_by_flag.get((b, ch, sec, f), [])
        for loc, s in entries:
            if s == seq:
                return loc
    return None


def _find_bead_location(
    b: int, ch: int, sec: int, flag: int, seq: str,
    bead_by_flag: Dict,
) -> Optional[int]:
    """从 bead_by_flag 中查找指定 seq 的 location。"""
    for f in ([flag, 0] if flag != 0 else [0]):
        entries = bead_by_flag.get((b, ch, sec, f), [])
        for loc, s in entries:
            if s == seq:
                return loc
    return None


# ──────────────────────── 导出：读经计划 ──────────────────────────

# ──────────────────────── 导出：多版本经文 ────────────────────────

def _parse_unv_strongs(
    text: str,
    hebrew_orig: dict,
    greek_orig: dict,
    is_ot: bool,
    keep_chinese: bool = False,
) -> str:
    """从 unv 表文本解析 Strong's 标签，插入原文注释。

    keep_chinese=True  (he-el)：保留中文，如 '起初(H7225 רֵאשִׁית) 神(H430 אֹלִהים)...'
    keep_chinese=False (he-orig)：剥离中文，如 '(H7225 רֵאשִׁית) (H430 אֹלִהים)...'

    unv 文本含嵌入式 Strong's 标签：
      <WH07225>  — 希伯来 Strong's H7225
      <WAH09002> — 带前缀 A 的希伯来 Strong's H9002
      <WG2424>   — 希腊 Strong's G2424
      <WTH8804>  — 希伯来形态码 H8804
      <WTG5681>  — 希腊形态码 G5681
      {<WH0853>} — 花括号包裹的补充词
    """
    prefix_char = 'H' if is_ot else 'G'
    dict_lookup = hebrew_orig if is_ot else greek_orig

    tag_re = re.compile(r'\{?<W([A-Z]+?)(\d+)[^>]*>\}?')

    parts: List[str] = []
    last_end = 0
    for m in tag_re.finditer(text):
        # keep_chinese 时保留标签之间的中文文本
        if keep_chinese:
            chinese = text[last_end:m.start()].strip()
            if chinese:
                parts.append(chinese)

        tag_type = m.group(1)
        sn_num = m.group(2)
        # 去除前导零以匹配词典表键（unv 标签含填充如 07225，词典存为 7225）
        sn_clean = sn_num.lstrip('0') or '0'

        # H/AH → 希伯来 Strong's；G → 希腊 Strong's
        is_strongs = tag_type in ('H', 'AH', 'G')
        # TH/TG → 形态码（输出编号，不查词典）
        is_morph = tag_type in ('TH', 'TG')

        if is_strongs:
            orig = dict_lookup.get(sn_clean, '')
            segment = f"({prefix_char}{sn_clean} {orig})" if orig else f"({prefix_char}{sn_clean})"
            parts.append(segment)
        elif is_morph:
            # 形态码用方括号包裹，不查词典原文
            parts.append(f"[{prefix_char}{sn_clean}]")

        last_end = m.end()

    # keep_chinese 时处理尾部残余中文
    if keep_chinese:
        trailing = text[last_end:].strip()
        if trailing:
            parts.append(trailing)

    return ' '.join(parts)


# 标点字符正则（中文标点 + 希伯来/希腊标点 + 通用标点）
_PUNCT_RE = re.compile(
    r'[，。；：、！？「」『』“”‘’（）—…·\u0590-\u05CF\u05F3\u05F4'
    r'\u037E\u0387\u0374\u0375\u1FBD-\u1FC1\u1FCD-\u1FCF'
    r'\u1FDD-\u1FDF\u1FED-\u1FEF\u1FFD\u1FFE'
    r'\u2010-\u2027\u2030-\u205E\u2E00-\u2E4F\u3001-\u3003'
    r'\u3008-\u3011\u3014-\u301F\u3030\u303D\u30A0\u30FB'
    r'\uFE30-\uFE4F\uFF01-\uFF0F\uFF1A-\uFF20\uFF3B-\uFF40'
    r'\uFF5B-\uFF65]'
)
# CJK 统一汉字范围（用于过滤中文词字符）
_CJK_RE = re.compile(r'[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]')


def _parse_unv_pure_orig(
    text: str,
    hebrew_orig: dict,
    greek_orig: dict,
    is_ot: bool,
) -> str:
    """从 unv 表文本提取纯原文文字（含标点，无空格，无中文词）。
    输出格式: 'בּרֵאשִׁית，אֹלִהיםבָּרָא...'
    """
    dict_lookup = hebrew_orig if is_ot else greek_orig

    tag_re = re.compile(r'\{?<W([A-Z]+?)(\d+)[^>]*>\}?')

    parts: List[str] = []
    last_end = 0
    for m in tag_re.finditer(text):
        # 提取标签之间的标点（去除中文词字符和空格）
        between = text[last_end:m.start()]
        for ch in between:
            if _PUNCT_RE.match(ch):
                parts.append(ch)

        tag_type = m.group(1)
        sn_num = m.group(2)
        sn_clean = sn_num.lstrip('0') or '0'

        is_strongs = tag_type in ('H', 'AH', 'G')

        if is_strongs:
            orig = dict_lookup.get(sn_clean, '')
            if orig:
                parts.append(orig)

        last_end = m.end()

    # 尾部残余标点
    trailing = text[last_end:]
    for ch in trailing:
        if _PUNCT_RE.match(ch):
            parts.append(ch)

    return ''.join(parts)


def _load_dict_orig(conn) -> Tuple[dict, dict]:
    """从 hfhl/gfhl 词典表加载原文词典原形映射。
    返回: (hebrew_orig, greek_orig)，各为 {sn_str: orig}
    """
    hebrew_orig: Dict[str, str] = {}
    greek_orig: Dict[str, str] = {}
    cursor = conn.cursor()
    # 希伯来词典（取每个 hsnum 的第一条，保留带元音符号的原形）
    try:
        for hsnum, orig in cursor.execute(
            "SELECT hsnum, orig FROM hfhl WHERE orig IS NOT NULL AND orig != '' ORDER BY hsnum"
        ):
            sn = str(hsnum).strip()
            # orig 可能含多行（多种拼写形式），只取第一行（带元音符号的主形式）
            orig_first = orig.split('\n')[0].strip() if orig else ''
            if sn and orig_first and sn not in hebrew_orig:
                hebrew_orig[sn] = orig_first
    except Exception:
        pass
    # 希腊词典
    try:
        for gsnum, orig in cursor.execute(
            "SELECT gsnum, orig FROM gfhl WHERE orig IS NOT NULL AND orig != '' ORDER BY gsnum"
        ):
            sn = str(gsnum).strip()
            orig_first = orig.split('\n')[0].strip() if orig else ''
            if sn and orig_first and sn not in greek_orig:
                greek_orig[sn] = orig_first
    except Exception:
        pass
    return hebrew_orig, greek_orig


def export_version_text(
    ver: dict,
    out_dir: Path,
    resource_dir: Path,
    engs_to_index: Dict[str, int],
) -> None:
    """为非 CG 版本导出经文到 bible/{lang}/{NN}.json。
    对于 parsing 源（he-orig/he-el），解析 unv 表文本中的 Strong's 标签，
    结合 hfhl/gfhl 词典查找原文原形，生成 'H7225 רֵאשִׁית ...' 格式。
    """
    db_path = resource_dir / ver["db"]
    if not db_path.exists():
        print(f"  ⚠ 数据库不存在：{db_path}，跳过 {ver['lang']}")
        return

    use_parsing = ver.get("source") == "parsing"
    lang_dir = out_dir / "bible" / ver["lang"]
    lang_dir.mkdir(parents=True, exist_ok=True)

    conn = sqlite3.connect(str(db_path))
    try:
        hebrew_orig = greek_orig = {}
        if use_parsing:
            # 从 hfhl/gfhl 词典加载原文原形，用于 Strong's 标签查找
            hebrew_orig, greek_orig = _load_dict_orig(conn)

        cm = ver["col_map"]
        table = ver["table"]
        sql = f"SELECT {cm['book']}, {cm['chap']}, {cm['sec']}, {cm['text']} FROM {table} ORDER BY {cm['book']}, {cm['chap']}, {cm['sec']}"
        rows = conn.execute(sql).fetchall()

        # 按 book_index 分组
        books_data: Dict[int, List[Tuple[int, int, str]]] = defaultdict(list)
        for book_val, chap, sec, text in rows:
            if ver["col_map"]["book"] == "engs":
                book_idx = engs_to_index.get(str(book_val))
                if book_idx is None:
                    continue
            else:
                book_idx = int(book_val)
            books_data[book_idx].append((int(chap), int(sec), str(text or "")))

        book_range = range(1, 67)
        write_fn = _write_json_compact if use_parsing else _write_json

        for book_idx in book_range:
            verses = books_data.get(book_idx, [])
            chapters_map: Dict[int, List[dict]] = defaultdict(list)
            is_ot = book_idx <= 39
            for chap, sec, text in verses:
                if use_parsing:
                    # 从 unv 表文本解析 Strong's 标签，替换为原文
                    style = ver.get("style", "")
                    if style == "pure_orig":
                        # he-orig: 纯原文文字（含标点，无空格，无中文）
                        parsed = _parse_unv_pure_orig(text, hebrew_orig, greek_orig, is_ot)
                    else:
                        # he-el: 中文 + Strong's 注释
                        keep_chinese = ver.get("keep_chinese", False)
                        parsed = _parse_unv_strongs(text, hebrew_orig, greek_orig, is_ot, keep_chinese)
                    if parsed:
                        text = parsed
                    else:
                        # fallback：剥离 Strong's 标签
                        text = re.sub(r"<W[^>]+>", "", text)
                        text = text.replace("{}", "")
                elif ver.get("strip_strongs"):
                    text = re.sub(r"<W[^>]+>", "", text)
                    text = text.replace("{}", "")
                chapters_map[chap].append({
                    "section": sec,
                    "text": text,
                })
            chapters = []
            for ch_num in sorted(chapters_map.keys()):
                chapters.append({
                    "chapter": ch_num,
                    "verses": chapters_map[ch_num],
                })
            book_obj = {
                "book_index": book_idx,
                "chapters": chapters,
            }
            filename = f"{book_idx:02d}.json"
            write_fn(lang_dir / filename, book_obj)

        if use_parsing:
            print(f"  bible/{ver['lang']}/*.json : 66 个分片文件 ({ver['label']})")
        else:
            print(f"  bible/{ver['lang']}/*.json : 66 个分片文件 ({ver['label']})")
    finally:
        conn.close()


def export_versions_meta(versions: List[dict], out_dir: Path) -> None:
    """导出 bible-versions.json：版本元数据列表（含各版本分片总大小，供语言包管理显示）。"""
    meta = []
    for ver in versions:
        entry = {
            "lang": ver["lang"],
            "label": ver["label"],
            "hasNotes": ver["has_notes"],
            "hasXrefs": ver["has_xrefs"],
        }
        # 统计该版本分片目录总大小（主版本为 bible/ 根，其余为 bible/{lang}/）
        if ver["lang"] == "zh-rcv":
            ver_dir = out_dir / "bible"
        else:
            ver_dir = out_dir / "bible" / ver["lang"]
        if ver_dir.exists():
            shards = list(ver_dir.glob("*.json"))
            total_bytes = sum(p.stat().st_size for p in shards)
            entry["size"] = round(total_bytes / (1024 * 1024), 1)
            # 66 卷分片齐全 = 数据已随包内置（PWA 同源 / APK assets），可直接使用无需下载
            if len(shards) >= 66:
                entry["bundled"] = True
        meta.append(entry)
    _write_json(out_dir / "bible-versions.json", meta)
    print(f"  bible-versions.json: {len(meta)} 个版本")


def export_book_names_i18n(resource_dir: Path) -> None:
    """从各版本 DB 提取书卷名，扩展 book-names-i18n.json。"""
    # 加载现有文件
    i18n_data: Dict[str, dict] = {}
    if I18N_JSON_PATH.exists():
        with open(I18N_JSON_PATH, "r", encoding="utf-8") as f:
            i18n_data = json.load(f)

    # 语言映射：zh-rcv/en-kjv 已有对应(zh-CN/en)，不覆盖
    lang_map = {
        "zh-rcv": None,
        "zh-cuv": "zh-cuv",
        "en-darby": "en-darby",
        "en-kjv": None,
        "en-rcv": "en-rcv",
        "ko-rcv": "ko-rcv",
        "zh-hant-rcv": "zh-hant-rcv",
        "zh-hant-cuv": "zh-hant-cuv",
    }

    for ver in BIBLE_VERSIONS:
        target_lang = lang_map.get(ver["lang"])
        if target_lang is None:
            continue

        db_path = resource_dir / ver["db"]
        if not db_path.exists():
            continue

        conn = sqlite3.connect(str(db_path))
        try:
            rows = conn.execute(
                "SELECT id, engs, engf, chineses, chinesef FROM main ORDER BY id"
            ).fetchall()
            lang_dict: Dict[str, dict] = {}
            for row_id, engs, engf, chineses, chinesef in rows:
                idx = str(int(row_id))
                if ver["lang"].startswith("en"):
                    lang_dict[idx] = {"short": str(engs), "full": str(engf or engs)}
                else:
                    short = str(chineses or engs)
                    full = str(chinesef or engf or engs)
                    lang_dict[idx] = {"short": short, "full": full}
            i18n_data[target_lang] = lang_dict
            print(f"  book-names-i18n [{target_lang}]: {len(lang_dict)} 卷")
        finally:
            conn.close()

    # 更新 src 目录下的原文件
    I18N_JSON_PATH.parent.mkdir(parents=True, exist_ok=True)
    I18N_JSON_PATH.write_text(
        json.dumps(i18n_data, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(f"  book-names-i18n.json: {len(i18n_data)} 种语言")


# ──────────────────────── 导出：读经计划 ──────────────────────────

def export_reading_plans(out_dir: Path, resource_dir: Path) -> None:
    """读取读经计划 JSON 文件并合并导出。"""
    plans = []
    for plan_id, plan_name, filename, lang in READING_PLAN_FILES:
        filepath = resource_dir / filename
        if not filepath.exists():
            print(f"  ⚠ 读经计划文件不存在：{filepath}")
            continue
        with open(filepath, "r", encoding="utf-8") as f:
            entries = json.load(f)
        plans.append({
            "id": plan_id,
            "name": plan_name,
            "lang": lang,
            "entries": entries,
        })

    data = {"plans": plans}
    _write_json(out_dir / "reading-plans.json", data)
    print(f"  reading-plans.json: {len(plans)} 个计划")


# ──────────────────────── 导出：书卷主题 ──────────────────────────

def export_bible_topics(db_path: Path, out_dir: Path, out_name: str = "bible-topics.json") -> None:
    """导出 topic 表到主题 JSON：每卷书的主题。"""
    conn = sqlite3.connect(str(db_path))
    try:
        rows = conn.execute(
            "SELECT book_index, topic FROM topic ORDER BY book_index"
        ).fetchall()
        result: Dict[str, str] = {}
        for book_index, topic_text in rows:
            result[str(int(book_index))] = str(topic_text or "").strip()
        _write_json(out_dir / out_name, result)
        print(f"  {out_name} : {len(result)} 卷")
    finally:
        conn.close()


# ──────────────────────── 导出：书卷简介 ──────────────────────────

def export_bible_intro(db_path: Path, out_dir: Path, out_name: str = "bible-intro.json") -> None:
    """导出 book_intro 表到书介 JSON。
    type: 1=著者, 2=著时, 3=著地, 4=受者, 5-9=其他简介。"""
    conn = sqlite3.connect(str(db_path))
    try:
        rows = conn.execute(
            "SELECT book_index, type, intro FROM book_intro ORDER BY book_index, type"
        ).fetchall()
        result: Dict[str, Dict[str, str]] = {}
        for book_index, intro_type, intro_text in rows:
            bk = str(int(book_index))
            tp = str(int(intro_type))
            if bk not in result:
                result[bk] = {}
            result[bk][tp] = str(intro_text or "").strip()
        _write_json(out_dir / out_name, result)
        print(f"  {out_name}  : {len(result)} 卷")
    finally:
        conn.close()


# ──────────────────────── 导出：书卷大纲 ──────────────────────────

def export_bible_outlines(db_path: Path, out_dir: Path, out_name: str = "bible-outlines.json") -> None:
    """导出 outline 表到大纲 JSON。
    结构：{ "book_index": { "chapter": [{ "level": N, "text": "..." }, ...] } }
    每章条目按 section 排序，保留 level 层级。"""
    conn = sqlite3.connect(str(db_path))
    try:
        rows = conn.execute(
            "SELECT book_index, chapter, section, flag, level, outline "
            "FROM outline ORDER BY book_index, chapter, section, flag, level"
        ).fetchall()
        result: Dict[str, Dict[str, List[dict]]] = {}
        for book_index, chapter, section, flag, level, outline_text in rows:
            bk = str(int(book_index))
            ch = str(int(chapter))
            if bk not in result:
                result[bk] = {}
            if ch not in result[bk]:
                result[bk][ch] = []
            item = {
                "level": int(level),
                "text": str(outline_text or "").strip(),
                "section": int(section),
            }
            if int(flag) != 0:
                item["flag"] = int(flag)
            result[bk][ch].append(item)
        _write_json(out_dir / out_name, result)
        total_items = sum(
            len(items) for chapters in result.values() for items in chapters.values()
        )
        print(f"  {out_name}: {len(result)} 卷, {total_items} 条")
    finally:
        conn.close()


# ──────────────────────── 导出：Strong's 词典 ──────────────────────

def export_strongs_dictionaries(resource_dir: Path, out_dir: Path) -> None:
    """从 strongs.db 导出希伯来/希腊文 Strong's 词典，合并为 strongs-dict.json。"""
    db_path = resource_dir / "strongs.db"
    if not db_path.exists():
        print("  ⚠ strongs.db 不存在，跳过词典导出")
        return

    conn = sqlite3.connect(str(db_path))
    try:
        result: Dict[str, dict] = {}

        # 希伯来词典 hfhl
        rows = conn.execute(
            "SELECT hsnum, txt, orig FROM hfhl WHERE txt IS NOT NULL AND txt != ''"
        ).fetchall()
        for hsnum, txt, orig in rows:
            sn = "H" + str(hsnum).strip()
            result[sn] = {"t": str(txt or "").strip(), "o": str(orig or "").strip()}
        he_count = len([k for k in result if k.startswith("H")])

        # 希腊词典 gfhl
        rows = conn.execute(
            "SELECT gsnum, txt, orig FROM gfhl WHERE txt IS NOT NULL AND txt != ''"
        ).fetchall()
        for gsnum, txt, orig in rows:
            sn = "G" + str(gsnum).strip()
            result[sn] = {"t": str(txt or "").strip(), "o": str(orig or "").strip()}
        el_count = len([k for k in result if k.startswith("G")])

        _write_json(out_dir / "strongs-dict.json", result)
        print(f"  strongs-dict.json : {len(result)} 条 (希伯来 {he_count} + 希腊 {el_count})")
    finally:
        conn.close()


# ──────────────────────── 导出：逐词解析数据 ─────────────────────────

def export_parsing_shards(resource_dir: Path, out_dir: Path,
                          engs_to_index: Dict[str, int]) -> None:
    """从 strongs.db 导出逐词解析数据，按书卷分片到 parsing/{NN}.json。"""
    db_path = resource_dir / "strongs.db"
    if not db_path.exists():
        print("  ⚠ strongs.db 不存在，跳过逐词解析导出")
        return

    parsing_dir = out_dir / "parsing"
    parsing_dir.mkdir(parents=True, exist_ok=True)

    conn = sqlite3.connect(str(db_path))
    try:
        # 收集所有解析数据：lparsing (OT 希伯来) + fhlwhparsing (NT 希腊)
        all_rows: Dict[int, Dict[int, Dict[int, list]]] = defaultdict(
            lambda: defaultdict(lambda: defaultdict(list))
        )

        for table_name in ("lparsing", "fhlwhparsing"):
            try:
                rows = conn.execute(
                    f"SELECT engs, chap, sec, wid, word, sn, pro, wform, orig, exp "
                    f"FROM {table_name} "
                    f"WHERE sn IS NOT NULL AND sn != '' "
                    f"ORDER BY engs, chap, sec, wid"
                ).fetchall()
            except sqlite3.OperationalError:
                continue  # 表不存在则跳过

            for engs, chap, sec, wid, word, sn, pro, wform, orig, exp in rows:
                book_idx = engs_to_index.get(str(engs))
                if book_idx is None:
                    continue
                word_obj: dict = {}
                if word: word_obj["w"] = str(word).strip()
                # 添加 H/G 前缀：OT(1-39)=希伯来=H，NT(40-66)=希腊=G
                sn_str = str(sn).strip()
                prefix = "H" if book_idx <= 39 else "G"
                word_obj["s"] = prefix + sn_str
                if pro: word_obj["p"] = str(pro).strip()
                if wform: word_obj["f"] = str(wform).strip()
                if orig: word_obj["o"] = str(orig).strip()
                if exp: word_obj["e"] = str(exp).strip()
                all_rows[book_idx][int(chap)][int(sec)].append(word_obj)

        # 按书卷分片写出
        count = 0
        for book_idx in range(1, 67):
            book_data = all_rows.get(book_idx)
            if not book_data:
                continue
            chapters: dict = {}
            for ch_num in sorted(book_data.keys()):
                ch_map: dict = {}
                for sec_num in sorted(book_data[ch_num].keys()):
                    ch_map[str(sec_num)] = book_data[ch_num][sec_num]
                chapters[str(ch_num)] = ch_map
            book_obj = {"book_index": book_idx, "chapters": chapters}
            _write_json(parsing_dir / f"{book_idx:02d}.json", book_obj)
            count += 1

        total_words = sum(
            len(words)
            for book in all_rows.values()
            for ch in book.values()
            for words in ch.values()
        )
        print(f"  parsing/*.json    : {count} 个分片文件, {total_words} 个词")
    finally:
        conn.close()


# ──────────────────────── 导出：繁体恢复本全套分片 ─────────────────

def export_hant_full_shards(out_dir: Path, resource_dir: Path,
                            supplement_refs: bool = True) -> None:
    """从 zh_hant_rcv.db 导出繁体恢复本全套分片（含注解/串珠/引经区间），
    与主版本 zh-rcv 分片结构完全一致，输出到 bible/zh-hant-rcv/。
    另导出繁体书介/主题/纲目（-hant 后缀，前端暂未接线，备用）。"""
    hant_db = resource_dir / "zh_hant_rcv.db"
    if not hant_db.exists():
        print("  ⚠ zh_hant_rcv.db 不存在，跳过繁体全套导出")
        return

    conn = sqlite3.connect(str(hant_db))
    try:
        # 繁体书名映射（从繁体库 book_name 表加载，缩写/全名均为繁体）
        book_acr = load_book_acronym_map(conn)
        book_full = load_book_full_name_map(conn)
        token_map = build_book_token_map(book_acr)

        footnote_by_flag, notes_by_base, noteid_by_base = _preload_footnotes(conn)

        # 繁体注解可点区间（繁体库自身的 footnote_link，由 import_apk_links.py 导入）
        ref_parser = None
        region_ctx = None
        refs_by_note_id: Dict[int, List[dict]] = {}
        try:
            from ref_link_parser import RefParser
            ref_parser = RefParser.from_project_db(str(hant_db))
            region_ctx = build_region_context(conn)
            refs_by_note_id = _preload_note_refs(
                conn, ref_parser, region_ctx, supplement=supplement_refs,
            )
            total_refs = sum(len(v) for v in refs_by_note_id.values())
            print(f"  繁体注解引经区间：{total_refs} 个（{len(refs_by_note_id)} 条注）")
        except Exception as exc:
            print(f"  繁体注解引经区间：跳过（{exc}）")

        bead_by_flag, xrefs_by_base, bead_refs_by_base = _preload_beads(
            conn, token_map, False, ref_parser, region_ctx,
        )
        if bead_refs_by_base:
            total = sum(len(v) for v in bead_refs_by_base.values())
            print(f"  繁体串珠权威引用：{total} 条")

        export_shard_json(
            conn, out_dir,
            book_acr, book_full,
            footnote_by_flag, notes_by_base,
            bead_by_flag, xrefs_by_base,
            noteid_by_base, refs_by_note_id, ref_parser,
            bead_refs_by_base,
            shard_subdir="zh-hant-rcv",
        )
    finally:
        conn.close()

    # 繁体书介/主题/纲目（-hant 后缀备用文件）
    export_bible_topics(hant_db, out_dir, out_name="bible-topics-hant.json")
    export_bible_intro(hant_db, out_dir, out_name="bible-intro-hant.json")
    export_bible_outlines(hant_db, out_dir, out_name="bible-outlines-hant.json")


# ──────────────────────── 工具 ────────────────────────────────────

def _write_json(path: Path, data) -> None:
    """写入 JSON 文件（保留中文）。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(data, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def _write_json_compact(path: Path, data) -> None:
    """写入压缩 JSON 文件（无多余空格/换行，保留中文）。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(data, ensure_ascii=False, separators=(',', ':')),
        encoding="utf-8",
    )


def _file_mb(p: Path) -> float:
    return p.stat().st_size / 1024.0 / 1024.0


# ──────────────────────── 主入口 ──────────────────────────────────

def export_all(db_path: str | Path, output_dir: str | Path,
               normalize_xref: bool = False,
               supplement_refs: bool = True) -> None:
    """完整导出流程：全局 JSON + 书卷名 + 分片 + 读经计划 + 多版本。

    supplement_refs=True 时为正版漏识别的注解括号引用补可点区间
    （见 _supplement_missing_refs）；False 时区间与正版逐字一致。"""
    db_path = Path(db_path)
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)

    if not db_path.exists():
        raise FileNotFoundError(f"数据库不存在：{db_path}")

    resource_dir = db_path.parent

    conn = sqlite3.connect(str(db_path))
    try:
        # 书卷名映射
        book_acronym_map = load_book_acronym_map(conn)
        book_full_name_map = load_book_full_name_map(conn)
        token_map = build_book_token_map(book_acronym_map)

        # 预加载 footnote / bead
        print("预加载数据...")
        footnote_by_flag, notes_by_base, noteid_by_base = _preload_footnotes(conn)

        # 预解析注解内可点区间（正版 footnote_link；缺表时降级为全文扫描）
        ref_parser = None
        region_ctx = None
        refs_by_note_id: Dict[int, List[dict]] = {}
        try:
            from ref_link_parser import RefParser  # 同目录模块
            ref_parser = RefParser.from_project_db(str(db_path))
            region_ctx = build_region_context(conn)
            refs_by_note_id = _preload_note_refs(
                conn, ref_parser, region_ctx, supplement=supplement_refs,
            )
            total_refs = sum(len(v) for v in refs_by_note_id.values())
            print(f"  注解引经区间：{total_refs} 个（{len(refs_by_note_id)} 条注）")
        except Exception as exc:  # 解析器或表缺失都不应阻断导出
            print(f"  注解引经区间：跳过（{exc}）")

        bead_by_flag, xrefs_by_base, bead_refs_by_base = _preload_beads(
            conn, token_map, normalize_xref, ref_parser, region_ctx,
        )
        if bead_refs_by_base:
            total = sum(len(v) for v in bead_refs_by_base.values())
            print(f"  串珠权威引用：{total} 条")

        print(f"导出到：{output_dir}")

        # 1. 全局 JSON（已移除：bible-text/notes/xrefs 与分片数据重复）
        # 注解和串珠数据已包含在 bible/{NN}.json 分片文件中

        # 2. 书卷名映射
        print("导出书卷名映射...")
        export_books_json(output_dir, book_acronym_map, book_full_name_map)

        # 3. 按书卷分片（原有路径 bible/{NN}.json）
        print("导出按书卷分片...")
        export_shard_json(
            conn, output_dir,
            book_acronym_map, book_full_name_map,
            footnote_by_flag, notes_by_base,
            bead_by_flag, xrefs_by_base,
            noteid_by_base, refs_by_note_id, ref_parser,
            bead_refs_by_base,
        )

        # 4. 读经计划
        print("导出读经计划...")
        export_reading_plans(output_dir, resource_dir)

        # 5. 多版本经文导出
        print("导出多版本经文...")
        engs_to_index = build_engs_to_index(resource_dir)
        for ver in BIBLE_VERSIONS:
            if ver["lang"] == "zh-rcv":  # CG 已经处理
                continue
            if ver["lang"] == "zh-hant-rcv":
                # 繁体恢复本由 export_hant_full_shards 输出完整分片（含注解/串珠），
                # 无需在此重复导出纯经文分片
                continue
            export_version_text(ver, output_dir, resource_dir, engs_to_index)

        # 5.5 繁体恢复本全套分片（含注解/串珠）
        print("导出繁体恢复本全套分片...")
        export_hant_full_shards(output_dir, resource_dir,
                                supplement_refs=supplement_refs)

        # 6. 版本元数据
        print("导出版本元数据...")
        export_versions_meta(BIBLE_VERSIONS, output_dir)

        # 7. 书卷名国际化
        print("导出书卷名国际化...")
        export_book_names_i18n(resource_dir)

        # 8. 书卷主题
        print("导出书卷主题...")
        export_bible_topics(db_path, output_dir)

        # 9. 书卷简介
        print("导出书卷简介...")
        export_bible_intro(db_path, output_dir)

        # 10. 书卷大纲
        print("导出书卷大纲...")
        export_bible_outlines(db_path, output_dir)

        # 11. Strong's 词典
        print("导出 Strong's 词典...")
        export_strongs_dictionaries(resource_dir, output_dir)

        # 12. 逐词解析数据
        print("导出逐词解析数据...")
        export_parsing_shards(resource_dir, output_dir, engs_to_index)

        # 13. 文件大小汇总
        print("\n文件大小汇总：")
        for name in ["bible-books.json", "bible-versions.json", "reading-plans.json",
                      "bible-topics.json", "bible-intro.json", "bible-outlines.json",
                      "strongs-dict.json"]:
            p = output_dir / name
            if p.exists():
                print(f"  {name:25s} {_file_mb(p):8.2f} MB")

        shard_dir = output_dir / "bible"
        if shard_dir.exists():
            for sub in sorted(shard_dir.iterdir()):
                if sub.is_dir():
                    files = list(sub.glob("*.json"))
                    total = sum(f.stat().st_size for f in files)
                    print(f"  bible/{sub.name}/ ({len(files)} files)  {total / 1024 / 1024:8.2f} MB")
            top_files = list(shard_dir.glob("*.json"))
            if top_files:
                total = sum(f.stat().st_size for f in top_files)
                print(f"  bible/*.json ({len(top_files)} files)  {total / 1024 / 1024:8.2f} MB")

        parsing_dir = output_dir / "parsing"
        if parsing_dir.exists():
            pfiles = list(parsing_dir.glob("*.json"))
            if pfiles:
                total = sum(f.stat().st_size for f in pfiles)
                print(f"  parsing/*.json ({len(pfiles)} files)  {total / 1024 / 1024:8.2f} MB")

    finally:
        conn.close()


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="从圣经数据库导出 JSON 数据（支持多版本）")
    p.add_argument("--sqlite-db", type=Path, default=DEFAULT_SQLITE_DB,
                   help="SQLite 数据库路径（默认 resource/zh_rcv.db）")
    p.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR,
                   help="输出目录（默认 output/data）")
    p.add_argument("--normalize-xrefs", action="store_true",
                   help="启用串珠文本归一（启发式）")
    p.add_argument("--no-supplement-refs", action="store_true",
                   help="不补正版漏识别的注解括号引用（区间与正版逐字一致）")
    return p.parse_args()


def main() -> None:
    args = parse_args()
    print(f"数据源：{args.sqlite_db}")
    export_all(args.sqlite_db, args.out_dir,
               normalize_xref=args.normalize_xrefs,
               supplement_refs=not args.no_supplement_refs)


if __name__ == "__main__":
    main()
    print("\n[OK] 圣经数据导出完成")
