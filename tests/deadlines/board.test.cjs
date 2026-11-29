'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fixture = require('./fixture.json');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const core = require('../../assets/deadlines.js');
const { plan, nextWake, decodeCompleted, completionStore, validLink, STORAGE_KEY } = core;

const T = Date.parse('2026-12-03T12:00:00+08:00');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const rows = fixture.map((row, index) => ({ ...row, index }));
const row = (id, dueDate, fields = {}) => ({ id, index: 0, dueDate, ...fields });
const ids = (list) => list.map((item) => item.id);
const recentIds = (view) => ids(view.current.filter((item) => item.recent));
const wake = (input, now, done) => nextWake(plan(input, now, done), now);

function memoryStorage(initial) {
  const values = new Map(initial);
  const writes = [];
  return {
    values,
    writes,
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { writes.push([key, value]); values.set(key, value); },
  };
}

const known = new Set(ids(rows));

test('live folio exposes the shared core before any legacy DOM work; other pages keep their bootstrap', () => {
  const script = readFileSync(require.resolve('../../assets/deadlines.js'), 'utf8');
  const live = { window: {}, document: { documentElement: { dataset: { folio: 'live' } },
    querySelector() { assert.fail('the core must leave the live folio DOM alone'); } } };
  runInNewContext(script, live);
  const api = live.window.DeadlinesCore;
  for (const name of ['plan', 'nextWake', 'completionStore', 'decodeCompleted', 'validLink', 'readBoard', 'beijingClock']) {
    assert.equal(typeof api[name], 'function', name);
    assert.equal(typeof core[name], 'function', name);
  }
  assert.equal(api.STORAGE_KEY, STORAGE_KEY);
  assert.equal(api.beijingClock(T).day, '2026-12-03');
  assert.equal(api.plan(rows, T).current[0].recent, plan(rows, T).current[0].recent);

  for (const documentElement of [undefined, {}, { dataset: {} }]) {
    const calls = [];
    const legacy = { window: {}, document: { documentElement,
      querySelector(selector) { calls.push(selector); return null; } } };
    runInNewContext(script, legacy);
    assert.equal(typeof legacy.window.DeadlinesCore.readBoard, 'function');
    assert.deepEqual(calls, ['section#deadlines']);
  }
});

test('T: fixture orders all four current rows and retains the seconds and action of the archive', () => {
  const view = plan(rows, T);
  assert.deepEqual(ids(view.current), ['a', 'b', 'c', 'd']);
  assert.deepEqual(ids(view.archive), ['e']);
  assert.deepEqual(recentIds(view), ['a']);
  assert.equal(view.current[0].recent, '最近（同刻共 2 项）');
  const [a, b, c, d] = view.current;
  assert.deepEqual([a.absolute, a.urgent, a.remaining], ['12/03（周四） 14:00 截止', '不足一天', '还剩 2 小时']);
  assert.deepEqual([b.absolute, b.urgent, b.remaining], ['12/03（周四） 14:00 开考', '不足一天', '还剩 2 小时']);
  assert.deepEqual([c.timeLabel, c.urgent, c.remaining], ['截止', '', '还剩 3 天']);
  assert.deepEqual([d.absolute, d.urgent, d.remaining], ['12/02（周三） · 时间待定', '', '日期已过 · 待核实']);
  assert.equal(d.dueMs, undefined);
  assert.equal(view.archive[0].absolute, '12/03（周四） 11:59:59 截止');
  assert.equal(view.archive[0].accessibleTime, '北京时间 2026年12月03日（周四）11:59:59 截止');
  assert.equal(view.archive[0].remaining, '已截止');
  assert.equal(view.emptyText, '');
  assert.equal(new Set([...ids(view.current), ...ids(view.archive)]).size, 5);
});

test('T: check A, refresh from storage, undo, and archive checked A together with B at T + 2h', () => {
  const storage = memoryStorage();
  const first = completionStore(() => storage, known);
  first.ids.add('a');
  assert.equal(first.save(), true);
  for (const done of [first.ids, completionStore(() => storage, known).ids]) {
    const view = plan(rows, T, done);
    assert.deepEqual(ids(view.current), ['b', 'c', 'd', 'a']);
    assert.deepEqual(recentIds(view), ['b']);
    assert.equal(view.current[0].recent, '最近');
    assert.deepEqual([view.current[3].completed, view.current[3].urgent, view.current[3].remaining],
      [true, '', '还剩 2 小时']);
  }
  const restored = completionStore(() => storage, known);
  restored.ids.delete('a');
  restored.save();
  assert.deepEqual(ids(plan(rows, T, completionStore(() => storage, known).ids).current), ['a', 'b', 'c', 'd']);
  restored.ids.add('a');
  assert.deepEqual(ids(plan(rows, T + 2 * HOUR - 1, restored.ids).current), ['b', 'c', 'd', 'a']);
  const at = plan(rows, T + 2 * HOUR, restored.ids);
  assert.deepEqual(ids(at.current), ['c', 'd']);
  assert.deepEqual(recentIds(at), ['c']);
  assert.equal(at.current[0].recent, '最近');
  assert.equal(at.current[0].urgent, '三天内');
  assert.equal(at.current[0].remaining, '还剩 2 天 22 小时');
  assert.deepEqual(ids(at.archive), ['a', 'b', 'e']);
  assert.deepEqual(at.archive.map((v) => v.remaining), ['已截止', '已开考', '已截止']);
  assert.ok(at.archive.every((v) => !v.completed && !v.urgent && !v.recent));
  assert.ok(restored.ids.has('a'));
});

