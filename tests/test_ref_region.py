# -*- coding: utf-8 -*-
"""正版区间驱动的引经解析回归测试。

期望值取自正版 APK 字节码（Quote.start）对同一区间文本的实际结果
（见 docs/2026-11-23-apk-annotation-bead-reverse-engineering.md §19）。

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


class _Base(unittest.TestCase):
    DB = "zh_rcv.db"

    @classmethod
    def setUpClass(cls):
        path = os.path.join(ROOT, "resource", cls.DB)
        cls.conn = sqlite3.connect(path)
        cls.parser = RefParser.from_project_db(path)
        cls.ctx = E.build_region_context(cls.conn)

    @classmethod
    def tearDownClass(cls):
        cls.conn.close()

    def resolve(self, book, chapter, verse, text):
        """→ [(可点文字, x, n)]"""
        return [
            (text[it["s"]:it["e"]], it.get("x", ""), it.get("n", ""))
            for it in E.resolve_region(self.parser, book, chapter, verse, text, self.ctx)
        ]


class RegionGrammarTest(_Base):
    def test_explicit_book_is_never_shadowed_by_note_book(self):
        # 太1:11 注3：曾被错挂成 太22:28-30
        self.assertEqual(self.resolve(40, 1, 11, "耶二二28～30"),
                         [("耶二二28～30", "24,22,28,24,22,30", "")])

    def test_context_is_inherited_inside_a_region_only(self):
        self.assertEqual(self.resolve(1, 1, 1, "弗一10，三9，提前一4下"),
                         [("弗一10", "49,1,10", ""), ("三9", "49,3,9", ""), ("提前一4下", "54,1,4,2", "")])
        # 裸节号沿用区间内的运行章号，而不是注解所在章
        self.assertEqual(self.resolve(42, 13, 6, "十一29～32和42～52节"),
                         [("十一29～32", "42,11,29,42,11,32", ""), ("42～52节", "42,11,42,42,11,52", "")])

    def test_verse_with_notes(self):
        # 「X与注」= 经文 + X 范围内全部注解，并成一个可点区域
        self.assertEqual(self.resolve(1, 1, 2, "赛十四12～15与注"),
                         [("赛十四12～15与注", "23,14,12,23,14,15",
                           "23,14,12,1,0;23,14,13,1,0;23,14,13,2,0;23,14,15,1,0")])
        # 「X注」= 只看注解
        self.assertEqual(self.resolve(1, 3, 15, "见启十二1注"),
                         [("启十二1注", "", "66,12,1,1,0;66,12,1,2,0")])
        # 带注号：紧跟节号只出注解；「与」连接则经文、注解各自可点
        self.assertEqual(self.resolve(5, 23, 3, "创十九37注2一段"),
                         [("创十九37注2一段", "", "1,19,37,2,1")])
        self.assertEqual(self.resolve(45, 1, 20, "罗一20与注1，注2"),
                         [("罗一20", "45,1,20", ""), ("注1", "", "45,1,20,1,0"), ("注2", "", "45,1,20,2,0")])
        # 无锚点的「注N」指向注解所在节
        self.assertEqual(self.resolve(48, 5, 25, "注2"), [("注2", "", "48,5,25,2,0")])
        # 括注里的「见注N」：经文保留
        self.assertEqual(self.resolve(44, 8, 20, "来十39，（见注2，）太七13（见注3）"),
                         [("来十39", "58,10,39", ""), ("注2", "", "58,10,39,2,0"),
                          ("太七13", "40,7,13", ""), ("注3", "", "40,7,13,3,0")])
        self.assertEqual(self.resolve(3, 7, 29, "出二九26注1至28注1"),
                         [("出二九26注1至28注1", "", "2,29,26,1,0;2,29,26,2,0;2,29,27,1,0;2,29,28,1,0")])

    def test_range_with_unnumbered_note_follows_official_verse_only_behavior(self):
        for book, chapter, verse, text, expected in [
            (1, 49, 17, "见王上十二26～31注", "11,12,26,11,12,31"),
            (11, 11, 43, "王上三4～十一43上注", "11,3,4,0,11,11,43,1"),
        ]:
            with self.subTest(text=text):
                got = self.resolve(book, chapter, verse, text)
                self.assertEqual([x for _t, x, _n in got], [expected])
                self.assertTrue(all(not n for _t, _x, n in got))

    def test_note_point_number_is_not_a_chapter(self):
        self.assertEqual(self.resolve(60, 1, 17, "彼后二1注5第二点"),
                         [("彼后二1注5第二点", "", "61,2,1,5,0")])

    def test_half_verse_modifiers_on_range_ends(self):
        self.assertEqual(self.resolve(3, 13, 2, "2下～28"), [("2下～28", "3,13,2,2,3,13,28,0", "")])
        self.assertEqual(self.resolve(50, 1, 19, "腓一19～21上"),
                         [("腓一19～21上", "50,1,19,0,50,1,21,1", "")])
        self.assertEqual(self.resolve(40, 24, 3, "本章4节～二五46"),
                         [("4节～二五46", "40,24,4,40,25,46", "")])

    def test_bare_chapters_are_whole_chapter_refs(self):
        got = self.resolve(1, 12, 1, "二七41，二八1～三五10，三七，三九～四九，罗八28～29")
        self.assertEqual([x for _t, x, _n in got],
                         ["1,27,41", "1,28,1,1,35,10", "1,37,0", "1,39,0,1,49,0", "45,8,28,45,8,29"])
        self.assertEqual(self.resolve(19, 42, 0, "诗四三～四九、八四"),
                         [("诗四三～四九", "19,43,0,19,49,0", ""), ("八四", "19,84,0", "")])
        self.assertEqual(self.resolve(58, 11, 32, "撒上十六～撒下二四"),
                         [("撒上十六～撒下二四", "9,16,0,10,24,0", "")])

    def test_first_and_last_verse_of_each_psalm(self):
        got = self.resolve(66, 19, 1, "诗一○四35，一四六～一五○每篇之首尾")
        self.assertEqual(got[1][1], "19,146,1;19,146,10;19,147,1;19,147,20;19,148,1;19,148,14;"
                                    "19,149,1;19,149,9;19,150,1;19,150,6")

    def test_region_split_by_parenthesis_keeps_official_chapter(self):
        # 约壹1:6 注5「…三4（二次）、7、8、9、10、22，五2…」：后一区间仍属第三章
        got = self.resolve(62, 1, 6, "7、8、9、10、22，五2，罗一32")
        self.assertEqual([x for _t, x, _n in got],
                         ["62,3,7", "62,3,8", "62,3,9", "62,3,10", "62,3,22", "62,5,2", "45,1,32"])


class BeadTest(_Base):
    def test_leading_range_label_lists_the_local_passage(self):
        self.assertEqual(self.resolve(1, 5, 3, "3～32：代上一1～4，路三36～38"),
                         [("3～32", "1,5,3,1,5,32", ""), ("代上一1～4", "13,1,1,13,1,4", ""),
                          ("路三36～38", "42,3,36,42,3,38", "")])

    def test_bead_pointer_follows_the_referenced_bead(self):
        # 罗5:8 串a「见6a」→ 罗5:6 串a 的内容（林前十五3）
        self.assertEqual(self.resolve(45, 5, 8, "见6a"), [("见6a", "46,15,3", "")])


class ExportedSpansTest(_Base):
    def test_clickable_spans_match_official_regions_when_supplement_disabled(self):
        regions = {}
        for nid, s, e in self.conn.execute("SELECT note_id, start, end FROM footnote_link"):
            regions.setdefault(nid, []).append((s, e))
        self.assertEqual(sum(len(v) for v in regions.values()), 20395)
        # supplement=False：可点区间与正版逐字一致（正版漏识别的括号组不可点）
        spans = E._preload_note_refs(self.conn, self.parser, self.ctx, supplement=False)
        self.assertEqual(set(spans), set(regions))          # 没有区间的注解不可点
        for nid, items in spans.items():
            self.assertEqual([(it["s"], it["e"]) for it in items], sorted(regions[nid]),
                             "注 %d 必须逐区间生成一个完整的可点 span" % nid)
            covered = set()
            for it in items:
                hit = [g for g in regions[nid] if g[0] <= it["s"] and it["e"] <= g[1]]
                self.assertTrue(hit, "注 %d 的 span %r 落在正版区间之外" % (nid, it))
                self.assertTrue(it.get("x") or it.get("n"), "注 %d 有点开为空的 span %r" % (nid, it))
                covered.add(hit[0])
            self.assertEqual(covered, set(regions[nid]), "注 %d 有未覆盖的正版区间" % nid)

    def test_one_click_retains_all_targets_in_the_official_region(self):
        spans = E._preload_note_refs(self.conn, self.parser, self.ctx)
        nid, start, end = self.conn.execute(
            "SELECT note_id, start, end FROM footnote_link WHERE text = ? "
            "AND book_index = 1 AND chapter = 1 AND section = 1",
            ("弗一10，三9，提前一4下",),
        ).fetchone()
        item = next(it for it in spans[nid] if it["s"] == start and it["e"] == end)
        self.assertEqual(item["r"], "弗1:10,弗3:9,提前1:4下")
        self.assertEqual(item["x"], "49,1,10;49,3,9;54,1,4,2")


class SupplementTest(_Base):
    """正版 footnote_link 漏识别的括号引用，由 _supplement_missing_refs 补可点区间。"""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.spans = E._preload_note_refs(cls.conn, cls.parser, cls.ctx)

    def items(self, book, chapter, verse, seq=1):
        """→ [(可点文字, r, n)]"""
        nid, note = self.conn.execute(
            "SELECT _id, note FROM footnote WHERE book_index=? AND chapter=? AND section=? AND seq=?",
            (book, chapter, verse, seq),
        ).fetchone()
        return [(str(note)[it["s"]:it["e"]], it.get("r", ""), it.get("n", ""))
                for it in (self.spans.get(nid) or [])]

    def test_book_led_parenthetical_groups_get_spans(self):
        # 结47:1「（四三10～11；）」「（四四；）」「（四五～四六。）」
        it = self.items(26, 47, 1)
        self.assertIn(("四四", "结44:0", ""), it)
        self.assertIn(("四五～四六", "结45-结46", ""), it)
        self.assertIn(("四三10～11", "结43:10-11", ""), it)

    def test_group_continuation_of_bare_chapters(self):
        # 民19:9 注2「（十一～十四，十六；）」：组首省略书卷、后续裸章号
        it = self.items(4, 19, 9, 2)
        self.assertIn(("十一～十四", "民11-民14", ""), it)
        self.assertIn(("十六", "民16:0", ""), it)

    def test_bare_digit_plus_punctuation_is_verse_ref(self):
        # 赛42:4「（3；）」= 本节上下文里的赛42:3
        it = self.items(23, 42, 4)
        self.assertIn(("3", "赛42:3", ""), it)
        self.assertIn(("3节", "赛42:3", ""), it)

    def test_see_plus_bare_chapter(self):
        self.assertIn(("十八", "创18:0", ""), self.items(1, 13, 18))    # 「参十八。」
        self.assertIn(("七三", "诗73:0", ""), self.items(19, 131, 2))   # 「参七三。」
        self.assertIn(("三章", "赛3:0", ""), self.items(23, 4, 1))      # 「（三章）」

    def test_bare_chapter_ranges_in_prose(self):
        # 启11:19 注1：「乃是六～十一章神对地所执行…」「乃是十二～二二章神…」
        it = self.items(66, 11, 19)
        self.assertIn(("六～十一章", "启6-启11", ""), it)
        self.assertIn(("十二～二二章", "启12-启22", ""), it)

    def test_bare_range_after_other_book_name_is_not_linked(self):
        # 太28:19 注1「约翰福音，特别在十四至十六章」不是马太14～16
        refs = {r for _t, r, _n in self.items(40, 28, 19)}
        self.assertNotIn("太14-太16", refs)

    def test_ratio_groups_stay_unlinked(self):
        # 民7:10「一倍（十二、）二倍（二十四、）」是倍数表达，不是章号引用
        refs = {r for _t, r, _n in self.items(4, 7, 10)}
        self.assertNotIn("民12:0", refs)
        self.assertNotIn("民24:0", refs)

    def test_official_spans_are_preserved(self):
        regions = {}
        for nid, s, e in self.conn.execute("SELECT note_id, start, end FROM footnote_link"):
            regions.setdefault(nid, []).append((s, e))
        for nid, items in self.spans.items():
            coords = {(it["s"], it["e"]) for it in items}
            for s, e in regions.get(nid, []):
                self.assertIn((s, e), coords, "注 %d 的正版区间 %r 被改写" % (nid, (s, e)))
        self.assertEqual(sum(len(v) for v in self.spans.values()), 20395 + 530)

    def test_parenthetical_single_char_and_half_chapter_groups(self):
        # 启21:2 注1：「（一；）」「（二下；）」「（五；）」「（十九上；）」正版漏标
        it = self.items(66, 21, 2)
        self.assertIn(("一", "启1:0", ""), it)
        self.assertIn(("二下", "启2:0", ""), it)
        self.assertIn(("五", "启5:0", ""), it)
        self.assertIn(("十九上", "启19:0", ""), it)
        # 哈1:1 注1 末尾「（三。）」
        self.assertIn(("三", "哈3:0", ""), self.items(35, 1, 1))
        # 加3:2 注2「（三，）（四，）（五，）（六。）」是连续章号，括号前有句读
        gi = self.items(48, 3, 2, 2)
        for txt, ref in (("三", "加3:0"), ("四", "加4:0"), ("五", "加5:0"), ("六", "加6:0")):
            self.assertIn((txt, ref, ""), gi)

    def test_single_char_groups_in_symbolic_number_prose_stay_unlinked(self):
        # 王上7:16 注1「乃是见证（二，）」「承担责任（五，）」是数字象征，不是章号
        refs = {r for _t, r, _n in self.items(11, 7, 16)}
        self.assertNotIn("王上2:0", refs)
        self.assertNotIn("王上5:0", refs)
        # 结40:7 注1「三一神(三)成了人（六，）」「独一的神（一，）」同样是数字象征
        refs = {r for _t, r, _n in self.items(26, 40, 7)}
        for bad in ("结6:0", "结3:0", "结1:0", "结4:0", "结8:0", "结2:0"):
            self.assertNotIn(bad, refs)

    def test_prose_bare_chapters_and_lists(self):
        # 启16:19 注2「十七章的巴比伦」「十八章的巴比伦」「十七、十八章」
        it = self.items(66, 16, 19, 2)
        self.assertIn(("十七章", "启17:0", ""), it)
        self.assertIn(("十八章", "启18:0", ""), it)
        self.assertIn(("十七、十八章", "启17:0,启18:0", ""), it)
        # 启18:8 注1「十七章所记载的…十八章所记载的」
        it = self.items(66, 18, 8)
        self.assertIn(("十七章", "启17:0", ""), it)
        self.assertIn(("十八章", "启18:0", ""), it)
        # 启18:2 注1「如十七章所说」
        self.assertIn(("十七章", "启17:0", ""), self.items(66, 18, 2))

    def test_prose_quantity_chapters_stay_unlinked(self):
        # 「末了五章」「末了的二十七章」「全部六章」「用了十章」是数量说法，不是章号
        self.assertNotIn("民5:0", {r for _t, r, _n in self.items(4, 32, 1)})
        refs = {r for _t, r, _n in self.items(23, 40, 1)}
        self.assertNotIn("赛27:0", refs)
        self.assertNotIn("赛39:0", refs)
        self.assertNotIn("何4:0", {r for _t, r, _n in self.items(28, 11, 1)})
        self.assertNotIn("弗6:0", {r for _t, r, _n in self.items(49, 6, 24, 2)})
        self.assertNotIn("来10:0", {r for _t, r, _n in self.items(58, 11, 1)})

    def test_overflow_note_pointer_degrades_to_chapter_range(self):
        # 玛3:10 注1「（见利一～七注。）」139 条注解目标退化为利未记 1～7 章纯引经
        it = self.items(39, 3, 10)
        self.assertIn(("利一～七注", "利1-利7", ""), it)
        self.assertIn(("民二八2，二九39", "民28:2,民29:39", ""), it)


class TraditionalTest(_Base):
    DB = "zh_hant_rcv.db"

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.spans = E._preload_note_refs(cls.conn, cls.parser, cls.ctx)

    def items(self, book, chapter, verse, seq=1):
        nid, note = self.conn.execute(
            "SELECT _id, note FROM footnote WHERE book_index=? AND chapter=? AND section=? AND seq=?",
            (book, chapter, verse, seq),
        ).fetchone()
        return [(str(note)[it["s"]:it["e"]], it.get("r", ""), it.get("n", ""))
                for it in self.spans[nid]]

    def test_supplement_handles_traditional_see_word(self):
        # 繁体注文用「參/見」：利25:9「參十六，」、賽4:1「（三章）」
        self.assertIn(("十六", "利16:0", ""), self.items(3, 25, 9))
        self.assertIn(("三章", "賽3:0", ""), self.items(23, 4, 1))

    def test_supplement_handles_traditional_bare_chapter_ranges(self):
        # 啟11:19 注1：「乃是六～十一章神…」「乃是十二～二二章神…」
        it = self.items(66, 11, 19)
        self.assertIn(("六～十一章", "啟6-啟11", ""), it)
        self.assertIn(("十二～二二章", "啟12-啟22", ""), it)

    def test_traditional_grammar_words(self):
        self.assertEqual(self.resolve(9, 21, 13, "詩三四標題"), [("詩三四標題", "19,34", "")])
        self.assertEqual(self.resolve(60, 1, 17, "彼後二1註5第二點"),
                         [("彼後二1註5第二點", "", "61,2,1,5,0")])
        self.assertEqual(self.resolve(1, 1, 2, "賽十四12～15與註")[0][1:],
                         ("23,14,12,23,14,15", "23,14,12,1,0;23,14,13,1,0;23,14,13,2,0;23,14,15,1,0"))

    def test_traditional_chapter_groups_prose_and_quantity_words(self):
        # 啟21:2 注1「（一；）」「（五；）」、哈1:1 註1「（三。）」
        it = self.items(66, 21, 2)
        self.assertIn(("一", "啟1:0", ""), it)
        self.assertIn(("五", "啟5:0", ""), it)
        self.assertIn(("三", "哈3:0", ""), self.items(35, 1, 1))
        # 啟16:19 註2「十七章」「十八章」「十七、十八章」
        it = self.items(66, 16, 19, 2)
        self.assertIn(("十七章", "啟17:0", ""), it)
        self.assertIn(("十八章", "啟18:0", ""), it)
        self.assertIn(("十七、十八章", "啟17:0,啟18:0", ""), it)
        # 瑪3:10 註1「見利一～七註」目標過多退化为純引經
        self.assertIn(("利一～七註", "利1-利7", ""), self.items(39, 3, 10))
        # 數量說法（「頭三十九章」「末後十四章」）不補
        self.assertNotIn("賽39:0", {r for _t, r, _n in self.items(23, 40, 1)})
        self.assertNotIn("創14:0", {r for _t, r, _n in self.items(1, 37, 1)})


if __name__ == "__main__":
    unittest.main()
