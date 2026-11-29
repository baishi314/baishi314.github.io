#!/usr/bin/env python3
"""Validate deadline data and render static HTML (standard library only)."""

import argparse
import json
import os
import re
import sys
import tempfile
from datetime import date, datetime, timedelta, timezone
from html import escape
from pathlib import Path
from unicodedata import category as unicode_category
from urllib.parse import unquote, urlsplit


START = "<!-- DEADLINES:START -->"
END = "<!-- DEADLINES:END -->"
THEME_START = "<!-- DEADLINES:THEME:START -->"
THEME_END = "<!-- DEADLINES:THEME:END -->"
STANDALONE = """<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>班级截止 · baishi314</title>
  <meta name="description" content="班级截止日期、考试安排与公开办理说明。">
  <link rel="stylesheet" href="../assets/deadlines.css">
</head>
<body class="dl-page">
<nav class="dl-top" aria-label="页面导航">
  <div class="dl-wrap nav-links">
    <a class="dl-nav" href="../">← 返回首页</a>
    <button id="themeBtn" type="button" hidden>明暗：系统</button>
  </div>
</nav>
<main class="dl-wrap">
  <section id="deadlines" aria-labelledby="dl-title">
    <div class="dl-head">
      <h1 id="dl-title">班级截止</h1>
      <span>北京时间</span>
    </div>
    <div id="dl-failure" hidden>
      <p>实时状态加载失败，以下为已发布清单</p>
      <button id="dl-retry" type="button">重新载入</button>
    </div>
    <p id="dl-feedback" class="dl-feedback" role="status"></p>
    {start}
    <p>已发布清单由站点构建时生成。</p>
    {end}
  </section>
</main>
{theme}
<script>
  (() => {
    const board = document.getElementById('deadlines');
    const fallback = document.getElementById('dl-failure');
    const feedback = document.getElementById('dl-feedback');
    window.deadlinesFallback = () => {
      if (!fallback.hidden) return;
      fallback.hidden = false;
      feedback.classList.add('dl-sr-only');
      feedback.textContent = fallback.firstElementChild.textContent;
    };
    document.getElementById('dl-retry').addEventListener('click', () => location.reload());
    document.addEventListener('error', event => {
      if (event.target && event.target.id === 'dl-script') window.deadlinesFallback();
    }, true);
    window.addEventListener('load', () => {
      if (board.dataset.state !== 'ready') window.deadlinesFallback();
    }, {once: true});
  })();
</script>
<script id="dl-script" src="../assets/deadlines.js" defer></script>
</body>
</html>
"""
BEIJING = timezone(timedelta(hours=8))
WEEKDAYS = "一二三四五六日"
ID = re.compile(r"[a-z0-9][a-z0-9-]{0,63}")
DATE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
# Validate clock ranges explicitly: newer datetime parsers may normalize 24:00.
DUE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T(?:[01][0-9]|2[0-3]):[0-5][0-9](?::[0-5][0-9])?\+08:00")
# Date-shaped standalone inputs must use the canonical form. Leave prose alone.
DATE_LIKE = re.compile(
    r"[0-9]{8}|(?:[0-9]{1,4}\s*[-‐‑–—/／.．]\s*){1,2}[0-9]{1,4}"
    r"|(?:[0-9]{1,4}\s*年\s*)?[0-9]{1,2}\s*月\s*[0-9]{1,2}\s*[日号]?"
    r"|[0-9]{4}[-/][0-9]*[-/][0-9]*(?:[Tt][0-9:+.Zz-]+)?"
)
REQUIRED = ("id", "title", "category", "dueDate")
FIELDS = frozenset(REQUIRED + ("timeLabel", "dateHint", "archivedOn", "method", "link", "linkLabel", "note"))


class BuildError(ValueError):
    """A validation failure that should be reported without a traceback."""


class ObjectPairs:
    """Distinguish JSON objects from arrays without throwing away duplicate keys."""

    def __init__(self, pairs):
        self.pairs = pairs


def _non_json_constant(value):
    raise BuildError(f"JSON 语法错误：{value} 不是 JSON 值")


def _text(value, fail, field, *, exact=False):
    if not isinstance(value, str) or not value.strip():
        fail(field, "应为非空文本")
    if '\x00' in value or any('\ud800' <= char <= '\udfff' for char in value):
        fail(field, "含无效纯文本字符")
    return value if exact else value.strip()


def _calendar_date(value, fail, field):
    if not DATE.fullmatch(value):
        fail(field, "应使用 YYYY-MM-DD")
    try:
        return date.fromisoformat(value)
    except ValueError:
        fail(field, "不是有效日历日期")