test('strict urgent and on-time thresholds use integer millisecond differences, not rounded labels', () => {
  const single = row('target', '2026-12-03T12:00:00+08:00');
  const cases = [
    [14 * DAY, '', '还剩 14 天'],
    [72 * HOUR, '', '还剩 3 天'],
    [72 * HOUR - 1, '三天内', '还剩 2 天 23 小时 59 分钟'],
    [24 * HOUR, '三天内', '还剩 1 天'],
    [24 * HOUR - 1, '不足一天', '还剩 23 小时 59 分钟'],
    [60_000, '不足一天', '还剩 1 分钟'],
    [59_999, '即将截止', '不到 1 分钟'],
    [59_000, '即将截止', '不到 1 分钟'],
    [1, '即将截止', '不到 1 分钟'],
  ];
  for (const [delta, urgent, remaining] of cases) {
    const v = plan([single], T - delta);
    assert.equal(v.archive.length, 0, 'Δ = ' + delta);
    assert.equal(v.current[0].recent, '最近', 'Δ = ' + delta);
    assert.deepEqual([v.current[0].urgent, v.current[0].remaining], [urgent, remaining], 'Δ = ' + delta);
  }
  for (const wall of [T, T + 1]) {
    const v = plan([single], wall);
    assert.deepEqual(ids(v.current), []);
    assert.equal(v.archive[0].remaining, '已截止');
  }
  const exam = [{ ...single, timeLabel: '开考' }];
  assert.equal(plan(exam, T - 1).current[0].urgent, '即将开考');
  assert.equal(plan(exam, T).archive[0].remaining, '已开考');
  const done = plan(exam, T - 1, new Set(['target'])).current[0];
  assert.deepEqual([done.urgent, done.recent, done.remaining], ['', '', '不到 1 分钟']);
});

test('archive groups by Beijing day, then exact descending and manual confirmations in source order', () => {
  const history = [
    row('manual', null, { dateHint: '2026-12-01', archivedOn: '2026-12-03', index: 5 }),
    row('older', null, { archivedOn: '2026-12-02', index: 6 }),
  ];
  const view = plan([...history, ...rows], T, new Set(['manual']));
  assert.deepEqual(ids(view.archive), ['e', 'manual', 'older']);
  assert.equal(view.archive[1].absolute, '12/01（周二） · 时间待定');
  assert.equal(view.archive[1].remaining, '2026/12/03 确认归档');
  assert.equal(view.archive[1].dueMs, undefined);
  assert.equal(view.archive[1].completed, false);
  assert.equal(view.archive[2].absolute, '时间待定');
  assert.equal(view.archive[2].remaining, '2026/12/02 确认归档');
  const extra = [
    row('same-manual', null, { archivedOn: '2026-12-03', index: 9 }),
    row('exact-old', '2026-12-02T23:30:00+08:00', { index: 8 }),
    row('exact-early', '2026-12-03T00:30:00+08:00', { index: 7 }),
  ];
  assert.deepEqual(ids(plan([...extra, ...history, ...rows], T).archive),
    ['e', 'exact-early', 'manual', 'same-manual', 'exact-old', 'older']);
});

