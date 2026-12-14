# -*- coding: utf-8 -*-
"""简体恢复本（zh_rcv）财务大写数字 / 约翰三书缩写的回归测试。

背景：zh_rcv.db 早期是从繁体库做无上下文「參→参」转换得到的，把
纲目一级序号「參」「拾參」也转成了「参」「拾参」，把约翰三书缩写
「約參」转成了「约参」。简体正字应为「叁」。本测试锁定修复结果，
防止重新导入数据时回归。

    python -m unittest discover -s tests -p "test_*.py"
"""
import os
import sqlite3
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

import export_bible_sql_json as E          # noqa: E402
from ref_link_parser import RefParser      # noqa: E402


class UppercaseThreeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.path = os.path.join(ROOT, "resource", "zh_rcv.db")
        cls.conn = sqlite3.connect(cls.path)
        cls.parser = RefParser.from_project_db(cls.path)
        cls.ctx = E.build_region_context(cls.conn)

    @classmethod
    def tearDownClass(cls):
        cls.conn.close()

    def count(self, sql, *args):
        return self.conn.execute(sql, args).fetchone()[0]

    # ── 数字「参」必须为 0 ──────────────────────────────────────────
    def test_outline_level1_has_no_can(self):
        bad = self.conn.execute(
            "SELECT rowid, outline FROM outline WHERE level = 1"
            " AND (outline LIKE '参　%' OR outline LIKE '（参　%'"
            "      OR outline LIKE '拾参　%' OR outline LIKE '（拾参　%')"
        ).fetchall()
        self.assertEqual(bad, [], "纲目一级序号仍用「参」")

    def test_outline_has_no_shi_can(self):
        self.assertEqual(self.count("SELECT COUNT(*) FROM outline WHERE outline LIKE '%拾参%'"), 0)

    def test_level1_series_uses_three(self):
        # 壹 62 / 贰 64 / 叁 61（「叁　」59 行 +「拾叁　」2 行）
        self.assertEqual(self.count(
            "SELECT COUNT(*) FROM outline WHERE level = 1"
            " AND (outline LIKE '叁　%' OR outline LIKE '（叁　%')"), 59)
        self.assertEqual(self.count(
            "SELECT COUNT(*) FROM outline WHERE outline LIKE '拾叁　%'"), 2)

    # ── 约翰三书缩写 ───────────────────────────────────────────────
    def test_book_abbr_is_yue_san(self):
        row = self.conn.execute(
            "SELECT acronym_name FROM book_name WHERE book_index = 64"
        ).fetchall()
        self.assertIn(("约叁",), row)
        self.assertNotIn(("约参",), row)

    def test_no_yue_can_in_refs(self):
        for table, column in (
            ("bead", "bead"),
            ("footnote", "note"),
            ("footnote_link", "text"),
        ):
            self.assertEqual(
                self.count(f'SELECT COUNT(*) FROM "{table}" WHERE "{column}" LIKE \'%约参%\''),
                0, f"{table}.{column} 仍有「约参」")

    def test_third_john_still_resolves(self):
        items = E.resolve_region(self.parser, 64, 1, 9, "约叁7", self.ctx)
        got = [(("约叁7")[it["s"]:it["e"]], it.get("x")) for it in items]
        self.assertEqual(got, [("约叁7", "64,1,7")])

    # ── 正文用字必须保住 ───────────────────────────────────────────
    def test_content_words_preserved(self):
        self.assertEqual(self.count("SELECT COUNT(*) FROM content WHERE content LIKE '%参孙%'"), 60)
        self.assertEqual(self.count("SELECT COUNT(*) FROM content WHERE content LIKE '%叁%'"), 0)

    def test_compare_marker_preserved(self):
        # 「（参…）」对照标记仍是参
        self.assertGreater(
            self.count("SELECT COUNT(*) FROM footnote WHERE note LIKE '%（参%'"), 0)


class TraditionalUnaffectedTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.conn = sqlite3.connect(os.path.join(ROOT, "resource", "zh_hant_rcv.db"))

    @classmethod
    def tearDownClass(cls):
        cls.conn.close()

    def test_traditional_keeps_can(self):
        c = self.conn
        self.assertEqual(c.execute(
            "SELECT COUNT(*) FROM outline WHERE level = 1"
            " AND (outline LIKE '參　%' OR outline LIKE '（參　%')").fetchone()[0], 59)
        self.assertEqual(c.execute(
            "SELECT acronym_name FROM book_name WHERE book_index = 64").fetchone()[0], "約參")
        self.assertEqual(c.execute(
            "SELECT COUNT(*) FROM outline WHERE outline LIKE '%叁%'").fetchone()[0], 0)


class T2sResidueTest(unittest.TestCase):
    """机械繁转简留下的异体/漏转用字必须清零。

    `夠`（繁体异体，规范简体作 `够`）与 `後`（`后`）在同一批无上下文
    转换中零星残留；`彼後` 属经卷缩写漏转，同「約參→约叁」一类。
    """

    COLUMNS = (
        ("content", "content"),
        ("footnote", "note"),
        ("outline", "outline"),
        ("book_intro", "intro"),
        ("topic", "topic"),
        ("bead", "bead"),
        ("book_name", "name"),
        ("footnote_link", "text"),
    )

    @classmethod
    def setUpClass(cls):
        cls.path = os.path.join(ROOT, "resource", "zh_rcv.db")
        cls.conn = sqlite3.connect(cls.path)

    @classmethod
    def tearDownClass(cls):
        cls.conn.close()

    def test_no_traditional_leftovers(self):
        for table, column in self.COLUMNS:
            for char in ("夠", "後"):
                bad = self.conn.execute(
                    f"SELECT count(*) FROM {table} WHERE {column} LIKE ?", (f"%{char}%",)
                ).fetchone()[0]
                self.assertEqual(bad, 0, f"{table}.{column} 仍含繁体「{char}」{bad} 处")

    def test_gou_uses_standard_simplified(self):
        # 全库简体正字应为「够」；「彀」「搆」是繁体写法。
        for table, column in (("footnote", "note"), ("content", "content")):
            for char in ("彀", "搆"):
                bad = self.conn.execute(
                    f"SELECT count(*) FROM {table} WHERE {column} LIKE ?", (f"%{char}%",)
                ).fetchone()[0]
                self.assertEqual(bad, 0, f"{table}.{column} 仍含繁体「{char}」{bad} 处")
        self.assertGreater(
            self.conn.execute(
                "SELECT count(*) FROM footnote WHERE note LIKE '%够%'").fetchone()[0], 0)


if __name__ == "__main__":
    unittest.main()