def _url(value, fail):
    if any(c.isspace() or unicode_category(c) == "Cc" for c in value):
        fail("link", "网址含空白或控制字符")
    try:
        parts = urlsplit(value)
        host = parts.hostname
        _ = parts.port  # Validate an explicit port's syntax and range.
        decoded_host = unquote(host, errors="strict") if host else ""
    except ValueError:
        fail("link", "网址的主机或端口格式无效")
    if parts.scheme not in ("http", "https") or not decoded_host:
        fail("link", "应为带主机的绝对 HTTP(S) 网址")
    if "@" in parts.netloc or "\\" in parts.netloc:
        fail("link", "网址的主机部分含凭据或反斜杠")
    bracketed = parts.netloc.startswith("[")
    if bracketed and not re.fullmatch(r"\[[^\]]+\](?::[0-9]*)?", parts.netloc):
        fail("link", "方括号主机格式无效")
    disallowed = "#<>^|/\\?@[]" + ("" if bracketed else ":%")
    if any(c in disallowed or c.isspace() or unicode_category(c) == "Cc" for c in decoded_host):
        fail("link", "网址的主机含无效字符")
    return value


def read_rows(raw, *, beijing_today=None):
    """Parse and validate UTF-8 JSON text; inject a Beijing date in tests only."""
    try:
        data = json.loads(raw, object_pairs_hook=ObjectPairs, parse_constant=_non_json_constant)
    except json.JSONDecodeError as exc:
        raise BuildError(f"JSON 语法错误（第 {exc.lineno} 行第 {exc.colno} 列）：{exc.msg}") from exc
    if not isinstance(data, list):
        raise BuildError("JSON 顶层应为数组")
    if beijing_today is None:
        beijing_today = datetime.now(BEIJING).date()

    ids = set()
    rows = []
    for index, item in enumerate(data):
        usable_id = next((v for k, v in item.pairs if k == "id" and isinstance(v, str)
                          and ID.fullmatch(v)), None) if isinstance(item, ObjectPairs) else None
        where = f"[{index}]" + (f" (id={usable_id})" if usable_id else "")

        def fail(field, reason):
            raise BuildError(f"{where} {field}: {reason}")

        if not isinstance(item, ObjectPairs):
            fail("事项", "应为对象")
        row = {}
        for key, value in item.pairs:
            if key in row:
                fail(repr(key), "重复字段")
            if key not in FIELDS:
                fail(repr(key), "未知字段")
            row[key] = value
        for field in REQUIRED:
            if field not in row:
                fail(field, "缺少必填字段")

        row_id = _text(row["id"], fail, "id", exact=True)
        if not ID.fullmatch(row_id):
            fail("id", "应为 1–64 位小写 ASCII 字母、数字或连字符，首位须为字母或数字")
        if row_id in ids:
            fail("id", "ID 重复")
        ids.add(row_id)
        for field in ("title", "category", "method", "note", "linkLabel"):
            if field in row:
                row[field] = _text(row[field], fail, field)
        if "timeLabel" in row and row["timeLabel"] not in ("截止", "开考"):
            fail("timeLabel", "仅接受「截止」或「开考」")
        row.setdefault("timeLabel", "截止")

        if row["dueDate"] is not None:
            due = _text(row["dueDate"], fail, "dueDate", exact=True)
            if not DUE.fullmatch(due):
                fail("dueDate", "应使用 YYYY-MM-DDTHH:mm[:ss]+08:00 或 null")
            try:
                date.fromisoformat(due[:10])
            except ValueError:
                fail("dueDate", "不是有效日历日期")
            for field in ("dateHint", "archivedOn"):
                if field in row:
                    fail(field, "仅 dueDate 为 null 时可填写")
        if "dateHint" in row:
            hint = _text(row["dateHint"], fail, "dateHint")
            if DATE.fullmatch(hint):
                if hint != row["dateHint"]:
                    fail("dateHint", "日期应精确使用 YYYY-MM-DD，不带首尾空白")
                _calendar_date(hint, fail, "dateHint")
            elif DATE_LIKE.fullmatch(hint):
                fail("dateHint", "日期应使用 YYYY-MM-DD；原通知线索可保留为文字")
            row["dateHint"] = hint
        if "archivedOn" in row:
            archived = _text(row["archivedOn"], fail, "archivedOn", exact=True)
            if _calendar_date(archived, fail, "archivedOn") > beijing_today:
                fail("archivedOn", "确认日不得晚于北京今天")
        if "link" in row:
            row["link"] = _url(_text(row["link"], fail, "link", exact=True), fail)
        elif "linkLabel" in row:
            fail("linkLabel", "仅有 link 时可填写")
        rows.append(row)
    return rows


def _html(value):
    return escape(value, quote=True)


def _day_display(day):
    return f"{day.year:04d}/{day.month:02d}/{day.day:02d}（周{WEEKDAYS[day.weekday()]}）"


