/**
 * 予定カレンダー（?view=calendar のときだけ動く。テンキーは app.js）。画面の流れはデザインの正本
 * line_cash_bot/design/calendar_design.dc.html のとおり：カレンダー／明日／1週間／1か月／その先 → 予定を書く。
 * ・ユーザーIDは送らない。テンキーと同じく LIFF の IDトークンを送り、GAS（calendar.gs）が確かめる
 * ・予定の中身はこのファイルには書かない（開いたときに GAS から受け取る）。セリフも GAS の messages.gs から
 * ・予定の行を押すと「編集」「消す」を選ぶ。編集は入力画面を中身入りで開き、「書き留める」で書き直す（16）
 * ・ごみの日（16）は GAS から月ごとに受け取り、日付に ◇ の印、その日の一覧の上に種類を出す（予定ではないので押せない）
 * ・パパのお弁当（B）：献立サポートが働いている人にだけ GAS が bento を渡す。日付に小さな印。パパ（bentoEdit）は
 *   選んだ日の一覧の上のボタンで付け外しできる（「お弁当予定」シート。LINE のお弁当と同じデータ）。ママは印だけ
 * ・前半は計算だけ（テストで確かめる）、後半が画面の操作
 */
(function (root) {
  'use strict';

  // 女の子の動画と、止まったときの静止画。動画を差し替えるときは、ここだけを直す
  // 10c：カレンダー用のループ動画（机でカレンダーに印を付ける）と、止まったとき用の静止画（動画の最初のコマ）
  var CAL_MEDIA = { video: 'calendar_loop.mp4', poster: 'calendar_poster.jpg' };
  var WHO_CLASS = { '奥様': 'who-wife', '旦那様': 'who-husband', '家族': 'who-family' };
  var WHO_ORDER = ['奥様', '旦那様', '家族'];
  var MONTHS_FR = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
  var DOW_JA = '日月火水木金土';
  // タブ：[見出し, 小さな見出し（デザインのフランス語）, 今日から何日後〜何日後の手前まで]
  var TABS = {
    tomorrow: ['明日の予定', 'Demain', 1, 2],
    week: ['1週間の予定', 'Semaine', 0, 7],        // 今日〜6日後
    month: ['1か月の予定', 'Mois', 0, 31],         // 今日〜30日後
    later: ['それより先', 'Plus tard', 31, null],  // 31日後より先
  };

  // ---- 計算だけ ----
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(y, m, d) { return y + '-' + pad(m) + '-' + pad(d); }
  function parse(s) {
    var m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) } : null;
  }
  function utc(s) { var p = parse(s); return p ? Date.UTC(p.y, p.m - 1, p.d) : NaN; }
  function addDays(s, n) {
    var d = new Date(utc(s) + n * 86400000);
    return ymd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }
  function dow(s) { return new Date(utc(s)).getUTCDay(); }
  function daysIn(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
  function shiftMonth(y, m, delta) {
    var i = y * 12 + (m - 1) + delta;
    return { y: Math.floor(i / 12), m: (i % 12) + 1 };
  }
  /** "2026-11-21" → "11/21" */
  function md(s) { var p = parse(s); return p ? p.m + '/' + p.d : ''; }
  /** "2026-11-21" → "11/21（土）" */
  function mdDow(s) { return md(s) + '（' + DOW_JA.charAt(dow(s)) + '）'; }
  /** "09:05" → "9:05"、'' → allDay（「終日」） */
  function timeLabel(t, allDay) { return t ? String(t).replace(/^0(\d)/, '$1') : allDay; }
  /** 時・分 → "09:05"。時がなければ終日（''） */
  function toTime(hh, mm) { return hh === null || hh === undefined ? '' : pad(hh) + ':' + pad(mm || 0); }

  function sortEvents(list) {
    return list.slice().sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      if (a.time !== b.time) return a.time < b.time ? -1 : 1;
      return 0;
    });
  }

  /** タブで絞り込む。cal はその日（sel）の予定。 */
  function filterTab(events, tab, today, sel) {
    var t = TABS[tab];
    if (!t) return sortEvents(events.filter(function (e) { return e.date === sel; }));
    var from = addDays(today, t[2]);
    var to = t[3] === null ? null : addDays(today, t[3]);
    return sortEvents(events.filter(function (e) { return e.date >= from && (to === null || e.date < to); }));
  }

  /** 月の表のます目。日曜はじまり。予定のある日は、だれの予定かの点（奥様・旦那様・家族の順）。
   *  garbage（{ "yyyy-MM-dd": ["プラ", …] }。16）があれば、ごみの日は gomi に種類（印を付ける）。
   *  bento（{ "yyyy-MM-dd": true }。B）があれば、お弁当の日は bento: true。 */
  function monthCells(y, m, today, sel, events, garbage, bento) {
    var first = ymd(y, m, 1);
    var cells = [];
    for (var i = 0; i < dow(first); i++) cells.push({ blank: true });
    for (var d = 1; d <= daysIn(y, m); d++) {
      var date = ymd(y, m, d);
      var evs = events.filter(function (e) { return e.date === date; });
      cells.push({
        date: date, day: d, dow: dow(date), today: date === today, sel: date === sel, count: evs.length,
        who: WHO_ORDER.filter(function (w) { return evs.some(function (e) { return e.who === w; }); }),
        gomi: (garbage && garbage[date]) || [],
        bento: !!(bento && bento[date]),
      });
    }
    return cells;
  }

  /** 予定を書く・直すときの入力の初めの中身（16）。e があれば、その予定の中身入り（直す）。 */
  function formFor(e, sel, defaultWho) {
    if (!e) return { editId: '', date: sel, title: '', hh: null, mm: null, who: defaultWho, requestId: '' };
    var t = String(e.time || '').match(/^(\d{2}):(\d{2})$/);
    return { editId: e.id, date: e.date, title: e.title, hh: t ? Number(t[1]) : null, mm: t ? Number(t[2]) : null,
             who: e.who, requestId: '' };
  }

  function fill(text, vars) {
    return String(text || '').replace(/\{(\w+)\}/g, function (all, k) {
      return vars && vars[k] !== undefined ? String(vars[k]) : all;
    });
  }

  /** 一覧の見出し。 */
  function listHead(tab, sel) {
    var t = TABS[tab];
    if (t) return { title: t[0], sub: t[1] };
    var p = parse(sel);
    return { title: p.m + '月' + p.d + '日（' + DOW_JA.charAt(dow(sel)) + '）', sub: 'Ce jour' };
  }

  /** 女の子のセリフ（予定を書いた直後などの一言がないとき）。 */
  function bubbleFor(texts, tab, count, sel) {
    if (TABS[tab]) return count ? fill(texts.CAL_RANGE_SOME, { count: count }) : texts.CAL_RANGE_NONE;
    var p = parse(sel);
    return count ? fill(texts.CAL_DAY_SOME, { month: p.m, day: p.d, count: count }) : texts.CAL_DAY_NONE;
  }

  /** 食事予定（D）の欄で目立たせる値（いつもと違いそうな値：いらない・お弁当・外）。 */
  function mealDiff(v) { return ['いらない', 'お弁当', '外'].indexOf(v) >= 0; }

  var logic = { CAL_MEDIA: CAL_MEDIA, addDays: addDays, shiftMonth: shiftMonth, md: md, mdDow: mdDow, timeLabel: timeLabel,
                toTime: toTime, sortEvents: sortEvents, filterTab: filterTab, monthCells: monthCells, listHead: listHead,
                bubbleFor: bubbleFor, fill: fill, formFor: formFor, mealDiff: mealDiff };
  if (typeof module !== 'undefined' && module.exports) { module.exports = logic; return; }
  if (root.KAKEIBO_VIEW !== 'calendar') return;   // テンキーのときは何もしない

  // ---- 画面 ----
  var config = root.KAKEIBO_LIFF_CONFIG || {};
  var EARLY = {   // GAS とつながる前に出す文（ほかのセリフは GAS の messages.gs から）
    NO_CONFIG: '準備中ですわ\n（config.js に LIFF ID と送り先をお書きになって）',
    CONNECT: 'あら、つながりませんでしたわ。\n電波の良いところで開き直してくださいな',
  };
  var $ = function (id) { return document.getElementById(id); };
  var el = {
    cal: $('cal'), bubble: $('calBubble'), video: $('calVideo'), still: $('calStill'), add: $('calAdd'),
    main: $('calMain'), tabs: $('calTabs'), month: $('calMonth'), prev: $('calPrev'), next: $('calNext'),
    monthNum: $('calMonthNum'), monthName: $('calMonthName'), grid: $('calGrid'),
    listTitle: $('calListTitle'), listSub: $('calListSub'), items: $('calItems'),
    confirm: $('calConfirm'), confirmText: $('calConfirmText'), confirmNo: $('calConfirmNo'), confirmYes: $('calConfirmYes'),
    confirmEdit: $('calConfirmEdit'), confirmCancel: $('calConfirmCancel'),
    form: $('calForm'), formDate: $('calFormDate'), date: $('calDate'), title: $('calTitle'), timeText: $('calTimeText'),
    hours: $('calHours'), mins: $('calMins'), allDay: $('calAllDay'), whos: $('calWhos'), save: $('calSave'), back: $('calBack'),
  };
  var state = {
    texts: null, today: '', y: 0, m: 0, sel: '', tab: 'cal', events: {}, defaultWho: '奥様', who: WHO_ORDER,
    garbage: {},  // ごみの日（16）。{ "yyyy-MM-dd": ["プラ", …] }。見た月の分を GAS から受け取って足していく
    bento: {}, bentoOn: false, bentoEdit: false, bentoTexts: {},   // パパのお弁当（B）。GAS が渡したときだけ bentoOn
    meals: {}, mealChoices: null, mealTexts: {},   // 食事予定（D）。{ "yyyy-MM-dd": { p: { 人: [朝, 昼, 晩] }, late, kyu, past } }。GAS が渡したときだけ
    flash: '', flashError: false, confirming: null, confirmStep: '', busy: false,
    form: null,   // { editId（直すときの予定の ID。書くときは ''）, date, title, hh, mm, who, requestId }（formFor）
  };

  // カレンダーの部分を出す（テンキーの部分は calendar.css が隠す）。テンキーの動画は止める
  ['cal-sky', 'cal-aurora', 'cal-fade'].forEach(function (c) { document.querySelector('.' + c).hidden = false; });
  el.cal.hidden = false;
  var keypadVideo = $('video');
  if (keypadVideo) { try { keypadVideo.pause(); keypadVideo.removeAttribute('src'); keypadVideo.load(); } catch (e) { /* なくてもよい */ } }

  // ---- 女の子の動画：再生できない（低電力モードなど）・動きを減らす設定なら、止めて静止画（エラーは出さない） ----
  el.still.src = CAL_MEDIA.poster;
  el.video.poster = CAL_MEDIA.poster;
  function showStill() {
    try { el.video.pause(); } catch (e) { /* 止められなくても静止画を出す */ }
    el.video.hidden = true;
    el.still.hidden = false;
  }
  (function setupVideo() {
    var reduce = root.matchMedia ? root.matchMedia('(prefers-reduced-motion: reduce)') : null;
    if (reduce && reduce.matches) { showStill(); return; }
    el.video.addEventListener('error', showStill);
    el.video.autoplay = true;
    el.video.src = CAL_MEDIA.video;
    try {
      var p = el.video.play();
      if (p && typeof p.catch === 'function') p.catch(showStill);
    } catch (e) { showStill(); }
    if (reduce && reduce.addEventListener) reduce.addEventListener('change', function (e) { if (e.matches) showStill(); });
  })();

  function say(text, isError) {
    el.bubble.textContent = text || '…';
    el.bubble.classList.toggle('error', !!isError);
  }

  function call(body) {
    body.idToken = liff.getIDToken();
    // 見出し（Content-Type）を付けない「単純な送信」にする（GAS の Webアプリが受け取れる形。テンキーと同じ）
    return fetch(config.gasUrl, { method: 'POST', body: JSON.stringify(body), redirect: 'follow' })
      .then(function (res) { return res.json(); });
  }

  function eventList() {
    return Object.keys(state.events).map(function (k) { return state.events[k]; });
  }

  /** GAS から届いた一覧を覚える（その月と今日から先の分は、届いたものに置き換える＝相手が消した予定も消える）。 */
  function merge(r) {
    var month = r.month;
    Object.keys(state.events).forEach(function (id) {
      var e = state.events[id];
      if (e.date.indexOf(month) === 0 || e.date >= state.today) delete state.events[id];
    });
    (r.events || []).forEach(function (e) { state.events[e.id] = e; });
    Object.keys(state.garbage).forEach(function (d) { if (d.indexOf(month) === 0) delete state.garbage[d]; });
    var g = r.garbage || {};
    Object.keys(g).forEach(function (d) { state.garbage[d] = g[d]; });
    if (r.bento) {   // お弁当の日（B）：その月と今日から先の分は、届いたものに置き換える
      state.bentoOn = true;
      Object.keys(state.bento).forEach(function (d) { if (d.indexOf(month) === 0 || d >= state.today) delete state.bento[d]; });
      Object.keys(r.bento).forEach(function (d) { if (r.bento[d]) state.bento[d] = true; });
    }
    if (r.meals) {   // 食事予定（D）：届いた日の分を置き換える
      Object.keys(r.meals).forEach(function (d) { state.meals[d] = r.meals[d]; });
      state.mealChoices = r.mealChoices || state.mealChoices;
      state.mealTexts = r.mealTexts || state.mealTexts;
    }
  }

  function load() {
    var month = state.y + '-' + (state.m < 10 ? '0' : '') + state.m;
    return call({ action: 'liff_cal_list', month: month }).then(function (r) {
      if (!r || !r.ok) { flash((r && r.message) || state.texts.LIFF_FAILED, true); return; }
      merge(r);
      render();
    }).catch(function () { flash(state.texts.LIFF_FAILED, true); });
  }

  function flash(text, isError) {
    state.flash = text;
    state.flashError = !!isError;
    render();
  }

  // ---- カレンダーと一覧 ----
  function render() {
    var formOpen = !!state.form;
    el.main.hidden = formOpen;
    el.form.hidden = !formOpen;
    el.add.hidden = formOpen;
    if (formOpen) { renderForm(); return; }

    Array.prototype.forEach.call(el.tabs.children, function (b) {
      b.setAttribute('aria-selected', b.dataset.tab === state.tab ? 'true' : 'false');
    });
    el.month.hidden = state.tab !== 'cal';
    el.monthNum.textContent = state.m;
    el.monthName.textContent = MONTHS_FR[state.m - 1] + ' ' + state.y;

    var events = eventList();
    el.grid.textContent = '';
    monthCells(state.y, state.m, state.today, state.sel, events, state.garbage, state.bento).forEach(function (c) {
      var b = document.createElement('button');
      b.type = 'button';
      if (c.blank) { b.className = 'cal-cell blank'; b.tabIndex = -1; b.setAttribute('aria-hidden', 'true'); el.grid.appendChild(b); return; }
      b.className = 'cal-cell' + (c.today ? ' today' : '') + (c.sel ? ' sel' : '') + (c.dow === 0 ? ' sun' : c.dow === 6 ? ' sat' : '');
      b.setAttribute('aria-label', state.m + '月' + c.day + '日' + (c.count ? '、予定' + c.count + '件' : '') +
                                   (c.gomi.length ? '、' + c.gomi.join('・') + 'の日' : '') +
                                   (c.bento ? '、' + (state.bentoTexts.ML_BENTO_DAY || 'お弁当の日') : ''));
      if (c.sel) b.setAttribute('aria-current', 'date');
      var num = document.createElement('span');
      num.className = 'cal-num';
      num.textContent = c.day;
      var dots = document.createElement('span');
      dots.className = 'cal-dots';
      c.who.forEach(function (w) {
        var dot = document.createElement('span');
        dot.className = 'cal-dot ' + WHO_CLASS[w];
        dots.appendChild(dot);
      });
      if (c.gomi.length) {   // ごみの日：予定の丸い点とは違う、枠だけのひし形（16）
        var gomi = document.createElement('span');
        gomi.className = 'cal-gomi';
        dots.appendChild(gomi);
      }
      if (c.bento) {   // お弁当の日（B）：小さな四角の印
        var bt = document.createElement('span');
        bt.className = 'cal-bento';
        dots.appendChild(bt);
      }
      b.appendChild(num);
      b.appendChild(dots);
      b.addEventListener('click', function () {
        state.sel = c.date; state.tab = 'cal'; clearFlash(); closeConfirm(); render();
        showList();
      });
      el.grid.appendChild(b);
    });

    var items = filterTab(events, state.tab, state.today, state.sel);
    var head = listHead(state.tab, state.sel);
    el.listTitle.textContent = head.title;
    el.listSub.textContent = head.sub;
    el.items.textContent = '';
    var gomiTypes = state.tab === 'cal' ? (state.garbage[state.sel] || []) : [];
    if (gomiTypes.length) {   // その日のごみ（16）：一覧の上に「プラ」「不燃小物」など。予定ではないので押せない
      var gr = document.createElement('div');
      gr.className = 'cal-gomi-row';
      var gl = document.createElement('span');
      gl.className = 'cal-gomi-label';
      var gi = document.createElement('i');
      gi.className = 'cal-gomi';
      gl.appendChild(gi);
      gl.appendChild(document.createTextNode(state.texts.CAL_GOMI_LABEL || 'ごみの日'));
      gr.appendChild(gl);
      gomiTypes.forEach(function (t) {
        var chipEl = document.createElement('span');
        chipEl.className = 'cal-gomi-chip';
        chipEl.textContent = t;
        gr.appendChild(chipEl);
      });
      el.items.appendChild(gr);
    }
    if (state.tab === 'cal' && state.mealChoices && state.meals[state.sel]) el.items.appendChild(mealBox());   // D：食事予定の欄
    else if (state.tab === 'cal' && state.bentoOn && (state.bento[state.sel] || state.bentoEdit)) el.items.appendChild(bentoRow());
    if (!items.length) {
      var none = document.createElement('div');
      none.className = 'cal-empty';
      none.textContent = state.texts.CAL_EMPTY;
      el.items.appendChild(none);
    }
    items.forEach(function (e) {
      var row = document.createElement('button');
      row.type = 'button';
      row.className = 'cal-item';
      var when = document.createElement('div');
      when.className = 'cal-item-when';
      var date = document.createElement('div');
      date.className = 'cal-item-date';
      date.textContent = md(e.date);
      var time = document.createElement('div');
      time.className = 'cal-item-time';
      time.textContent = timeLabel(e.time, state.texts.CAL_ALL_DAY);
      when.appendChild(date);
      when.appendChild(time);
      var tag = document.createElement('span');
      tag.className = 'cal-tag ' + (WHO_CLASS[e.who] || 'who-family');
      tag.textContent = e.who;
      var title = document.createElement('div');
      title.className = 'cal-item-title';
      title.textContent = e.title;
      row.appendChild(when);
      row.appendChild(tag);
      row.appendChild(title);
      row.addEventListener('click', function () { askAction(e); });
      el.items.appendChild(row);
    });

    if (state.confirming) say(state.confirmStep === 'delete' ? state.texts.CAL_DELETE_BUBBLE : state.texts.CAL_ACTION_BUBBLE);
    else if (state.flash) say(state.flash, state.flashError);
    else say(bubbleFor(state.texts, state.tab, items.length, state.sel));
  }

  function clearFlash() { state.flash = ''; state.flashError = false; }

  /** 選んだ日のお弁当（B）：印と、パパなら付け外しのボタン。 */
  function bentoRow() {
    var on = !!state.bento[state.sel];
    var row = document.createElement('div');
    row.className = 'cal-bento-row';
    var label = document.createElement('span');
    label.className = 'cal-bento-label' + (on ? ' on' : '');
    var mark = document.createElement('i');
    mark.className = 'cal-bento';
    label.appendChild(mark);
    label.appendChild(document.createTextNode(state.bentoTexts.ML_BENTO_DAY || 'お弁当の日'));
    row.appendChild(label);
    if (state.bentoEdit) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'cal-bento-toggle k';
      b.textContent = on ? state.bentoTexts.ML_BENTO_TOGGLE_OFF : state.bentoTexts.ML_BENTO_TOGGLE_ON;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.addEventListener('click', function () { toggleBento(state.sel, !on, b); });
      row.appendChild(b);
    }
    return row;
  }

  /** 選んだ日の食事予定（D）：4人の朝・昼・晩を選ぶ欄（ママもパパも直せる）。締め切りを過ぎた日・給食の日は一言。 */
  function mealBox() {
    var day = state.meals[state.sel];
    var ch = state.mealChoices;
    var T = state.mealTexts;
    var box = document.createElement('div');
    box.className = 'cal-meal';
    var title = document.createElement('div');
    title.className = 'cal-meal-title';
    title.textContent = T.ML_MEAL_TITLE || '食事予定';
    box.appendChild(title);
    if (day.kyu) box.appendChild(mealNote(fill(T.ML_MEAL_KYU || '給食：{name}', { name: day.kyu }), false));
    if (day.late && !day.past) box.appendChild(mealNote(T.ML_MEAL_LATE, true));
    var grid = document.createElement('div');
    grid.className = 'cal-meal-grid';
    grid.appendChild(document.createElement('span'));
    ch.meals.forEach(function (m) {
      var h = document.createElement('span');
      h.className = 'cal-meal-head';
      h.textContent = m;
      grid.appendChild(h);
    });
    ch.people.forEach(function (person) {
      var who = document.createElement('span');
      who.className = 'cal-meal-who';
      who.textContent = person;
      grid.appendChild(who);
      ch.meals.forEach(function (meal, i) {
        var sel = document.createElement('select');
        var cur = (day.p[person] || [])[i] || '';
        sel.className = 'cal-meal-sel' + (mealDiff(cur) ? ' diff' : '');
        sel.setAttribute('aria-label', person + 'の' + meal);
        sel.disabled = !!day.past;
        (i === 1 ? ch.lunch[person] : ch.yesNo).forEach(function (v) {
          var o = document.createElement('option');
          o.value = v;
          o.textContent = v;
          if (v === cur) o.selected = true;
          sel.appendChild(o);
        });
        sel.addEventListener('change', function () { setMeal(state.sel, person, meal, sel.value, sel); });
        grid.appendChild(sel);
      });
    });
    box.appendChild(grid);
    return box;
  }
  function mealNote(text, late) {
    var n = document.createElement('div');
    n.className = 'cal-meal-note' + (late ? ' late' : '');
    n.textContent = text || '';
    return n;
  }
  function setMeal(date, person, meal, value, sel) {
    if (state.busy) { render(); return; }
    state.busy = true;
    sel.setAttribute('aria-busy', 'true');
    call({ action: 'liff_meal_set', date: date, person: person, meal: meal, value: value })
      .then(function (r) {
        state.busy = false;
        if (!r || !r.ok) { flash((r && r.message) || state.texts.LIFF_FAILED, true); return; }
        if (r.day) state.meals[date] = r.day;
        if (person === 'パパ' && meal === '昼') { if (value === 'お弁当') state.bento[date] = true; else delete state.bento[date]; }
        flash(r.message);
      })
      .catch(function () { state.busy = false; flash(state.texts.LIFF_FAILED, true); });
  }

  function toggleBento(date, on, btn) {
    if (state.busy) return;
    state.busy = true;
    btn.setAttribute('aria-busy', 'true');
    call({ action: 'liff_menu_bento', date: date, on: on })
      .then(function (r) {
        state.busy = false;
        if (!r || !r.ok) { flash((r && r.message) || state.texts.LIFF_FAILED, true); return; }
        if (r.on) state.bento[date] = true; else delete state.bento[date];
        flash(r.message);
      })
      .catch(function () { state.busy = false; flash(state.texts.LIFF_FAILED, true); });
  }

  /** 背の低い画面で日付を押したとき、その日の予定の一覧が画面の下に隠れていれば、見えるところまで動かす。 */
  function showList() {
    var box = el.items.getBoundingClientRect();
    if (box.top < root.innerHeight - 40) return;
    var reduce = root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches;
    try { el.items.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' }); } catch (e) { el.items.scrollIntoView(false); }
  }

  function pickTab(tab) {
    state.tab = tab;
    clearFlash();
    closeConfirm();
    render();
  }

  function moveMonth(delta) {
    var n = shiftMonth(state.y, state.m, delta);
    state.y = n.y;
    state.m = n.m;
    var thisMonth = state.today.slice(0, 7) === n.y + '-' + (n.m < 10 ? '0' : '') + n.m;
    state.sel = thisMonth ? state.today : n.y + '-' + (n.m < 10 ? '0' : '') + n.m + '-01';
    clearFlash();
    closeConfirm();
    render();
    load();
  }

  // ---- 予定の行を押したとき：「編集」「消す」を選ぶ（16）。「消す」はもう一度確かめる ----
  function showConfirm(e, step) {
    state.confirming = e;
    state.confirmStep = step;
    var choose = step === 'choose';
    el.confirmText.textContent = fill(choose ? state.texts.CAL_ACTION_CONFIRM : state.texts.CAL_DELETE_CONFIRM,
                                      { date: mdDow(e.date), title: e.title });
    el.confirmNo.hidden = choose;            // 選ぶとき：［編集］［消す］と下に「やめる」
    el.confirmEdit.hidden = !choose;         // 消すのを確かめるとき：［やめる］［消す］（今までどおり）
    el.confirmCancel.hidden = !choose;
    el.confirmYes.className = choose ? 'ghost' : 'gold';
    el.confirm.hidden = false;
    say(choose ? state.texts.CAL_ACTION_BUBBLE : state.texts.CAL_DELETE_BUBBLE);
  }

  function askAction(e) { showConfirm(e, 'choose'); }

  function closeConfirm() {
    state.confirming = null;
    state.confirmStep = '';
    el.confirm.hidden = true;
  }

  function confirmDelete() {
    var e = state.confirming;
    if (!e || state.busy) return;
    if (state.confirmStep === 'choose') { showConfirm(e, 'delete'); return; }
    deleteYes();
  }

  function confirmEdit() {
    var e = state.confirming;
    if (!e || state.busy) return;
    closeConfirm();
    openForm(e);
  }

  function deleteYes() {
    var e = state.confirming;
    if (!e || state.busy) return;
    state.busy = true;
    el.confirmYes.setAttribute('aria-busy', 'true');
    call({ action: 'liff_cal_delete', id: e.id })
      .then(function (r) {
        state.busy = false;
        el.confirmYes.setAttribute('aria-busy', 'false');
        closeConfirm();
        if (r && (r.ok || r.error === 'already' || r.error === 'not_found')) {
          delete state.events[e.id];          // もう消えていた（相手が消した）ときも、表から外す
          flash(r.message);
          return;
        }
        flash((r && r.message) || state.texts.LIFF_FAILED, true);
      })
      .catch(function () {
        state.busy = false;
        el.confirmYes.setAttribute('aria-busy', 'false');
        closeConfirm();
        flash(state.texts.LIFF_FAILED, true);
      });
  }

  // ---- 予定を書く ----
  /** 入力画面を開く。e（予定）を渡すと中身入りで開き、「書き留める」でその予定を書き直す（16）。 */
  function openForm(e) {
    closeConfirm();
    clearFlash();
    var ev = e && e.id ? e : null;   // 「＋ 予定を書く」から呼ばれたとき（押した合図が来る）は新しく書く
    state.form = formFor(ev, state.sel, state.defaultWho);
    el.title.value = state.form.title;
    render();
    say(ev ? state.texts.CAL_EDIT_FORM : state.texts.CAL_FORM);
    root.scrollTo(0, 0);
  }

  function pickDate() {
    var v = el.date.value;
    if (state.form && /^\d{4}-\d{2}-\d{2}$/.test(v)) state.form.date = v;
    renderForm();
  }

  function closeForm() {
    state.form = null;
    render();
  }

  function chip(label, on, onClick) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'cal-chip k';
    b.textContent = label;
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.addEventListener('click', onClick);
    return b;
  }

  function renderForm() {
    var f = state.form;
    el.formDate.textContent = mdDow(f.date);
    if (el.date.value !== f.date) el.date.value = f.date;
    el.timeText.textContent = timeLabel(toTime(f.hh, f.mm), state.texts.CAL_ALL_DAY);
    el.hours.textContent = '';
    for (var h = 0; h < 24; h++) {
      (function (h) {
        el.hours.appendChild(chip(String(h), f.hh === h, function () {
          f.hh = h;
          if (f.mm === null) f.mm = 0;
          renderForm();
        }));
      })(h);
    }
    el.mins.textContent = '';
    for (var mi = 0; mi < 60; mi += 5) {
      (function (mi) {
        el.mins.appendChild(chip(':' + pad(mi), f.hh !== null && f.mm === mi, function () {
          f.mm = mi;
          if (f.hh === null) f.hh = 9;
          renderForm();
        }));
      })(mi);
    }
    el.allDay.setAttribute('aria-pressed', f.hh === null ? 'true' : 'false');
    el.whos.textContent = '';
    state.who.forEach(function (w) {
      el.whos.appendChild(chip(w, f.who === w, function () { f.who = w; renderForm(); }));
    });
    updateSave();
  }

  function updateSave() {
    var ok = !!state.form && el.title.value.trim().length > 0 && !state.busy;
    el.save.classList.toggle('ready', ok);
    el.save.classList.toggle('shine', ok);
    el.save.setAttribute('aria-disabled', ok ? 'false' : 'true');
  }

  function save() {
    var f = state.form;
    if (!f || state.busy || !el.title.value.trim()) return;
    state.busy = true;
    if (!f.requestId) f.requestId = 'c' + Date.now().toString(36) + Math.floor(Math.random() * 1e9).toString(36);
    updateSave();
    var body = { action: f.editId ? 'liff_cal_edit' : 'liff_cal_add', date: f.date, time: toTime(f.hh, f.mm), who: f.who,
                 title: el.title.value.trim(), requestId: f.requestId };
    if (f.editId) body.id = f.editId;
    call(body)
      .then(function (r) {
        state.busy = false;
        if (!r || !r.ok) {
          if (r && f.editId && (r.error === 'not_found' || r.error === 'already')) {   // 相手が消していた
            delete state.events[f.editId];
            state.form = null;
            flash(r.message, true);
            return;
          }
          say((r && r.message) || state.texts.LIFF_FAILED, true);
          if (r && r.error !== 'failed') f.requestId = '';
          updateSave();
          return;
        }
        state.events[r.event.id] = r.event;   // 直したときは同じ ID の予定が置き換わる
        state.form = null;
        state.tab = 'cal';
        state.sel = r.event.date;              // 書いた（直した）日を選んだ状態で、その月を出す
        var p = parse(r.event.date);
        var moved = p.y !== state.y || p.m !== state.m;
        state.y = p.y;
        state.m = p.m;
        flash(r.message);
        root.scrollTo(0, 0);
        if (moved) load();
      })
      .catch(function () {
        state.busy = false;
        say(state.texts.LIFF_FAILED, true);
        updateSave();
      });
  }

  // ---- はじめ ----
  function start(r) {
    state.texts = r.texts;
    state.today = r.today;
    var p = parse(r.today);
    state.y = p.y;
    state.m = p.m;
    state.sel = r.today;
    state.defaultWho = r.defaultWho;
    state.who = r.who || WHO_ORDER;
    state.bentoEdit = !!r.bentoEdit;
    state.bentoTexts = r.bentoTexts || {};
    if (r.bento) {   // お弁当の印の説明（B。献立サポートが働いている人だけ）
      var lg = document.createElement('span');
      var li = document.createElement('i');
      li.className = 'cal-bento';
      lg.appendChild(li);
      lg.appendChild(document.createTextNode(state.bentoTexts.ML_BENTO_DAY || 'お弁当の日'));
      document.querySelector('.cal-legend').appendChild(lg);
    }
    el.title.placeholder = r.texts.CAL_TITLE_PLACEHOLDER;
    merge(r);
    el.tabs.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-tab]');
      if (b) pickTab(b.dataset.tab);
    });
    el.prev.addEventListener('click', function () { moveMonth(-1); });
    el.next.addEventListener('click', function () { moveMonth(1); });
    el.add.addEventListener('click', openForm);
    el.back.addEventListener('click', closeForm);
    el.save.addEventListener('click', save);
    el.title.addEventListener('input', updateSave);
    el.allDay.addEventListener('click', function () { state.form.hh = null; state.form.mm = null; renderForm(); });
    el.confirmNo.addEventListener('click', function () { closeConfirm(); render(); });
    el.confirmCancel.addEventListener('click', function () { closeConfirm(); render(); });
    el.confirmEdit.addEventListener('click', confirmEdit);
    el.confirmYes.addEventListener('click', confirmDelete);
    el.date.addEventListener('change', pickDate);
    el.add.hidden = false;
    render();
  }

  if (!config.liffId || !config.gasUrl || !root.liff) { say(EARLY.NO_CONFIG, true); return; }
  liff.init({ liffId: config.liffId })
    .then(function () {
      if (!liff.isLoggedIn()) { liff.login({ redirectUri: location.href }); return null; }
      return call({ action: 'liff_cal_list' });
    })
    .then(function (r) {
      if (!r) return;
      if (!r.ok) { say(r.message || EARLY.CONNECT, true); return; }
      start(r);
    })
    .catch(function () { say(EARLY.CONNECT, true); });
})(this);