test('pending dates and year boundaries are Beijing civil dates even in a New York process', () => {
  const prevTZ = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    assert.equal(new Date(T).getDate(), 2);
    assert.equal(new Date(T).getHours(), 23);
    const pending = [
      row('clue', null, { dateHint: '另行通知', index: 0 }),
      row('today', null, { dateHint: '2026-12-03', index: 1 }),
      row('yesterday', null, { dateHint: '2026-12-02', index: 2 }),
    ];
    const atMidnight = Date.parse('2026-12-04T00:00:00+08:00');
    const early = plan(pending, T);
    assert.deepEqual(ids(early.current), ['yesterday', 'today', 'clue']);
    assert.deepEqual(early.current.map((v) => v.absolute),
      ['12/02（周三） · 时间待定', '12/03（周四） · 时间待定', '时间待定 · 另行通知']);
    assert.deepEqual(early.current.map((v) => v.remaining), ['日期已过 · 待核实', '', '']);
    assert.equal(plan(pending, atMidnight - 1).current[1].remaining, '');
    const late = plan(pending, atMidnight);
    assert.deepEqual(ids(late.current), ['yesterday', 'today', 'clue']);
    assert.deepEqual(late.current.map((v) => v.remaining), ['日期已过 · 待核实', '日期已过 · 待核实', '']);
    for (const v of [early, late]) {
      assert.deepEqual(recentIds(v), []);
      assert.deepEqual(v.archive, []);
      assert.ok(v.current.every((item) => !item.urgent && item.dueMs === undefined));
    }
    assert.equal(wake(pending, atMidnight - 1), atMidnight);
    const newYear = Date.parse('2027-01-01T00:00:00+08:00');
    const input = [row('midnight', '2027-01-01T00:00:00+08:00')];
    const before = plan(input, newYear - 30_000);
    assert.equal(before.current[0].absolute, '2027/01/01（周五） 00:00 截止');
    assert.equal(before.current[0].urgent, '即将截止');
    assert.equal(before.current[0].remaining, '不到 1 分钟');
    assert.equal(wake(input, newYear - 30_000), newYear);
    assert.deepEqual(ids(plan(input, newYear).current), []);
    assert.equal(plan(input, newYear).archive[0].remaining, '已截止');
    assert.match(plan(input, newYear).archive[0].accessibleTime, /北京时间 2027年01月01日/);
  } finally {
    if (prevTZ === undefined) delete process.env.TZ;
    else process.env.TZ = prevTZ;
  }
});

test('all checked remains reversible; only history and truly empty retain distinct structures', () => {
  const all = plan(rows, T, new Set(['a', 'b', 'c', 'd']));
  assert.deepEqual(ids(all.current), ['a', 'b', 'c', 'd']);
  assert.ok(all.current.every((v) => v.completed && !v.urgent));
  assert.equal(all.emptyText, '当前待办已全部标记完成');
  const onlyHistory = plan([rows[4]], T);
  assert.deepEqual(ids(onlyHistory.archive), ['e']);
  assert.deepEqual(onlyHistory.current, []);
  assert.equal(onlyHistory.emptyText, '暂无待办');
  const empty = plan([], T);
  assert.deepEqual(empty, { current: [], archive: [], emptyText: '暂无待办' });
  for (const view of [all, onlyHistory, empty]) assert.deepEqual(recentIds(view), []);
});

test('date/status data degradation is per row, preserving other rows and original prose hints', () => {
  const input = [
    row('broken-iso', '2026-02-30T15:00+08:00', { index: 5 }),
    row('missing-zone', '2026-12-03T15:00:00', { index: 6 }),
    row('broken-hint', null, { dateHint: '2026-2-3', index: 7 }),
    row('broken-archive', null, { archivedOn: '2026-12-00', index: 8 }),
    row('conflict', '2026-12-03T15:00+08:00', { archivedOn: '2026-12-03', index: 9 }),
    row('prose', null, { dateHint: '2026年12月底另行通知', index: 10 }),
    row('missing-metadata', undefined, { index: 11 }),
  ];
  const view = plan([...rows, ...input], T);
  assert.deepEqual(ids(view.current), ['a', 'b', 'c', 'd', ...ids(input)]);
  assert.deepEqual(ids(view.archive), ['e']);
  assert.deepEqual(recentIds(view), ['a']);
  for (const item of view.current.slice(4)) {
    assert.equal(item.absolute, item.id === 'prose' ? '时间待定 · 2026年12月底另行通知' : '时间待定 · 待核实');
    assert.equal(item.remaining, '');
    assert.equal(item.urgent, '');
  }
});

test('next wake is strictly future at all three equalities plus one millisecond, and at due time', () => {
  const input = [row('target', '2026-12-03T12:00:00+08:00')];
  for (const threshold of [72 * HOUR, 24 * HOUR, MINUTE]) {
    const equal = T - threshold;
    assert.equal(wake(input, equal - 1), equal); // regular wall-clock minute wins
    assert.equal(wake(input, equal), equal + 1); // urgency starts on strict side only
    assert.equal(wake(input, equal + 1), equal + MINUTE);
  }
  assert.equal(wake(input, T - 1), T);
  assert.equal(wake(input, T), T + MINUTE);
  assert.equal(wake(input, T + 1), T + MINUTE);
  assert.equal(wake(input, T - 72 * HOUR, new Set(['target'])), T - 72 * HOUR + MINUTE);
  assert.equal(wake([], T + 59_999), T + MINUTE);
});