def _absolute(row):
    due = row["dueDate"]
    if due is not None:
        when = datetime.fromisoformat(due)
        clock = f"{when.hour:02d}:{when.minute:02d}"
        if when.second:
            clock += f":{when.second:02d}"
        day = _day_display(when.date())
        action = row["timeLabel"]
        spoken = f"北京时间 {when.year:04d}年{when.month:02d}月{when.day:02d}日（周{WEEKDAYS[when.weekday()]}）{clock} {action}"
        return (f'<time class="dl-absolute" datetime="{_html(due)}" aria-label="{_html(spoken)}">'
                f'{_html(f"{day}{clock} {action}")}</time>')
    hint = row.get("dateHint", "")
    if DATE.fullmatch(hint):
        text = f"{_day_display(date.fromisoformat(hint))} · 时间待定"
    else:
        text = "时间待定" + (f" · {hint}" if hint else "")
    if "archivedOn" in row:
        text += f' · {row["archivedOn"].replace("-", "/")} 确认归档'
    return f'<span class="dl-absolute">{_html(text)}</span>'


def _row_html(row, index):
    values = {
        "id": row["id"], "index": str(index), "due": row["dueDate"] or "",
        "date-hint": row.get("dateHint", ""), "time-label": row["timeLabel"],
        "archived-on": row.get("archivedOn", ""),
    }
    attributes = " ".join(f'data-{name}="{_html(value)}"' for name, value in values.items())
    lines = [
        f'    <li class="dl-row" {attributes}>',
        '      <div class="dl-item">',
        f'        <h3 class="dl-item-title">{_html(row["title"])}</h3>',
        f'        <span class="dl-category">{_html(row["category"])}</span>',
        '        <span class="dl-badges"></span>',
        '      </div>',
        f'      <div class="dl-when">{_absolute(row)}</div>',
        '      <div class="dl-how">',
    ]
    if "method" in row or "link" not in row:
        lines.append(f'        <p class="dl-method">{_html(row.get("method", "办理方式待确认"))}</p>')
    if "link" in row:
        label = row.get("linkLabel", "去办理")
        lines.append(
            f'        <a class="dl-link" href="{_html(row["link"])}" target="_blank" rel="noopener noreferrer"'
            f' aria-label="{_html(label + "（新窗口打开）")}">{_html(label)} <span aria-hidden="true">↗</span></a>'
        )
    if "note" in row:
        lines.append(f'        <details class="dl-note"><summary>补充说明</summary><p>{_html(row["note"])}</p></details>')
    lines.extend(('      </div>', '    </li>'))
    return lines


def render(template, rows):
    if template.count(START) != 1 or template.count(END) != 1:
        raise BuildError(f"模板标记 {START} 和 {END} 必须各出现一次")
    prefix, remainder = template.split(START, 1)
    if END in prefix:
        raise BuildError("模板标记顺序错误：START 应在 END 之前")
    old, suffix = remainder.split(END, 1)
    newline = "\r\n" if "\r\n" in old or ("\n" not in old and "\r\n" in template) else "\n"
    # Preserve indentation of the marker's line and all bytes outside the marker pair.
    end_indent = old.rsplit("\n", 1)[-1] if "\n" in old else ""
    if end_indent.strip(" \t"):
        end_indent = ""
    lines = [
        f'<div id="dl-static" data-count="{len(rows)}">',
        '  <p class="dl-static-heading">已发布清单，未按当前时间分组</p>',
        '  <p class="dl-static-hint">北京时间，以原通知为准</p>',
        '  <ul id="dl-static-list" class="dl-list">',
    ]
    for index, row in enumerate(rows):
        lines.extend(_row_html(row, index))
    lines.append('  </ul>')
    if not rows:
        lines.append('  <p class="dl-static-empty">本次发布未收录事项</p>')
    lines.append('</div>')
    return prefix + START + newline + newline.join(end_indent + line for line in lines) + newline + end_indent + END + suffix


def _check_output(output, *inputs):
    for source in inputs:
        if output.resolve() == source.resolve() or (output.exists() and output.samefile(source)):
            raise BuildError(f"输出与输入是同一路径：{source}")


def _write_atomic(output, result):
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(prefix=".deadlines-", suffix=".tmp", dir=output.parent,
                                         mode="wb", delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(result)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, output)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def standalone_template(home):
    # The homepage and board share only the original theme control, not their markup.
    if home.count(THEME_START) != 1 or home.count(THEME_END) != 1:
        raise BuildError("首页主题脚本标记必须各出现一次")
    before, block = home.split(THEME_START, 1)
    if THEME_END in before:
        raise BuildError("首页主题脚本标记顺序错误")
    theme, _ = block.split(THEME_END, 1)
    return STANDALONE.replace("{start}", START).replace("{end}", END).replace("{theme}", theme.strip(), 1)


def build(template, data, output, *, standalone=False):
    _check_output(output, template, data)
    source = template.read_bytes().decode("utf-8")
    if standalone:
        source = standalone_template(source)
    rows = read_rows(data.read_bytes().decode("utf-8"))
    result = render(source, rows).encode("utf-8")
    _write_atomic(output, result)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("template", "data", "output"):
        parser.add_argument(f"--{name}", type=Path, required=True)
    parser.add_argument("--standalone", action="store_true", help="build the separate deadlines page")
    args = parser.parse_args(argv)
    try:
        build(args.template, args.data, args.output, standalone=args.standalone)
    except (ValueError, OSError, RuntimeError) as exc:
        print(f"截止看板生成失败：{exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
