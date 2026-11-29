(() => {
  'use strict';

  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;
  // Modern Asia/Shanghai civil time and the published ISO values use +08:00.
  const BEIJING_OFFSET = 8 * HOUR;
  const STORAGE_KEY = 'class-deadlines:completed:v1';
  const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
  const INTEGER = /^(?:0|[1-9][0-9]*)$/;
  const DATE = /^([0-9]{4})-[0-9]{2}-[0-9]{2}$/;
  const DUE = /^([0-9]{4}-[0-9]{2}-[0-9]{2})T(?:[01][0-9]|2[0-3]):[0-5][0-9](?::[0-5][0-9])?\+08:00$/;
  const WEEKDAYS = '日一二三四五六';

  function parseDay(value) {
    if (!DATE.test(value) || value.startsWith('0000')) return null;
    const date = new Date(Date.parse(value + 'T00:00:00Z'));
    return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value ? date : null;
  }

  function dateLike(value) {
    return /^(?:[0-9]{8}|(?:[0-9]{1,4}\s*[-‐‑–—/／.．]\s*){1,2}[0-9]{1,4}|(?:[0-9]{1,4}\s*年\s*)?[0-9]{1,2}\s*月\s*[0-9]{1,2}\s*[日号]?|[0-9]{4}[-/][0-9]*[-/][0-9]*(?:[Tt][0-9:+.Zz-]+)?)$/u.test(value.trim());
  }

  function classify(row) {
    const { dueDate, timeLabel = '截止', dateHint = '', archivedOn = '' } = row;
    const invalid = { kind: 'invalid' };
    if ((timeLabel !== '截止' && timeLabel !== '开考')
        || typeof dateHint !== 'string' || typeof archivedOn !== 'string') return invalid;
    if (dueDate !== null) {
      const m = typeof dueDate === 'string' && DUE.exec(dueDate);
      if (!m || !parseDay(m[1]) || dateHint || archivedOn) return invalid;
      const dueMs = Date.parse(dueDate);
      return Number.isFinite(dueMs) ? { kind: 'exact', day: m[1], dueMs, timeLabel } : invalid;
    }
    const hintDay = parseDay(dateHint) ? dateHint : '';
    if ((dateHint && !hintDay && dateLike(dateHint)) || (archivedOn && !parseDay(archivedOn))) return invalid;
    if (archivedOn) return { kind: 'manual', day: archivedOn, hintDay, dateHint };
    return hintDay ? { kind: 'dated', day: hintDay } : { kind: 'pending', dateHint };
  }

  function beijingClock(nowMs) {
    const shifted = nowMs + BEIJING_OFFSET;
    const iso = new Date(shifted).toISOString();
    return { day: iso.split('T')[0], nextMidnight: (Math.floor(shifted / DAY) + 1) * DAY - BEIJING_OFFSET };
  }

  function dayText(day, showYear) {
    const date = showYear ? day : day.slice(5);
    return date.replace(/-/g, '/') + '（周' + WEEKDAYS[parseDay(day).getUTCDay()] + '）';
  }

  function remainingText(delta) {
    let minutes = Math.floor(delta / MINUTE);
    if (minutes === 0) return '不到 1 分钟';
    const days = Math.floor(minutes / (24 * 60));
    minutes %= 24 * 60;
    const hours = Math.floor(minutes / 60);
    minutes %= 60;
    return '还剩 ' + [days && days + ' 天', hours && hours + ' 小时', minutes && minutes + ' 分钟']
      .filter(Boolean).join(' ');
  }

  function plan(rows, nowMs, completedIds = new Set()) {
    const { day: today } = beijingClock(nowMs);
    const current = [];
    const archive = [];
    const showYear = (day) => day.slice(0, 4) !== today.slice(0, 4);
    const pendingText = (day, hint) => day ? dayText(day, showYear(day)) + ' · 时间待定'
      : hint ? '时间待定 · ' + hint : '时间待定';

    for (const row of rows) {
      const timing = classify(row);
      const view = { id: row.id, index: row.index, ...timing, completed: false,
        absolute: '时间待定', accessibleTime: '', recent: '', urgent: '', remaining: '' };
      if (timing.kind === 'exact') {
        const { day, dueMs, timeLabel } = timing;
        const [hour, minute, second] = row.dueDate.slice(11, -6).split(':');
        const time = hour + ':' + minute + (second && second !== '00' ? ':' + second : '');
        view.absolute = dayText(day, showYear(day)) + ' ' + time + ' ' + timeLabel;
        const [year, month, date] = day.split('-');
        view.accessibleTime = '北京时间 ' + year + '年' + month + '月' + date + '日（周'
          + WEEKDAYS[parseDay(day).getUTCDay()] + '）' + time + ' ' + timeLabel;
        const delta = dueMs - nowMs;
        if (delta <= 0) {
          view.remaining = timeLabel === '开考' ? '已开考' : '已截止';
          archive.push(view);
          continue;
        }
        view.completed = completedIds.has(row.id);
        view.remaining = remainingText(delta);
        if (!view.completed) {
          if (delta < MINUTE) view.urgent = '即将' + timeLabel;
          else if (delta < DAY) view.urgent = '不足一天';
          else if (delta < 3 * DAY) view.urgent = '三天内';
        }
      } else if (timing.kind === 'manual') {
        view.absolute = pendingText(timing.hintDay, timing.dateHint);
        view.remaining = timing.day.replace(/-/g, '/') + ' 确认归档';
        archive.push(view);
        continue;
      } else {
        view.completed = completedIds.has(row.id);
        if (timing.kind === 'invalid') view.absolute = '时间待定 · 待核实';
        if (timing.kind === 'pending') view.absolute = pendingText('', timing.dateHint);
        if (timing.kind === 'dated') {
          view.absolute = pendingText(timing.day, '');
          if (timing.day < today) view.remaining = '日期已过 · 待核实';
        }
      }
      current.push(view);
    }

    const rank = { exact: 0, dated: 1, pending: 2, invalid: 2 };
    const compareDay = (a, b) => (a > b) - (a < b);
    current.sort((a, b) => a.completed - b.completed || rank[a.kind] - rank[b.kind]
      || (a.kind === 'exact' && b.kind === 'exact' ? a.dueMs - b.dueMs : 0)
      || (a.kind === 'dated' && b.kind === 'dated' ? compareDay(a.day, b.day) : 0)
      || a.index - b.index);
    archive.sort((a, b) => compareDay(b.day, a.day)
      || (a.kind === 'manual') - (b.kind === 'manual')
      || (a.kind === 'exact' && b.kind === 'exact' ? b.dueMs - a.dueMs : 0)
      || a.index - b.index);

    const first = current[0];
    if (first && !first.completed && first.kind === 'exact') {
      const count = current.filter((v) => !v.completed && v.dueMs === first.dueMs).length;
      first.recent = count === 1 ? '最近' : '最近（同刻共 ' + count + ' 项）';
    }
    const emptyText = !current.length ? '暂无待办'
      : current.every((v) => v.completed) ? '当前待办已全部标记完成' : '';
    return { current, archive, emptyText };
  }

  function nextWake(view, nowMs) {
    let wake = Math.min((Math.floor(nowMs / MINUTE) + 1) * MINUTE, beijingClock(nowMs).nextMidnight);
    const consider = (candidate) => { if (candidate > nowMs && candidate < wake) wake = candidate; };
    for (const { kind, dueMs, completed } of view.current) {
      if (kind !== 'exact' || dueMs <= nowMs) continue;
      consider(dueMs);
      if (!completed) {
        for (const threshold of [3 * DAY, DAY, MINUTE]) consider(dueMs - threshold + 1);
      }
      // A target at non-zero seconds changes its floored display off the wall-clock minute.
      if (dueMs % MINUTE !== 0) {
        const minutes = Math.floor((dueMs - nowMs) / MINUTE);
        if (minutes > 0) consider(dueMs - minutes * MINUTE + 1);
      }
    }
    return wake;
  }

  function decodeCompleted(raw, knownIds) {
    try {
      const parsed = JSON.parse(raw);
      return new Set(Array.isArray(parsed)
        ? parsed.filter((id) => typeof id === 'string' && knownIds.has(id)) : []);
    } catch {
      return new Set();
    }
  }

  function completionStore(getStorage, knownIds) {
    let storage;
    let ids = new Set();
    try {
      storage = getStorage();
      ids = decodeCompleted(storage.getItem(STORAGE_KEY), knownIds);
    } catch {
      storage = null;
    }
    return {
      ids,
      get persistent() { return Boolean(storage); },
      save() {
        if (storage) {
          try {
            storage.setItem(STORAGE_KEY, JSON.stringify([...ids]));
          } catch {
            storage = null;
          }
        }
        return Boolean(storage);
      },
    };
  }

  function validLink(href) {
    if (!href || /[\s\x00-\x1f\x7f-\x9f]/u.test(href)) return false;
    const authority = /^https?:\/\/([^/?#]+)/i.exec(href);
    if (!authority || /[@\\]/.test(authority[1])) return false;
    try {
      const url = new URL(href);
      return Boolean(url.hostname && !url.username && !url.password);
    } catch {
      return false;
    }
  }

  function readBoard(board) {
    const source = board.querySelector('#dl-static');
    const list = source && source.querySelector('#dl-static-list.dl-list');
    const count = source && source.getAttribute('data-count');
    const nodes = list && Array.from(list.children);
    if (count === null || !INTEGER.test(count) || !list || list.tagName !== 'UL' || Number(count) !== nodes.length) {
      throw new Error('Invalid deadlines count or list');
    }
    const ids = new Set();
    const indexes = new Set();
    const rows = nodes.map((node) => {
      const { id, index, due, dateHint, timeLabel, archivedOn } = node.dataset;
      const [item, when, how] = node.children;
      const title = item && item.querySelector('h3.dl-item-title');
      const absolute = when && when.querySelector('time.dl-absolute, span.dl-absolute');
      if (!node.matches('li.dl-row') || !id || !ID.test(id) || ids.has(id)
          || !INTEGER.test(index) || Number(index) >= nodes.length || indexes.has(index)
          || node.children.length !== 3 || !title || !title.textContent.trim() || !absolute
          || !item.matches('.dl-item') || !item.querySelector('.dl-category')
          || !when.matches('.dl-when') || !how.matches('.dl-how')) {
        throw new Error('Invalid deadlines row structure');
      }
      ids.add(id);
      indexes.add(index);
      // The published time's machine-readable text and data attribute should attest the same value.
      const dueDate = due === '' && absolute.tagName === 'SPAN' ? null
        : due && absolute.tagName === 'TIME' && absolute.getAttribute('datetime') === due ? due : undefined;
      return { id, index: Number(index), dueDate, dateHint, timeLabel, archivedOn,
        node, item, when, how, title: title.textContent.trim(), absolute,
        timingPresent: due !== undefined || dateHint !== undefined || timeLabel !== undefined || archivedOn !== undefined };
    });
    if (rows.length && !rows.some((row) => row.timingPresent)) throw new Error('Missing deadlines metadata');
    return { source, list, rows, ids };
  }

  function setText(node, value) {
    if (node.textContent !== value) node.textContent = value;
  }

  function setHidden(node, hidden) {
    if (node.hidden !== hidden) node.hidden = hidden;
  }

  // Leave the longest already-ordered subsequence of nodes attached, even when a row returns from the end.
  function orderRows(list, desired) {
    const oldPositions = new Map(Array.from(list.children, (node, i) => [node, i]));
    const tails = [];
    const previous = [];
    desired.forEach((node, i) => {
      if (!oldPositions.has(node)) return;
      let low = 0;
      let high = tails.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (oldPositions.get(desired[tails[mid]]) < oldPositions.get(node)) low = mid + 1;
        else high = mid;
      }
      previous[i] = tails[low - 1];
      tails[low] = i;
    });
    const stable = new Set();
    for (let i = tails[tails.length - 1]; i !== undefined; i = previous[i]) stable.add(i);
    let before = null;
    for (let i = desired.length - 1; i >= 0; i -= 1) {
      const node = desired[i];
      if (!stable.has(i) && (node.parentNode !== list || node.nextSibling !== before)) list.insertBefore(node, before);
      before = node;
    }
  }

  function fallback(board, win) {
    try {
      if (typeof win.deadlinesFallback === 'function') {
        win.deadlinesFallback();
        return;
      }
    } catch { /* the inline fallback may itself not have finished initialization */ }
    const message = '实时状态加载失败，以下为已发布清单';
    const feedback = board.querySelector('#dl-feedback');
    const banner = board.querySelector('#dl-failure');
    if (feedback) {
      if (banner) feedback.classList.add('dl-sr-only');
      setText(feedback, message);
    }
    if (banner) {
      banner.hidden = false;
      const retry = banner.querySelector('button#dl-retry');
      if (retry) retry.addEventListener('click', () => win.location.reload(), { once: true });
    }
  }

  function enhance(board, win) {
    if (board.dataset.state === 'ready') return;
    const doc = board.ownerDocument;
    let timer = null;
    let stopped = false;
    let undo = () => {};
    function cancelTimer() {
      if (timer !== null) win.clearTimeout(timer);
      timer = null;
    }
    function fail() {
      if (stopped) return;
      stopped = true;
      cancelTimer();
      doc.removeEventListener('visibilitychange', onVisibility);
      win.removeEventListener('pageshow', onPageShow);
      try { undo(); } catch { /* still expose the independent retry control */ }
      delete board.dataset.state;
      fallback(board, win);
    }
    let render;
    function refresh() {
      cancelTimer();
      if (stopped) return false;
      try {
        const now = Date.now();
        const view = render(now);
        if (doc.visibilityState === 'visible') {
          timer = win.setTimeout(refresh, Math.max(1, nextWake(view, now) - Date.now()));
        }
        return true;
      } catch {
        fail();
        return false;
      }
    }
    function onVisibility() {
      if (doc.visibilityState === 'visible') refresh();
      else cancelTimer();
    }
    function onPageShow() { refresh(); }

    try {
      const { source, list, rows, ids } = readBoard(board);
      const feedback = board.querySelector('#dl-feedback[role="status"]');
      if (!feedback) throw new Error('Missing deadlines feedback');
      const store = completionStore(() => win.localStorage, ids);
      const element = (tag, className, text) => {
        const el = doc.createElement(tag);
        if (className) el.className = className;
        if (text) setText(el, text);
        return el;
      };
      const enhanced = element('div', 'dl-enhanced');
      enhanced.id = 'dl-enhanced';
      enhanced.hidden = true;
      const completion = element('p', 'dl-completion', '仅此浏览器，不代表已提交');
      const empty = element('p', 'dl-empty');
      const current = element('ul', 'dl-list');
      const archive = element('details', 'dl-archive');
      const summary = element('summary');
      const historical = element('ul', 'dl-list');
      archive.append(summary, historical);
      enhanced.append(completion, empty, current);
      const staticChildren = Array.from(list.childNodes);
      const sourceHidden = source.hidden;
      const restores = [];
      const elements = new Map();
      undo = () => {
        enhanced.hidden = true;
        try {
          for (const restore of restores) restore();
        } finally {
          list.replaceChildren(...staticChildren);
          source.hidden = sourceHidden;
          enhanced.remove();
        }
      };

      for (const row of rows) {
        const { node, title, item, when, how, absolute } = row;
        const absoluteChildren = Array.from(absolute.childNodes);
        const originalLabel = absolute.getAttribute('aria-label');
        const originalWhen = Array.from(when.childNodes);
        const originalHow = Array.from(how.childNodes);
        const originalClass = node.getAttribute('class');
        const note = how.querySelector('details.dl-note');
        const originallyOpen = note && note.open;
        const existingBadges = item.querySelector('.dl-badges');
        const badges = existingBadges || element('span', 'dl-badges');
        const recent = element('span', 'dl-recent');
        const urgent = element('span', 'dl-urgent');
        const remaining = element('span', 'dl-remaining');
        const check = element('label', 'dl-check');
        const checkText = element('span');
        const input = element('input');
        input.type = 'checkbox';
        check.append(input, checkText);
        const link = how.querySelector('a.dl-link');
        const invalidLink = link && !validLink(link.getAttribute('href'));
        const needsMethod = invalidLink && !how.querySelector('.dl-method')?.textContent.trim();
        const method = needsMethod ? element('p', 'dl-method', '办理方式待确认') : null;
        const replacement = element('span', 'dl-absolute');
        restores.push(() => {
          if (!existingBadges) badges.remove();
          recent.remove();
          urgent.remove();
          absolute.replaceChildren(...absoluteChildren);
          if (originalLabel === null) absolute.removeAttribute('aria-label');
          else absolute.setAttribute('aria-label', originalLabel);
          when.replaceChildren(...originalWhen);
          how.replaceChildren(...originalHow);
          node.setAttribute('class', originalClass);
          if (note) note.open = originallyOpen;
        });
        elements.set(row.id, { ...row, note, badges, existingBadges, recent, urgent, remaining,
          check, checkText, input, link, invalidLink, method, replacement });
        input.addEventListener('change', () => {
          if (stopped || input.checked === store.ids.has(row.id)) return;
          const checked = input.checked;
          try {
            if (checked) {
              store.ids.add(row.id);
              if (note) note.open = false;
            } else store.ids.delete(row.id);
            if (refresh()) {
              const saved = store.save();
              setText(feedback, title + (checked ? '：已完成' : '：已取消完成标记') + (saved ? '' : '（仅本次有效）'));
            }
          } catch { fail(); }
        });
      }

      let initialized = false;
      render = (now) => {
        const view = plan(rows, now, store.ids);
        const active = doc.activeElement;
        const archiveFromCurrent = active && current.contains(active)
          && view.archive.some(({ id }) => elements.get(id).node.contains(active));
        if (!initialized) {
          source.after(enhanced);
          for (const el of elements.values()) {
            const { item, when, badges, existingBadges, recent, urgent, remaining, method, link, invalidLink } = el;
            if (!existingBadges) item.append(badges);
            badges.append(recent, urgent);
            when.append(remaining);
            if (invalidLink) {
              if (method) link.replaceWith(method);
              else link.remove();
            }
          }
          initialized = true;
        }
        const updateRow = (v, isCurrent) => {
          const el = elements.get(v.id);
          const field = v.kind === 'invalid' ? el.replacement : el.absolute;
          if (field !== el.absolute && el.absolute.parentNode) el.absolute.replaceWith(field);
          setText(field, v.absolute);
          if (v.accessibleTime && field.getAttribute('aria-label') !== v.accessibleTime) {
            field.setAttribute('aria-label', v.accessibleTime);
          }
          setText(el.recent, v.recent);
          setText(el.urgent, v.urgent);
          setText(el.remaining, v.remaining);
          setHidden(el.recent, !v.recent);
          setHidden(el.urgent, !v.urgent);
          setHidden(el.remaining, !v.remaining);
          el.node.classList.toggle('dl-completed', v.completed);
          if (isCurrent) {
            if (!el.check.parentNode) el.how.append(el.check);
            if (el.input.checked !== v.completed) el.input.checked = v.completed;
            const label = v.completed ? '已完成' : '我已完成';
            setText(el.checkText, label);
            const name = label + '：' + el.title;
            if (el.input.getAttribute('aria-label') !== name) el.input.setAttribute('aria-label', name);
          } else if (el.check.parentNode) el.check.remove();
          return el.node;
        };
        const currentRows = view.current.map((v) => updateRow(v, true));
        const archiveRows = view.archive.map((v) => updateRow(v, false));
        orderRows(current, currentRows);
        orderRows(historical, archiveRows);
        setText(empty, view.emptyText);
        setHidden(empty, !view.emptyText);
        setHidden(completion, !currentRows.length);
        setHidden(current, !currentRows.length);
        setText(summary, '已归档（' + archiveRows.length + '）');
        if (archiveRows.length && !archive.parentNode) enhanced.append(archive);
        else if (!archiveRows.length && archive.parentNode) archive.remove();
        setHidden(source, true);
        setHidden(enhanced, false);
        if (archiveFromCurrent && (!active.isConnected || !archive.open)) summary.focus({ preventScroll: true });
        else if (active?.isConnected && enhanced.contains(active) && doc.activeElement !== active) {
          active.focus({ preventScroll: true });
        }
        return view;
      };
      if (!refresh()) return;
      doc.addEventListener('visibilitychange', onVisibility);
      win.addEventListener('pageshow', onPageShow);
      if (!store.persistent) setText(feedback, '完成标记仅本次有效');
      board.dataset.state = 'ready';
    } catch { fail(); }
  }

  const core = { plan, nextWake, completionStore, decodeCompleted, validLink, readBoard, beijingClock, STORAGE_KEY };
  if (typeof window !== 'undefined') window.DeadlinesCore = core;
  if (typeof module === 'object' && module.exports) {
    module.exports = core;
  } else if (typeof document !== 'undefined' && document.documentElement?.dataset?.folio !== 'live') {
    // The folio owns its enhancement. Other boards retain the original renderer.
    const board = document.querySelector('section#deadlines');
    if (board) enhance(board, window);
  }
})();
