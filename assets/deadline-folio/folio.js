/* The published HTML is the data source. Enhancement never moves or edits its rows. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const root = document.documentElement, body = document.body;
  const app = $('folioApp'), source = $('folioStatic');
  if (!app || !source || root.dataset.folioReady === 'true') return;
  let wake = null, stopped = false;
  const disposers = [];
  function cancelWake() { if (wake !== null) window.clearTimeout(wake); wake = null; }
  function fail() {
    if (stopped) return;
    stopped = true; cancelWake();
    for (const off of disposers.splice(0).reverse()) { try { off(); } catch { /* always expose the publication */ } }
    const lab = $('motionLab'); if (lab?.open && lab.close) lab.close();
    body.dataset.reader = 'closed'; delete root.dataset.folioReady; app.hidden = true; source.hidden = false; source.inert = false;
    if ($('notify')) $('notify').hidden = true;
    if ($('dl-failure')) $('dl-failure').hidden = false;
  }
  function guarded(fn) { return (...args) => { if (!stopped) { try { return fn(...args); } catch { fail(); } } }; }
  function listen(target, type, fn, capture = false) {
    const handler = guarded(fn); target.addEventListener(type, handler, capture);
    disposers.push(() => target.removeEventListener(type, handler, capture));
  }

  function start() {
    const C = window.DeadlinesCore;
    const { rows, ids } = C.readBoard(source);
    const store = C.completionStore(() => window.localStorage, ids);
    const required = 'listTab calTab listPanel calPanel archiveBtn listBody issueInfo monthTitle monthGrid monthPrev monthNext monthToday dayBody reader readContent readerBack fxOptions motionOpen motionLab motionClose motionMaster motionReset reduceInfo notify undoBtn noteText srMsg folioDate folioWeek folioClock'.split(' ');
    if (required.some(id => !$(id))) throw Error('Incomplete folio template');
    const textOf = node => node?.textContent.trim() || '';
    const facts = new Map(rows.map(row => {
      const a = row.how.querySelector('a.dl-link'); let link = null;
      if (a && C.validLink(a.getAttribute('href'))) {
        const copy = a.cloneNode(true); for (const mark of copy.querySelectorAll('[aria-hidden="true"]')) mark.remove();
        const label = textOf(copy); if (label) link = { href: a.getAttribute('href'), label };
      }
      return [row.id, { title: row.title, index: row.index, due: row.dueDate || '', category: textOf(row.item.querySelector('.dl-category')),
        method: textOf(row.how.querySelector('.dl-method')) || (a && !link ? '办理方式待确认' : ''),
        notes: [...row.how.querySelectorAll('.dl-note p')].map(textOf).filter(Boolean), link }];
    }));
    const el = (tag, cls = '', value) => { const node = document.createElement(tag); if (cls) node.className = cls; if (value != null) node.textContent = value; return node; };
    const button = (cls = '', value) => { const b = el('button', cls, value); b.type = 'button'; return b; };
    const frag = () => document.createDocumentFragment();
    const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };
    const attr = (node, key, value) => { value = String(value); if (node.getAttribute(key) !== value) node.setAttribute(key, value); };
    const show = (node, on) => { if (node.hidden === on) node.hidden = !on; };
    const status = message => text($('srMsg'), message);
    const pad = n => String(n).padStart(2, '0');
    const dayDate = s => new Date(s + 'T00:00:00Z');
    const iso = d => d.toISOString().slice(0, 10);
    const validDay = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(+dayDate(s)) && iso(dayDate(s)) === s;
    const plus = (s, n) => { const d = dayDate(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
    const WEEK = '日一二三四五六';
    const week = s => '周' + WEEK[dayDate(s).getUTCDay()];
    const pretty = (s, year = false) => `${year || s.slice(0, 4) !== today.slice(0, 4) ? s.slice(0, 4) + '年' : ''}${Number(s.slice(5, 7))}月${Number(s.slice(8))}日`;
    const focus = node => { if (node?.isConnected) { try { node.focus({ preventScroll: true }); } catch { node.focus(); } } };
    const reveal = node => { if (node) { try { node.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' }); } catch { node.scrollIntoView(false); } } };
    function rect(node) { if (!node) return null; const r = node.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.top < innerHeight && r.left < innerWidth && r.bottom > 0 && r.right > 0 ? r : null; }
    function media(query) { return window.matchMedia ? window.matchMedia(query) : { matches: false }; }
    const narrow = media('(max-width: 820px)'), reduce = media('(prefers-reduced-motion: reduce)');
    function watch(m, cb) { if (m.addEventListener) listen(m, 'change', cb); else if (m.addListener) { const f = guarded(cb); m.addListener(f); disposers.push(() => m.removeListener(f)); } }

    const FX = [ ['tab','页签书签','在清单和月历之间滑动书签。'], ['press','触点按压','按住控件时轻轻下沉，松手即回。'], ['pick','日期圈选','在新日期上轻轻落下圈记。'], ['done','勾记描边','完成一项时沿笔画写入勾记。'], ['reflow','近邻让位','重排时只移动相邻的可见事项。'], ['reader','原文换稿','更换通知时淡入并微移。'], ['month','翻月位移','按翻页方向轻移月历。'], ['ink','油墨回执','状态回执出现时短暂显墨。'] ];
    const MOTION_KEY = 'class-deadlines:folio-motion:v1';
    let saved = {}; try { saved = JSON.parse(window.localStorage.getItem(MOTION_KEY)) || {}; } catch { /* session only */ }
    const prefs = { master: saved.master !== false, fx: Object.fromEntries(FX.map(([k]) => [k, saved.fx?.[k] !== false])) };
    const running = new Set();
    function stopMotion() {
      for (const a of running) { try { a.cancel(); } catch {} } running.clear();
      for (const a of (document.getAnimations?.() || [])) { try { a.cancel(); } catch {} }
    }
    function play(key, node, frames, duration = 185) {
      if (!node?.animate || !prefs.master || !prefs.fx[key] || reduce.matches) return;
      try { const a = node.animate(frames, { duration, easing: 'cubic-bezier(.22,.76,.26,1)' }); running.add(a); a.onfinish = a.oncancel = () => running.delete(a); } catch { /* static end states remain */ }
    }
    function motionPrefs(save = false) {
      root.dataset.motion = prefs.master && !reduce.matches ? 'on' : 'off';
      for (const [k] of FX) { root.classList.toggle('fx-' + k, prefs.fx[k]); $('fx-' + k).checked = prefs.fx[k]; }
      $('motionMaster').checked = prefs.master;
      text($('reduceInfo'), reduce.matches ? '系统已启用减少动态：保留静态反馈，单项选择仍会保存。' : prefs.master ? '跟随系统 · 动效已启用，单项可独立关闭。' : '总开关已关闭 · 状态变化即时呈现。');
      if (save) { try { window.localStorage.setItem(MOTION_KEY, JSON.stringify(prefs)); } catch { /* session only */ } }
    }
    function initMotion() {
      const out = frag(); for (const [k, name, desc] of FX) {
        const label = el('label','fx-item'), input = el('input'), copy = el('span','fx-copy'); input.type = 'checkbox'; input.dataset.fx = k; input.id = 'fx-' + k;
        copy.append(el('strong','',name),el('small','',desc)); label.append(input, copy); out.append(label);
      }
      $('fxOptions').replaceChildren(out); motionPrefs();
    }

    let today = '', plan, by = new Map(), days = new Map(), signature = '', receiptUntil = 0;
    const s = { view: 'list', archive: false, search: '', day: '', followToday: true, entered: false, selected: '', pinned: false, currentLast: '', archiveLast: '', open: false, ret: null, undo: null };
    const calendarDay = v => v?.kind === 'manual' ? v.hintDay || '' : v?.day || '';
    const onDay = day => days.get(day) || [];
    const nearest = () => plan.current.find(v => v.recent);
    const calDefault = () => onDay(today).length ? today : plan.current.filter(v => !v.completed && calendarDay(v) >= today).map(calendarDay).sort()[0] || today;
    function readClock(now) {
      today = C.beijingClock(now).day;
      const clock = new Date(now + 8 * 3600000).toISOString().slice(11,16);
      text($('folioDate'), today.replace(/-/g, '.')); attr($('folioDate'),'datetime',today); text($('folioWeek'), week(today)); text($('folioClock'),clock);
    }
    function replan(now) {
      plan = C.plan(rows, now, store.ids); by = new Map(); days = new Map();
      for (const [list, archived] of [[plan.current, false], [plan.archive, true]]) for (const v of list) {
        const n = { ...v, ...facts.get(v.id), archived }; by.set(v.id, n); const d = calendarDay(n);
        if (d || !archived) { if (!days.has(d)) days.set(d, []); days.get(d).push(n); }
      }
      const next = JSON.stringify([plan.current.map(v => [v.id,v.completed]),plan.archive.map(v => v.id)]);
      const changed = signature !== next; signature = next; return changed;
    }
    function schedule(now) {
      cancelWake(); if (stopped || document.visibilityState === 'hidden') return;
      const next = Math.min(C.nextWake(plan, now), receiptUntil || Infinity);
      wake = window.setTimeout(guarded(refresh), Math.max(1,next - Date.now()));
    }
    function choose(n, pin = false) { s.selected = n?.id || ''; s.pinned = pin; if (n) { if (by.get(n.id)?.archived) s.archiveLast = n.id; else s.currentLast = n.id; } }
    function itemsInList() {
      const query = s.archive ? s.search.trim().toLocaleLowerCase() : '';
      return (s.archive ? plan.archive : plan.current).map(v => by.get(v.id)).filter(n => !query || [n.title,n.category,n.method,...n.notes,n.absolute,n.day,n.dateHint,n.link?.label].join(' ').toLocaleLowerCase().includes(query));
    }
    function chooseBrowse(remember = true) {
      const seq = s.view === 'calendar' ? onDay(s.day) : itemsInList();
      const prev = s.archive ? s.archiveLast : s.currentLast;
      choose(seq.find(n => n.id === s.selected) || (remember && s.view === 'list' && seq.find(n => n.id === prev)) || seq[0]);
    }
    const parentPanel = () => $(s.view === 'list' ? 'listBody' : 'dayBody');
    function link(n, cls) {
      const a = el('a',cls,n.link.label); a.dataset.link = n.id; a.href = n.link.href; a.target = '_blank'; a.rel = 'noopener noreferrer';
      attr(a,'aria-label', n.link.label + '（新窗口打开）'); return a;
    }
    function checkIcon() {
      const span = el('span','check-icon'); span.setAttribute('aria-hidden','true');
      const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns,'svg'), p = document.createElementNS(ns,'path');
      for (const [k,v] of Object.entries({viewBox:'0 0 18 18',width:'16',height:'16',fill:'none',focusable:'false'})) svg.setAttribute(k,v);
      for (const [k,v] of Object.entries({d:'M3.5 9.1 7.3 12.7 14.6 5.1',pathLength:'1',stroke:'currentColor','stroke-width':'1.8','stroke-linecap':'round','stroke-linejoin':'round'})) p.setAttribute(k,v);
      svg.append(p); span.append(svg); return span;
    }
    function syncDone(b, n, reader = false) {
      attr(b,'aria-pressed',n.completed); attr(b,'aria-label',(n.completed ? '取消完成标记' : '标记完成') + '：' + n.title);
      text(b.querySelector('.done-text'), n.completed ? '已完成' : reader ? '标记完成' : '完成');
    }
    function doneButton(n, reader = false) {
      const b = button(reader ? 'reader-complete':'done-btn'); b.dataset.done = n.id; b.append(checkIcon(),el('span','done-text')); syncDone(b,n,reader); return b;
    }
    function dateBlock(n, tag, cls) {
      const node = el(tag,cls), time = el(n.kind === 'exact' ? 'time' : 'span','time-value');
      if (n.kind === 'exact') time.dateTime = n.due;
      node.append(time,el('span','relative-time')); patchDate(node,n); return node;
    }
    function patchDate(node,n) {
      const abs = node.querySelector('.time-value'), rel = node.querySelector('.relative-time'); text(abs,n.absolute);
      if (n.accessibleTime) attr(abs,'aria-label',n.accessibleTime);
      text(rel,n.remaining ? ' · ' + n.remaining : ''); show(rel,!!n.remaining);
    }
    function syncRow(art,n) {
      const selected = n.id === s.selected, b = art.querySelector('.read-event');
      art.classList.toggle('is-selected',selected); art.classList.toggle('is-done',n.completed); art.classList.toggle('is-urgent',!!n.urgent); art.classList.toggle('is-archived',n.archived);
      art.dataset.status = n.archived ? 'archived' : n.completed ? 'done' : 'open'; art.dataset.nearest = String(!!n.recent);
      const u = art.querySelector('.urgency'), recent = art.querySelector('.nearest'), badge = n.archived ? '已归档' : n.completed ? '已完成' : n.urgent;
      text(u,badge); show(u,!!badge); text(recent,n.recent); show(recent,!!n.recent); attr(b,'aria-pressed',selected);
      text(art.querySelector('.reading-mark'),selected && !narrow.matches ? '正在读' : '读原文'); patchDate(art.querySelector('.event-time'),n);
      const done = art.querySelector('.done-btn'); if (done) syncDone(done,n);
    }
    function row(n) {
      const art = el('article','event-row'); Object.assign(art.dataset,{id:n.id,kind:n.kind,date:calendarDay(n),time:n.kind === 'exact' ? n.due.slice(11,-6) : '',timeLabel:n.timeLabel || ''});
      const b = button('read-event'); b.dataset.read = n.id; attr(b,'aria-controls','reader');
      const meta = el('span','row-meta'); meta.append(el('span','category',n.category),el('span','urgency'),el('span','nearest'));
      const mark = el('span','reading-mark'); attr(mark,'aria-hidden','true');
      b.append(meta,el('span','event-title',n.title),dateBlock(n,'span','event-time'));
      if (n.method) b.append(el('span','event-action',n.method)); b.append(mark);
      art.append(b,n.archived ? el('span','archived-note','存档') : doneButton(n)); if (n.link) art.append(link(n,'row-link')); syncRow(art,n); return art;
    }
    function group(out, key, entries) {
      const sec = el('section','day-group'), head = el('h3','day-head'); sec.dataset.group = key;
      let num, word; if (key === 'done') { num = '✓'; word = `已完成 · ${entries.length} 项`; sec.classList.add('done-group'); }
      else if (key === 'undated') { num = '—'; word = '日期待定'; }
      else { const d = key.slice(-10); num = d.slice(8); word = `${d.slice(0,4) !== today.slice(0,4) ? d.slice(0,4)+'年' : ''}${Number(d.slice(5,7))}月 · ${week(d)}${key.startsWith('record:') ? ' · 确认归档' : ''}`; }
      head.append(el('span','date-num',num),el('span','date-word',word)); sec.append(head); for (const n of entries) sec.append(row(n)); out.append(sec);
    }
    let listMode = '', listKey = '', dayKey = '', gridKey = '', readerKey = '';
    function listContent() {
      const host = $('listBody'), mode = s.archive ? 'archive' : 'current';
      if (listMode !== mode) {
        listMode = mode; listKey = ''; host.dataset.mode = mode;
        if (s.archive) { const label = el('label','archive-search'), q = el('input'); q.type = 'search'; q.id = 'archiveSearch'; q.value = s.search; q.autocomplete = 'off'; q.placeholder = '题名、日期或交法'; attr(q,'aria-controls','archiveResults'); label.append(el('span','','检索往期'),q); const results = el('div','archive-results'); results.id = 'archiveResults'; host.replaceChildren(label,results); }
        else host.replaceChildren();
      }
      const seq = itemsInList(); const key = JSON.stringify([today.slice(0,4),s.archive,s.search,plan.emptyText,seq.map(n => [n.id,n.completed])]);
      if (key === listKey) return; listKey = key;
      const target = s.archive ? $('archiveResults') : host, out = frag();
      if (!s.archive && plan.emptyText) out.append(el('p','empty-note',plan.emptyText));
      if (s.archive && !seq.length) out.append(el('p','empty-note',s.search ? '没有匹配的往期通知。' : '暂无往期归档。'));
      // Group contiguous items only. A dated row must not jump ahead of the core's exact rows.
      let keyNow = '', entries = [];
      for (const n of seq) { const k = n.completed ? 'done' : n.kind === 'manual' ? 'record:'+n.day : calendarDay(n) || 'undated'; if (entries.length && k !== keyNow) { group(out,keyNow,entries); entries = []; } keyNow = k; entries.push(n); }
      if (entries.length) group(out,keyNow,entries); target.replaceChildren(out); host.dataset.count = String(seq.length);
    }
    function jumpButton(v) { const b = button('jump-nearest','定位最近一项'); b.dataset.jump = v.id; return b; }
    function caption(main, rest) { const h = el('h3','day-caption'); h.append(el('span','',main),el('small','',rest)); return h; }
    function dayContent() {
      const seq = onDay(s.day), pending = onDay(''); const next = nearest();
      const key = JSON.stringify([s.day,today.slice(0,4),seq.map(n=>[n.id,n.archived,n.completed]),pending.map(n=>[n.id,n.completed]),!seq.length && next?.id]);
      if (dayKey === key) return; dayKey = key; const host = $('dayBody'), out = frag(); host.dataset.day = s.day;
      out.append(caption(`${pretty(s.day)} · ${week(s.day)}`,`${seq.length} 项`));
      if (seq.length) { for (const n of seq) out.append(row(n)); } else { const p = el('div','empty-note'); p.append(el('span','','这一天没有登记事项。')); if (next) p.append(jumpButton(next)); out.append(p); }
      if (pending.length) { const h = caption('日期待定',`未排入月历 · ${pending.length} 项`); h.classList.add('pending-caption'); out.append(h); for (const n of pending) out.append(row(n)); }
      host.replaceChildren(out);
    }
    function gridContent() {
      const month = s.day.slice(0,7), grid = $('monthGrid');
      if (gridKey !== month) {
        gridKey = month; const first = month + '-01', start = plus(first,-((dayDate(first).getUTCDay()+6)%7)); const out = frag();
        for (let i=0;i<42;i++) { const d = plus(start,i), b = button('cal-cell'); b.dataset.day = d; b.classList.toggle('is-other',!d.startsWith(month)); b.append(el('span','cal-num',String(Number(d.slice(8)))),el('span','cal-count'),el('span','cal-peek')); out.append(b); }
        grid.replaceChildren(out); grid.dataset.month = month; $('monthTitle').dataset.month = month; text($('monthTitle'),`${month.slice(0,4)}年${Number(month.slice(5))}月`);
      }
      for (const b of grid.children) {
        const d = b.dataset.day, seq = onDay(d), picked = d === s.day, isToday = d === today;
        b.dataset.count = String(seq.length); b.classList.toggle('is-today',isToday); b.classList.toggle('is-picked',picked); b.classList.toggle('has-event',!!seq.length); b.classList.toggle('has-urgent',seq.some(n=>n.urgent));
        if (isToday) attr(b,'aria-current','date'); else b.removeAttribute('aria-current'); attr(b,'aria-pressed',picked); b.tabIndex = picked ? 0 : -1;
        attr(b,'aria-label',`${pretty(d,true)} ${week(d)}${isToday ? '，今天':''}，${seq.length ? seq.length+'项：'+seq.map(n=>n.title).join('、'):'无事项'}`);
        text(b.querySelector('.cal-count'),seq.length ? seq.length+'项':''); text(b.querySelector('.cal-peek'),seq[0]?.title || '');
      }
    }
    function readerContent(animated) {
      const host = $('readContent'), n = by.get(s.selected);
      const key = n ? n.id : JSON.stringify([s.view,s.archive,s.day,s.search,plan.current.length,plan.archive.length]);
      const changed = readerKey !== key;
      if (changed) {
        readerKey = key; host.dataset.id = $('reader').dataset.id = n?.id || '';
        const out = frag(), top = el('div','reader-topline'); top.append(el('span','','通知详情'),el('span','reader-folio',n ? 'FILE '+pad(n.index+1) : 'FILE —')); out.append(top);
        if (n) {
          out.append(el('span','reader-tag',n.category),el('h2','reader-title',n.title),dateBlock(n,'p','reader-date'));
          if (n.method) { const action = el('div','reader-action'); action.append(el('small','reader-action-label','办理方式'),el('p','',n.method)); out.append(action); }
          if (n.link) out.append(link(n,'reader-link'));
          if (n.notes.length) { const sec = el('section','reader-section'); sec.append(el('h3','','补充说明')); for (const p of n.notes) sec.append(el('p','',p)); out.append(sec); }
          const foot = el('footer','reader-source'); foot.append(el('strong','','以原通知为准'),el('span','','完成标记仅此浏览器，不代表已提交')); out.append(foot);
        } else {
          const isCal = s.view === 'calendar'; out.append(el('h2','reader-title',isCal ? '这一天没有通知' : s.archive ? (s.search ? '没有匹配的往期通知' : '暂无往期归档') : '暂无待办'));
          const desc = isCal ? `${pretty(s.day,true)} · ${week(s.day)}。可点选标有事项的日期。` : s.archive ? '可返回本期清单，或调整检索关键词。' : plan.archive.length ? '已结束的事项可在往期归档查看。' : '新通知发布后会在这里显示。'; out.append(el('p','empty-note',desc));
          if (isCal && nearest()) out.append(jumpButton(nearest()));
        }
        host.replaceChildren(out); $('reader').scrollTop = 0;
      }
      if (n) {
        text(host.querySelector('.reader-tag'),n.archived ? n.category + ' · 已归档' : n.category); patchDate(host.querySelector('.reader-date'),n);
        const b = host.querySelector('.reader-complete'); if (n.archived) { if (b) b.remove(); } else if (b) syncDone(b,n,true); else host.append(doneButton(n,true));
      }
      if (animated) play('reader',host,[{opacity:.56,transform:'translateX(9px)'},{opacity:1,transform:'none'}],205);
    }
    function chrome() {
      const list = s.view === 'list'; root.dataset.view = body.dataset.view = s.view; body.dataset.selectedId = s.selected; body.dataset.picked = s.day; body.dataset.listMode = s.archive ? 'archive' : 'current'; root.dataset.nearest = nearest()?.id || '';
      const tabs = $('listTab').closest('.view-switch'); if (tabs) tabs.dataset.view = s.view;
      for (const [b,selected] of [[$('listTab'),list],[$('calTab'),!list]]) { attr(b,'aria-selected',selected); b.tabIndex = selected ? 0 : -1; }
      show($('listPanel'),list); show($('calPanel'),!list);
      const b = $('archiveBtn'); attr(b,'aria-pressed',s.archive); attr(b,'aria-label',s.archive ? '返回本期清单':'查看往期归档'); text(b.querySelector('[data-archive-label]') || b, s.archive ? '返回本期':'往期归档');
      const completed = plan.current.filter(v=>v.completed).length; text($('issueInfo'),s.archive ? `往期归档 ${plan.archive.length} 项` : `进行中 ${plan.current.length-completed} 项${completed ? ' · 已完成 '+completed+' 项':''}`);
    }
    function paint(animated = false) {
      chrome(); listContent(); gridContent(); dayContent();
      for (const art of app.querySelectorAll('.event-row[data-id]')) syncRow(art,by.get(art.dataset.id)); readerContent(animated);
    }
    function near(host,preferred,top,filter='[data-read]') {
      if (rect(preferred)) return preferred;
      const nodes = [...host.querySelectorAll(filter)].map(node=>({node,r:rect(node)})).filter(x=>x.r).sort((a,b)=>Math.abs(a.r.top-top)-Math.abs(b.r.top-top));
      const picked = $('monthGrid').querySelector('.is-picked');
      return nodes[0]?.node || (s.view === 'calendar' && rect(picked) && picked) || (s.view === 'list' ? $('listTab') : $('calTab'));
    }
    function controlSnapshot() {
      const node = document.activeElement, inside = app.contains(node); const which = ['done','read','link','day'].find(k=>node?.dataset[k]);
      return {node,inside,which,id:which ? node.dataset[which]:'',reader:$('reader').contains(node),top:node?.getBoundingClientRect().top || 0,rs:$('reader').scrollTop,x:window.scrollX,y:window.scrollY};
    }
    function restoreTick(snap) {
      if (!snap.inside || snap.node.isConnected) return;
      if (snap.reader) { $('reader').scrollTop = snap.rs; focus($('readContent').querySelector('[data-done]') || (s.open ? $('readerBack'):$('readContent'))); return; }
      const host = parentPanel(); const key = snap.which, target = key === 'day' ? $('monthGrid').querySelector('.is-picked') : key && ids.has(snap.id) ? host.querySelector(`[data-${key}="${snap.id}"]`) : null;
      focus(near(host,target,snap.top));
    }
    function refresh() {
      cancelWake(); const now = Date.now(), priorDay = today, snap = controlSnapshot(); readClock(now); const changed = replan(now);
      const follow = priorDay !== today && s.followToday && !s.open; if (follow) s.day = today;
      if (!s.day) s.day = today;
      if (receiptUntil && receiptUntil <= now) { receiptUntil = 0; $('notify').hidden = true; }
      if (s.undo && by.get(s.undo.id)?.archived) { s.undo = null; $('undoBtn').hidden = true; $('notify').hidden = true; }
      if (!s.open && !s.pinned && (changed || follow)) chooseBrowse(false);
      paint(); restoreTick(snap); schedule(now);
    }

    function browse(view,archive = false) {
      stopMotion(); const was = s.selected; if (archive && !s.archive) s.search = ''; s.view = view; s.archive = view === 'list' && archive;
      if (view === 'calendar' && !s.entered) { s.entered = true; s.day = calDefault(); s.followToday = s.day === today; }
      chooseBrowse(); paint(was !== s.selected); status(view === 'calendar' ? `月历，${pretty(s.day)}，${onDay(s.day).length}项。` : s.archive ? '已打开往期归档。':'已打开本期清单。');
    }
    function setDay(day,focusCell,kind='pick',follow=false) {
      if (!validDay(day)) return; stopMotion(); const before = s.day.slice(0,7), selected = s.selected;
      s.day = day; s.followToday = follow; chooseBrowse(false); paint(selected !== s.selected);
      const picked = $('monthGrid').querySelector('.is-picked'), month = s.day.slice(0,7); if (focusCell) focus(picked);
      if (before !== month) play('month',$('monthGrid'),[{opacity:.72,transform:`translateX(${month>before ? 13:-13}px)`},{opacity:1,transform:'none'}],200);
      if (kind === 'pick') play('pick',picked?.querySelector('.cal-num'),[{transform:'scale(.87)'},{transform:'scale(1.06)',offset:.62},{transform:'scale(1)'}]); status(`${pretty(day,true)}，${onDay(day).length}项。`);
    }
    function stepMonth(dir,focusCell=false) {
      const first = dayDate(s.day.slice(0,7)+'-01'); first.setUTCMonth(first.getUTCMonth()+dir); const end = new Date(+first); end.setUTCMonth(end.getUTCMonth()+1,0);
      first.setUTCDate(Math.min(Number(s.day.slice(8)),end.getUTCDate())); const day = iso(first); if (validDay(day)) setDay(day,focusCell,'month');
    }
    function jump(id) {
      const n = by.get(id); if (!n) return; stopMotion(); choose(n,true); if (calendarDay(n)) { s.day = calendarDay(n); s.followToday = false; }
      if (s.view === 'list') s.archive = n.archived; paint(true); const target = parentPanel().querySelector(`[data-read="${id}"]`); focus(target); reveal(target); status('已定位：'+n.title+'。');
    }
    function flipRects() {
      const before = new Map(); if (s.open || !prefs.master || !prefs.fx.reflow || reduce.matches) return before;
      for (const art of parentPanel().querySelectorAll('.event-row')) { const r = rect(art); if (r) before.set(art.dataset.id,r); } return before;
    }
    function flip(before) {
      if (!before.size) return; for (const art of parentPanel().querySelectorAll('.event-row')) {
        const prev = before.get(art.dataset.id), next = rect(art); if (!prev || !next) continue;
        const x = prev.left-next.left, y = prev.top-next.top, d = Math.hypot(x,y); if (d >= 1 && d <= 140) play('reflow',art,[{transform:`translate(${x}px,${y}px)`},{transform:'none'}],220);
      }
    }
    function tell(message,undoable) {
      text($('noteText'),message); $('undoBtn').hidden = !undoable; $('notify').hidden = false;
      const now = Date.now(); receiptUntil = undoable ? 0 : now + 3500; schedule(now);
      if (prefs.master && !reduce.matches && prefs.fx.ink) { $('notify').classList.remove('ink-fresh'); void $('notify').offsetWidth; $('notify').classList.add('ink-fresh'); } status(message);
    }
    function mark(id,src,undoing=false) {
      // User input can race the scheduled exact-second deadline, especially after background throttling.
      stopMotion(); const before = flipRects(), now = Date.now(); readClock(now); replan(now); const n = by.get(id);
      if (!n || n.archived || (undoing && !s.undo)) { if (s.undo?.id === id) s.undo = null; paint(); schedule(now); if (n?.archived) { tell('此项已归档。',false); focus(s.open ? $('readerBack') : $('archiveBtn')); } return; }
      const origin = undoing ? s.undo.origin : { reader:!!src?.closest('#reader'),top:src?.getBoundingClientRect().top || 0 };
      const was = store.ids.has(id), marked = undoing ? s.undo.was : !was;
      if (marked) store.ids.add(id); else store.ids.delete(id); const saved = store.save(); s.undo = undoing ? null : {id,was,origin};
      replan(now); paint(); schedule(now); flip(before);
      if (marked && prefs.master && !reduce.matches && prefs.fx.done) for (const b of document.querySelectorAll(`[data-done="${id}"]`)) b.classList.add('just-done');
      if (s.open || (origin.reader && !narrow.matches)) focus($('readContent').querySelector(`[data-done="${id}"]`) || (s.open ? $('readerBack'):$('readContent')));
      else { const host = parentPanel(); focus(near(host,host.querySelector(`[data-done="${id}"]`),origin.top,'[data-done]')); }
      tell((undoing ? '已撤销，' : '') + n.title + (marked ? '：已完成':'：已取消完成标记') + (saved ? '。':'（仅本次有效）。'),!undoing);
    }

    const HISTORY = 'classDeadlinesFolioReader'; let inerted = [], backPending = false, queued = null, hashFallback = false;
    function release() { for (const [node,was,ah] of inerted) { node.inert = was; if (ah == null) node.removeAttribute('aria-hidden'); else attr(node,'aria-hidden',ah); } inerted = []; }
    disposers.push(release);
    function isolate() {
      release(); let branch = $('reader'); while (branch && branch !== body) { const p = branch.parentElement; if (!p) break;
        for (const node of p.children) { if (node === branch || node.matches('script,style,link,dialog,#notify,#srMsg') || node.querySelector('#notify,#srMsg')) continue; inerted.push([node,!!node.inert,node.getAttribute('aria-hidden')]); node.inert = true; attr(node,'aria-hidden','true'); } branch = p;
      }
    }
    function readerAccess() { const closed = narrow.matches && !s.open; $('reader').inert = closed; if (closed) attr($('reader'),'aria-hidden','true'); else $('reader').removeAttribute('aria-hidden'); body.dataset.reader = s.open && narrow.matches ? 'open':'closed'; }
    function capture(id) { return { id,view:s.view,archive:s.archive,search:s.search,day:s.day,x:window.scrollX,y:window.scrollY,top:parentPanel().querySelector(`[data-read="${id}"]`)?.getBoundingClientRect().top || 0 }; }
    function savedRoute() { try { return history.state?.[HISTORY]; } catch { return null; } }
    function routeId() { const m = /^#notice=([a-z0-9-]{1,64})$/.exec(location.hash); const id = m?.[1] || savedRoute()?.id; return ids.has(id) ? id : ''; }
    function pushRoute(id,ret) { const state = {...(history.state || {}),[HISTORY]:{id,ret,pushed:true}}; try { history.pushState(state,'','#notice='+id); hashFallback = false; } catch { try { history.pushState(state,''); hashFallback = false; } catch { hashFallback = true; location.hash = 'notice='+id; } } }
    function clearRoute() { try { const state = {...(history.state || {})}; delete state[HISTORY]; history.replaceState(state,'',location.href.split('#')[0]); } catch { if (location.hash) location.replace('#'); } }
    function openReader(id,ret,push) { const was = s.open; s.open = true; if (!was || !s.ret) s.ret = ret; readerAccess(); $('reader').scrollTop = 0; focus($('readerBack')); isolate(); if (push && !was) { if (backPending) queued = {id,ret}; else pushRoute(id,ret); } }
    function closeReader(consume) {
      if (!s.open) return; const ret = s.ret, owned = savedRoute()?.pushed || hashFallback; s.open = false; s.ret = null; release(); body.dataset.reader = 'closed';
      if (ret) { try { window.scrollTo({left:ret.x || 0,top:ret.y || 0,behavior:'instant'}); } catch { window.scrollTo(ret.x||0,ret.y||0); } }
      const host = parentPanel(); focus(near(host,ids.has(ret?.id) ? host.querySelector(`[data-read="${ret.id}"]`):null,ret?.top || 0)); readerAccess();
      if (consume && (routeId() || queued)) { if (queued) { queued = null; return; } if (owned && !backPending) { backPending = true; try { history.back(); } catch { backPending = false; clearRoute(); } } else clearRoute(); }
    }
    function select(id,fromRoute=false) {
      const n = by.get(id); if (!n) return; stopMotion(); const ret = fromRoute ? savedRoute()?.ret || capture(id) : capture(id);
      choose(n,true); if (calendarDay(n)) { s.day = calendarDay(n); s.followToday = false; }
      paint(true); if (narrow.matches) openReader(id,ret,!fromRoute); else if (!fromRoute && routeId() && routeId() !== id) clearRoute(); status('已选读：'+n.title+'。');
    }
    function routeChange() {
      backPending = false; if (queued) { const q = queued; queued = null; if (s.open) { pushRoute(q.id,q.ret); return; } }
      const id = routeId(); if (!id) { hashFallback = false; closeReader(false); return; } if (s.open && s.selected === id) return;
      const ret = savedRoute()?.ret; if (ret && ['list','calendar'].includes(ret.view)) { s.view=ret.view; s.archive=ret.view==='list'&&!!ret.archive; s.search=typeof ret.search==='string'?ret.search:''; if(validDay(ret.day)) s.day=ret.day; if(s.view==='calendar') s.entered=true; }
      else { s.view='list'; s.archive=by.get(id).archived; } select(id,true);
    }
    function openLab() { stopMotion(); const lab=$('motionLab'); if (!lab.open) { if (lab.showModal) lab.showModal(); else lab.setAttribute('open',''); } focus($('motionMaster')); }
    function closeLab() { const lab=$('motionLab'); if (lab.close) lab.close(); else { lab.removeAttribute('open'); focus($('motionOpen')); } }
    listen($('motionLab'),'close',()=>focus($('motionOpen')));
    listen(document,'pointerdown',stopMotion,true); listen(document,'keydown',stopMotion,true);
    listen(document,'click',e=>{
      // Real links remain links. Never intercept their click or treat it as selecting/completing a row.
      const b=e.target.closest?.('button'); if (!b || b.disabled) return;
      if (b.dataset.read) return select(b.dataset.read);
      if (b.dataset.done) return mark(b.dataset.done,b);
      if (b.dataset.day) return setDay(b.dataset.day,true);
      if (b.dataset.jump) return jump(b.dataset.jump);
      switch(b.id) {
        case 'listTab': return browse('list'); case 'calTab': return browse('calendar'); case 'archiveBtn': return browse('list',!(s.view==='list'&&s.archive));
        case 'monthPrev': return stepMonth(-1); case 'monthNext': return stepMonth(1); case 'monthToday': refresh(); return setDay(today,false,'pick',true);
        case 'readerBack': return closeReader(true); case 'undoBtn': if(s.undo) mark(s.undo.id,null,true); return;
        case 'motionOpen': return openLab(); case 'motionClose': return closeLab();
        case 'motionReset': stopMotion(); prefs.master=true; for(const [k] of FX) prefs.fx[k]=true; motionPrefs(true); status('八项动效已恢复默认。'); return;
      }
    });
    listen(document,'change',e=>{ const t=e.target; if(t.id==='motionMaster' || FX.some(([k])=>k===t.dataset.fx)) { stopMotion(); if(t.id==='motionMaster') prefs.master=t.checked; else prefs.fx[t.dataset.fx]=t.checked; motionPrefs(true); } });
    listen(document,'input',e=>{ if(e.target.id!=='archiveSearch') return; stopMotion(); const before=s.selected; s.search=e.target.value; chooseBrowse(false); paint(before!==s.selected); });
    listen(document,'keydown',e=>{
      const t=e.target,k=e.key; if(k==='Escape') { if($('motionLab').open) { if(!$('motionLab').showModal){e.preventDefault();closeLab();} } else if(s.open){e.preventDefault();closeReader(true);} return; }
      if($('motionLab').open||t.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
      if((e.ctrlKey||e.metaKey)&&!e.shiftKey&&k.toLowerCase()==='z'&&s.undo){e.preventDefault();return mark(s.undo.id,null,true);}
      if(['listTab','calTab'].includes(t.id)&&['ArrowLeft','ArrowRight','Home','End'].includes(k)){e.preventDefault();const list=k==='Home'||(k!=='End'&&t.id==='calTab'); browse(list?'list':'calendar');focus($(list?'listTab':'calTab'));return;}
      if(!t.matches?.('.cal-cell[data-day]'))return;
      const diff={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7},dow=(dayDate(t.dataset.day).getUTCDay()+6)%7;
      if(Object.hasOwn(diff,k)||k==='Home'||k==='End'){e.preventDefault();setDay(plus(t.dataset.day,k==='Home'?-dow:k==='End'?6-dow:diff[k]),true);}
      else if(k==='PageUp'||k==='PageDown'){e.preventDefault();stepMonth(k==='PageUp'?-1:1,true);}
    });
    watch(reduce,()=>{stopMotion();motionPrefs();}); watch(narrow,()=>{stopMotion();if(s.open&&!narrow.matches){closeReader(false);if(routeId())clearRoute();}else readerAccess();paint();});
    listen(window,'popstate',routeChange); listen(window,'hashchange',routeChange);
    listen(document,'visibilitychange',()=>{if(document.visibilityState==='hidden')cancelWake();else refresh();}); listen(window,'pagehide',cancelWake); listen(window,'pageshow',refresh);

    initMotion(); refresh(); readerAccess();
    // Commit only after data validation and the complete first render. The fallback remains intact.
    app.hidden = false; source.hidden = true; root.dataset.folioReady = 'true';
    if (routeId()) routeChange(); if (!store.persistent) status('完成标记仅本次有效。');
  }
  try { start(); } catch { fail(); }
})();