test('nonzero target seconds wake on urgent equality +1 ms, the next remainder change, and exact due', () => {
  const input = [row('s', '2026-12-03T12:00:17+08:00')];
  const due = T + 17_000;
  const equality = due - 72 * HOUR;
  assert.equal(wake(input, equality - 1), equality + 1);
  assert.equal(wake(input, equality), equality + 1);
  assert.equal(wake(input, equality + 1), T - 72 * HOUR + MINUTE);
  const exactRemainder = due - 3 * MINUTE;
  assert.equal(wake(input, exactRemainder - 1), exactRemainder + 1);
  assert.equal(wake(input, exactRemainder), exactRemainder + 1);
  assert.equal(wake(input, exactRemainder, new Set(['s'])), exactRemainder + 1);
  assert.equal(plan(input, exactRemainder).current[0].remaining, '还剩 3 分钟');
  assert.equal(plan(input, exactRemainder + 1).current[0].remaining, '还剩 2 分钟');
  assert.equal(wake(input, T), due);
  assert.equal(wake(input, due - 1), due);
  assert.equal(wake(input, due), T + MINUTE);
  assert.equal(wake([...input, row('earlier', '2026-12-03T12:00:13+08:00')], T), T + 13_000);
});

test('storage namespace and decoder accept only unique known string IDs and never write at startup', () => {
  assert.equal(STORAGE_KEY, 'class-deadlines:completed:v1');
  const raw = '["b","missing","a","a",null,2,{},["d"]]';
  assert.deepEqual([...decodeCompleted(raw, known)], ['b', 'a']);
  for (const invalid of [null, '', '{', '42', 'null', '{}', '"a"']) {
    assert.deepEqual([...decodeCompleted(invalid, known)], []);
    const storage = memoryStorage([[STORAGE_KEY, invalid], ['theme', 'dark']]);
    assert.equal(completionStore(() => storage, known).ids.size, 0);
    assert.equal(storage.getItem(STORAGE_KEY), invalid);
    assert.deepEqual(storage.writes, []);
  }
  const storage = memoryStorage([[STORAGE_KEY, raw], ['theme', 'light']]);
  const store = completionStore(() => storage, known);
  assert.deepEqual([...store.ids], ['b', 'a']);
  assert.deepEqual(storage.writes, []);
  store.ids.delete('b');
  assert.equal(store.save(), true);
  assert.deepEqual(storage.writes, [[STORAGE_KEY, '["a"]']]);
  assert.equal(storage.getItem('theme'), 'light');
});

test('storage isolation, same-ID postponement, fresh ID, and read/write denial retain the memory set', () => {
  const first = memoryStorage([[STORAGE_KEY, '["a"]']]);
  const second = memoryStorage();
  const refreshed = completionStore(() => first, new Set(['a', 'resubmit']));
  const other = completionStore(() => second, new Set(['a', 'resubmit']));
  const input = [row('a', '2026-12-04T15:00+08:00'), row('resubmit', '2026-12-04T16:00+08:00', { index: 1 })];
  assert.deepEqual(plan(input, T, refreshed.ids).current.map((v) => [v.id, v.completed]),
    [['resubmit', false], ['a', true]]);
  assert.deepEqual(plan(input, T, other.ids).current.map((v) => [v.id, v.completed]),
    [['a', false], ['resubmit', false]]);

  const denied = () => { throw new Error('storage denied'); };
  for (const storage of [denied, () => ({ getItem: denied }), () => ({ getItem: () => '[]', setItem: denied })]) {
    const session = completionStore(storage, known);
    session.ids.add('a');
    assert.equal(session.save(), false);
    assert.equal(session.persistent, false);
    assert.deepEqual([...session.ids], ['a']);
    assert.equal(plan(rows, T, session.ids).current.at(-1).id, 'a');
    session.ids.delete('a');
    assert.equal(session.save(), false);
    assert.deepEqual(ids(plan(rows, T, session.ids).current), ['a', 'b', 'c', 'd']);
  }
});

test('degraded href check rejects unsafe or malformed URLs without changing normal HTTPS links', () => {
  for (const href of ['https://example.org/', 'HTTP://example.org:80/path', 'https://[::1]/path', 'https://例子.测试/']) {
    assert.equal(validLink(href), true, href);
  }
  for (const href of [null, 'javascript:alert(1)', '/relative', '//example.org', 'https:///example.org', 'https://',
    'https://user:pass@example.org/', 'https://@example.org/', 'https://example.org\\@bad.example/',
    'https://example.org/ a', 'https://example.org/\na', 'https://example.org:99999/']) {
    assert.equal(validLink(href), false, href);
  }
});
