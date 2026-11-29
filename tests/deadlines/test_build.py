"""Validate the same renderer used in Pages without writing into the checkout."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from datetime import date
from html.parser import HTMLParser
from pathlib import Path
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[2]
FIXTURE = Path(__file__).with_name("fixture.json")
SCRIPT = ROOT / "scripts" / "build_deadlines.py"
sys.path.insert(0, str(SCRIPT.parent))
import build_deadlines as board


BASE = {"id": "test", "title": " 测试标题 ", "category": " 作业 ", "dueDate": None}
TODAY = date(2026, 12, 3)
TEMPLATE = ('<!doctype html>\r\n<section id="deadlines">\r\n  ' + board.START
            + '\r\n  <p>模板占位</p>\r\n  ' + board.END + '\r\n</section>\r\n')
OLD = b'\x00previous artifact\r\n'


class Node:
    def __init__(self, tag, attrs=()):
        self.tag, self.attrs, self.children = tag, dict(attrs), []

    @property
    def elements(self):
        return [node for node in self.children if isinstance(node, Node)]

    @property
    def text(self):
        return ''.join(node.text if isinstance(node, Node) else node for node in self.children)

    def with_class(self, name):
        return [node for node in self.elements if name in node.attrs.get('class', '').split()]


class StaticDOM(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.root = Node('root')
        self.stack = [self.root]
        self.feed(html)
        self.close()
        if self.stack != [self.root]:
            raise AssertionError('unbalanced fragment')

    def handle_starttag(self, tag, attrs):
        node = Node(tag, attrs)
        self.stack[-1].children.append(node)
        self.stack.append(node)

    def handle_data(self, data):
        self.stack[-1].children.append(data)

    def handle_endtag(self, tag):
        if self.stack.pop().tag != tag:
            raise AssertionError(f'unexpected closing tag: {tag}')


def parse_data(*rows):
    return board.read_rows(json.dumps(rows, ensure_ascii=False), beijing_today=TODAY)


def parse_fragment(html):
    fragment = html.split(board.START, 1)[1].split(board.END, 1)[0]
    (static,) = StaticDOM(fragment).root.elements
    return static


def row_nodes(static):
    (listing,) = static.with_class('dl-list')
    return listing.elements


class ValidationTests(unittest.TestCase):
    def test_bad_json_and_root(self):
        for raw, reason in [('[];', 'JSON 语法错误'), ('[NaN]', 'JSON 语法错误'),
                            ('{}', '顶层应为数组'), ('null', '顶层应为数组'),
                            ('[[]]', r'\[0\] 事项: 应为对象')]:
            with self.subTest(raw=raw), self.assertRaisesRegex(board.BuildError, reason):
                board.read_rows(raw, beijing_today=TODAY)

    def test_unknown_duplicate_and_missing_fields(self):
        examples = [
            (r'[{"title":"a","ti tle":1,"id":"test"}]', "'ti tle': 未知字段"),
            (r'[{"id":"test","title":"a","title":"b"}]', "'title': 重复字段"),
            (r'[{"id":"test","id":"other"}]', "'id': 重复字段"),
        ]
        for raw, reason in examples:
            with self.subTest(raw=raw), self.assertRaisesRegex(board.BuildError, r'\[0\] \(id=test\) ' + reason):
                board.read_rows(raw, beijing_today=TODAY)
        for omitted in ('id', 'title', 'category', 'dueDate'):
            row = {k: v for k, v in BASE.items() if k != omitted}
            with self.subTest(omitted=omitted), self.assertRaisesRegex(board.BuildError, omitted + ': 缺少'):
                parse_data(row)

    def test_ids_must_be_ascii_canonical_and_unique(self):
        for bad_id in ('', ' ', 'ABC', '-abc', 'a_b', '甲', 'a\n', 'x' * 65, 1):
            with self.subTest(bad_id=bad_id), self.assertRaisesRegex(board.BuildError, r'\[0\] id:'):
                parse_data(dict(BASE, id=bad_id))
        self.assertEqual(parse_data(dict(BASE, id='9' + '-' * 63))[0]['id'], '9' + '-' * 63)
        with self.assertRaisesRegex(board.BuildError, r'\[1\] \(id=test\) id: ID 重复'):
            parse_data(BASE, BASE)

    def test_required_and_optional_text(self):
        for field in ('title', 'category', 'dateHint', 'archivedOn', 'method', 'note', 'link', 'linkLabel'):
            for value in ('', ' \u3000\t', None, False, 7, 'a\x00b', 'a\ud800b'):
                with self.subTest(field=field, value=repr(value)), self.assertRaisesRegex(
                    board.BuildError, r'\[0\] \(id=test\) ' + field + ':'
                ):
                    parse_data(dict(BASE, **{field: value}))
        row, = parse_data(dict(BASE, method='  交原件  '))
        self.assertEqual((row['title'], row['category'], row['method'], row['timeLabel']),
                         ('测试标题', '作业', '交原件', '截止'))

    def test_due_date_calendar_offset_and_precision(self):
        for invalid in ('2026-02-30T13:00+08:00', '0000-01-01T00:00+08:00', '2026-13-03T12:00+08:00',
                        '2026-12-03T24:00+08:00', '2026-12-03T12:60+08:00', '2026-12-03T12:00:60+08:00',
                        '2026-12-03T12:00:00.123+08:00', '2026-12-03T12:00:00', '2026-12-03T12:00Z',
                        '2026-12-03T12:00+09:00', '2026-12-03T12:00+0800', '2026-12-03 12:00+08:00',
                        '2026-12-3T12:00+08:00', ' 2026-12-03T12:00+08:00', True):
            with self.subTest(invalid=invalid), self.assertRaisesRegex(board.BuildError, 'dueDate:'):
                parse_data(dict(BASE, dueDate=invalid))
        for valid in (None, '2024-02-29T00:00+08:00', '2026-12-03T23:59:59+08:00'):
            self.assertEqual(parse_data(dict(BASE, dueDate=valid))[0]['dueDate'], valid)
        for value in ('考试', ' 截止 ', '报名', '', None):
            with self.subTest(value=value), self.assertRaisesRegex(board.BuildError, 'timeLabel:'):
                parse_data(dict(BASE, timeLabel=value))

    def test_pending_dates_cross_fields_and_beijing_today(self):
        for hint in ('2026-02-30', '2026-2-3', '2026/12/03', '12/03', '20261203', '2026年12月3日',
                     '2026-12-03T00:00+08:00', ' 2026-12-03 '):
            with self.subTest(hint=hint), self.assertRaisesRegex(board.BuildError, 'dateHint:'):
                parse_data(dict(BASE, dateHint=hint))
        for hint in ('2026-12-02', '下周另行通知', '原通知：12月后再公布', '2026-12-01后另行通知'):
            row, = parse_data(dict(BASE, dateHint=hint, archivedOn='2026-12-03'))
            self.assertEqual(row['dateHint'], hint)
            self.assertEqual(row['archivedOn'], '2026-12-03')
            self.assertIsNone(row['dueDate'])
        for invalid in ('2026-12-04', '2026-02-30', '2026-12-3', '下周', '2026-12-03 '):
            with self.subTest(date=invalid), self.assertRaisesRegex(board.BuildError, 'archivedOn:'):
                parse_data(dict(BASE, archivedOn=invalid))
        for field in ('dateHint', 'archivedOn'):
            row = dict(BASE, dueDate='2026-12-03T12:00+08:00', **{field: '2026-12-03'})
            with self.subTest(field=field), self.assertRaisesRegex(board.BuildError, field + ': 仅 dueDate 为 null'):
                parse_data(row)

    def test_http_urls_and_label_dependency(self):
        invalid = ('//example.org', 'https:///relative', 'https://', 'https://:443/', 'relative.html',
                   'javascript:alert(1)', 'ftp://example.org/', 'https://u:p@example.org/', 'https://@example.org/',
                   ' https://example.org/', 'https://example.org/a b', 'https://exa\tmple.org/',
                   'https://example.org/\x7f', 'https://example.org/\x80', 'https://[not-ip]/',
                   'https://[::1]wrong/', 'https://example.org:wat/', 'https://example.org:65536/',
                   'https://ex%20ample.org/', 'https://example.org\\evil.test/')
        for url in invalid:
            with self.subTest(url=repr(url)), self.assertRaisesRegex(board.BuildError, 'link:'):
                parse_data(dict(BASE, link=url))
        for url in ('https://example.org/a%20b?k=a&b=2#x', 'http://localhost:8000/', 'https://[::1]:443/',
                    'HTTPS://例子.测试/说明'):
            self.assertEqual(parse_data(dict(BASE, link=url))[0]['link'], url)
        with self.assertRaisesRegex(board.BuildError, 'linkLabel: 仅有 link'):
            parse_data(dict(BASE, linkLabel='报名'))


class StaticRenderTests(unittest.TestCase):
    def test_sample_source_order_metadata_and_semantics(self):
        fixture = board.read_rows(FIXTURE.read_text(encoding='utf-8'), beijing_today=TODAY)
        html = board.render(TEMPLATE, fixture)
        static = parse_fragment(html)
        self.assertEqual(static.attrs, {'id': 'dl-static', 'data-count': '5'})
        self.assertEqual([node.tag for node in static.elements], ['p', 'p', 'ul'])
        self.assertEqual(static.elements[0].attrs['class'], 'dl-static-heading')
        self.assertEqual(static.elements[0].text, '已发布清单，未按当前时间分组')
        self.assertEqual(static.elements[1].attrs['class'], 'dl-static-hint')
        self.assertEqual(static.elements[1].text, '北京时间，以原通知为准')
        self.assertEqual(static.elements[2].attrs, {'id': 'dl-static-list', 'class': 'dl-list'})
        rows = row_nodes(static)
        for index, (model, node) in enumerate(zip(fixture, rows)):
            self.assertEqual(node.tag, 'li')
            self.assertEqual(node.attrs, {
                'class': 'dl-row', 'data-index': str(index), 'data-id': model['id'],
                'data-due': model['dueDate'] or '', 'data-date-hint': model.get('dateHint', ''),
                'data-time-label': model['timeLabel'], 'data-archived-on': '',
            })
            self.assertEqual([(e.tag, e.attrs['class']) for e in node.elements], [
                ('div', 'dl-item'), ('div', 'dl-when'), ('div', 'dl-how'),
            ])
            item, when, how = node.elements
            (heading,) = item.with_class('dl-item-title')
            (category,) = item.with_class('dl-category')
            self.assertEqual((heading.tag, heading.text, category.text), ('h3', model['title'], model['category']))
            (absolute,) = when.with_class('dl-absolute')
            if model['dueDate']:
                self.assertEqual(absolute.tag, 'time')
                self.assertEqual(absolute.attrs['datetime'], model['dueDate'])
                self.assertTrue(absolute.attrs['aria-label'].startswith('北京时间 2026年'))
                self.assertTrue(absolute.text.endswith(' ' + model['timeLabel']))
            else:
                self.assertEqual((absolute.tag, absolute.text), ('span', '2026/12/02（周三） · 时间待定'))
                self.assertNotIn('datetime', absolute.attrs)
                self.assertEqual(how.with_class('dl-method')[0].text, '办理方式待确认')
        self.assertEqual([n.attrs['data-id'] for n in rows], list('abcde'))
        self.assertIn('2026/12/03（周四）14:00 截止', html)
        self.assertIn('2026/12/03（周四）14:00 开考', html)
        self.assertIn('2026/12/03（周四）11:59:59 截止', html)
        how = rows[2].elements[2]
        self.assertFalse(how.with_class('dl-method'))
        (link,) = how.with_class('dl-link')
        self.assertEqual(link.attrs, {'class': 'dl-link', 'href': 'https://example.org/', 'target': '_blank',
                                      'rel': 'noopener noreferrer', 'aria-label': '去报名（新窗口打开）'})
        self.assertEqual(link.text, '去报名 ↗')
        (note,) = how.with_class('dl-note')
        self.assertEqual((note.tag, note.elements[0].tag, note.elements[0].text),
                         ('details', 'summary', '补充说明'))
        self.assertNotIn('open', note.attrs)
        self.assertNotIn('<input', html)
        self.assertNotIn('最近', static.text)
        self.assertNotIn('已截止', static.text)

    def test_pending_archive_and_escaping_round_trip(self):
        literal = '''甲 < 乙 & "例" '<tag>' '''.strip()
        href = 'https://example.org/path?a=1&b="q"'
        models = parse_data(dict(BASE, title=literal, category=literal, method=literal, link=href,
                                 linkLabel=literal, note=literal, dateHint='通知：' + literal,
                                 archivedOn='2026-12-03'), dict(BASE, id='other', link='http://example.org/'))
        html = board.render(TEMPLATE, models)
        self.assertIn('&lt;', html)
        self.assertIn('&amp;', html)
        self.assertIn('&quot;', html)
        self.assertIn('&#x27;', html)
        self.assertNotIn('<tag>', html)
        first, second = row_nodes(parse_fragment(html))
        self.assertEqual(first.attrs['data-date-hint'], '通知：' + literal)
        self.assertEqual(first.attrs['data-archived-on'], '2026-12-03')
        self.assertEqual(first.attrs['data-due'], '')
        item, when, how = first.elements
        self.assertEqual(item.with_class('dl-item-title')[0].text, literal)
        self.assertEqual(item.with_class('dl-category')[0].text, literal)
        self.assertEqual(when.with_class('dl-absolute')[0].text,
                         '时间待定 · 通知：' + literal + ' · 2026/12/03 确认归档')
        self.assertEqual(how.with_class('dl-method')[0].text, literal)
        self.assertEqual(how.with_class('dl-note')[0].elements[1].text, literal)
        (link,) = how.with_class('dl-link')
        self.assertEqual(link.attrs['href'], href)
        self.assertEqual(link.attrs['aria-label'], literal + '（新窗口打开）')
        self.assertEqual(second.elements[2].with_class('dl-link')[0].text, '去办理 ↗')
        self.assertEqual(second.elements[1].with_class('dl-absolute')[0].text, '时间待定')

    def test_empty_data_preserves_list_and_neutral_copy(self):
        static = parse_fragment(board.render(TEMPLATE, board.read_rows('[]')))
        self.assertEqual(static.attrs['data-count'], '0')
        self.assertEqual(row_nodes(static), [])
        self.assertEqual(static.with_class('dl-static-empty')[0].text, '本次发布未收录事项')
        self.assertNotIn('暂无待办', static.text)


class CLITests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.template = self.root / 'source.html'
        self.template.write_bytes(TEMPLATE.encode('utf-8'))
        self.data = self.root / 'data.json'
        self.data.write_text('[]', encoding='utf-8')
        self.output = self.root / 'artifact.html'
        self.output.write_bytes(OLD)

    def cli(self, *, output=None, data=None, template=None, standalone=False):
        args = [sys.executable, '-B', '-X', 'utf8', str(SCRIPT), '--template', str(template or self.template),
                '--data', str(self.data if data is None else data), '--output',
                str(self.output if output is None else output)]
        if standalone:
            args.append('--standalone')
        return subprocess.run(args,
                              capture_output=True, encoding='utf-8', check=False)

    def test_stable_generation_preserves_unrelated_template_bytes(self):
        first = self.cli(data=FIXTURE)
        self.assertEqual(first.returncode, 0, first.stderr)
        result = self.output.read_bytes()
        second = self.cli(data=FIXTURE)
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertEqual(self.output.read_bytes(), result)
        self.assertEqual(self.template.read_bytes(), TEMPLATE.encode('utf-8'))
        rendered = result.decode('utf-8')
        self.assertEqual(rendered.split(board.START)[0], TEMPLATE.split(board.START)[0])
        self.assertEqual(rendered.split(board.END)[1], TEMPLATE.split(board.END)[1])
        self.assertNotIn('\n', rendered.replace('\r\n', ''))
        self.assertNotIn('模板占位', rendered)
        self.assertEqual(parse_fragment(rendered).attrs['data-count'], '5')
        self.assertEqual(list(self.root.glob('.deadlines-*.tmp')), [])

    def test_standalone_renders_rows_only_on_board_page(self):
        home = ROOT / 'index.html'
        homepage = home.read_text(encoding='utf-8')
        self.assertIn('<a id="deadlines" class="dl-nav" href="./deadlines/">', homepage)
        self.assertNotIn('<section id="deadlines"', homepage)
        self.assertNotIn('id="dl-script"', homepage)
        self.assertIn('id="learning-map-title"', homepage)
        for theme in ('minimal/', 'anime/', 'xinghui/'):
            self.assertIn('class="card" href="' + theme + '"', homepage)
        run = self.cli(data=FIXTURE, template=home, standalone=True)
        self.assertEqual(run.returncode, 0, run.stderr)
        result = self.output.read_text(encoding='utf-8')
        self.assertEqual(parse_fragment(result).attrs['data-count'], '5')
        self.assertIn('<h1 id="dl-title">班级截止</h1>', result)
        self.assertIn('class="dl-nav" href="../"', result)
        self.assertIn('href="../assets/deadlines.css"', result)
        self.assertIn('src="../assets/deadlines.js"', result)
        script = homepage.split(board.THEME_START)[1].split(board.THEME_END)[0].strip()
        self.assertEqual(result.count(script), 1)
        self.assertNotIn('learning-map-title', result)
        self.assertNotIn('followLegacyBoardLink', result)

    def test_invalid_shared_theme_markers_keep_old_output(self):
        for markers in (board.THEME_START, board.THEME_END + board.THEME_START,
                        board.THEME_START * 2 + board.THEME_END):
            with self.subTest(markers=markers):
                self.template.write_text(markers, encoding='utf-8')
                run = self.cli(standalone=True)
                self.assertNotEqual(run.returncode, 0)
                self.assertIn('首页主题脚本标记', run.stderr)
                self.assertEqual(self.output.read_bytes(), OLD)

    def test_invalid_cli_input_keeps_old_output(self):
        valid_due = '2026-12-03T14:00:00+08:00'
        samples = [([BASE, BASE], '[1] (id=test) id:'), ([dict(BASE, title=' ')], '[0] (id=test) title:'),
                   ([{k: v for k, v in BASE.items() if k != 'dueDate'}], '[0] (id=test) dueDate:'),
                   ([dict(BASE, dueDate='2026-02-30T14:00+08:00')], '[0] (id=test) dueDate:'),
                   ([dict(BASE, dueDate='2026-12-03T14:00')], '[0] (id=test) dueDate:'),
                   ([dict(BASE, dueDate=valid_due, archivedOn='2026-12-02')], '[0] (id=test) archivedOn:'),
                   ([dict(BASE, link='javascript:alert(1)')], '[0] (id=test) link:')]
        for value, reason in samples:
            with self.subTest(reason=reason, value=value):
                self.data.write_text(json.dumps(value, ensure_ascii=False), encoding='utf-8')
                run = self.cli()
                self.assertNotEqual(run.returncode, 0)
                self.assertIn(reason, run.stderr)
                self.assertEqual(self.output.read_bytes(), OLD)
                self.assertEqual(list(self.root.glob('.deadlines-*.tmp')), [])
        self.data.write_bytes(b'\xff')
        self.assertNotEqual(self.cli().returncode, 0)
        self.assertEqual(self.output.read_bytes(), OLD)

    def test_missing_duplicate_and_reverse_markers_keep_old_output(self):
        for broken in ('no markers', board.START, board.END, board.START * 2 + board.END,
                       board.START + board.END * 2, board.END + board.START):
            with self.subTest(broken=broken):
                self.template.write_text(broken, encoding='utf-8')
                run = self.cli()
                self.assertNotEqual(run.returncode, 0)
                self.assertIn('模板标记', run.stderr)
                self.assertEqual(self.output.read_bytes(), OLD)

    def test_same_output_as_input_and_hardlink_are_rejected(self):
        for input_path in (self.data, self.template):
            before = input_path.read_bytes()
            run = self.cli(output=input_path)
            self.assertNotEqual(run.returncode, 0)
            self.assertIn('同一路径', run.stderr)
            self.assertEqual(input_path.read_bytes(), before)
        try:
            alias = self.root / 'alias.json'
            os.link(self.data, alias)
        except OSError as exc:
            self.skipTest(f'hardlink not supported by test filesystem: {exc}')
        run = self.cli(output=alias)
        self.assertNotEqual(run.returncode, 0)
        self.assertIn('同一路径', run.stderr)
        self.assertEqual(alias.read_bytes(), b'[]')
        self.assertEqual(self.data.read_bytes(), b'[]')

    def test_replace_failure_preserves_old_output_and_removes_temp(self):
        def fail_replace(source, target):
            self.assertEqual(source.parent, self.output.parent)
            self.assertEqual(target, self.output)
            self.assertIn(b'id="dl-static"', source.read_bytes())
            raise OSError('forced atomic replace failure')

        with patch.object(board.os, 'replace', side_effect=fail_replace), self.assertRaisesRegex(
            OSError, 'forced atomic replace failure'
        ):
            board.build(self.template, self.data, self.output)
        self.assertEqual(self.output.read_bytes(), OLD)
        self.assertEqual(list(self.root.glob('.deadlines-*.tmp')), [])


if __name__ == '__main__':
    unittest.main()
