/**
 * 献立の画面（B）。?view=menu（献立の一覧）・?view=recipes（リクエスト・レシピ帳）・?view=stock（在庫）のときだけ動く。
 * データとセリフは GAS（menu_liff.gs・messages.gs の ML_…）から受け取る。このファイルには献立・在庫の中身を書かない。
 * ・ユーザーIDは送らない。テンキーと同じく LIFF の IDトークンを送り、GAS が確かめる（登録した2人だけ）
 * ・献立サポートが「使わない」（「パパだけ」のときのママ）は、GAS が「準備中ですわ」だけを返す
 * ・わが家の写真は、写真の番号を GAS に送って中身（base64）を受け取り、data: の形で出す（公開の URL は使わない）。
 *   外部の写真（レシピのページの写真）は、GAS が渡したときだけ出す
 * ・献立の一覧の「変更」→ レシピ帳が「差し替えを選ぶ」状態になる → 料理を選ぶか、理由だけ書いて Muse にお願いする
 * ・前半は計算だけ（テストで確かめる）、後半が画面の操作
 */
(function (root) {
  'use strict';

  var VIEWS = ['menu', 'recipes', 'stock'];
  var TITLES = { menu: ['Menu', '献立'], recipes: ['Recettes', 'レシピ帳'], stock: ['Réserve', '在庫'] };
  var STATE_CLASS = { '十分': 'ok', '残りわずか': 'low', '切れた': 'out' };
  var PAGE = 20;   // レシピ帳を1回に読み込む件数

  // ---- 計算だけ ----
  function fill(text, vars) {
    return String(text || '').replace(/\{(\w+)\}/g, function (all, k) {
      return vars && vars[k] !== undefined ? String(vars[k]) : all;
    });
  }
  /** "2026-12-15" → "12/15" */
  function md(s) { var m = String(s || '').match(/^\d{4}-(\d{2})-(\d{2})$/); return m ? Number(m[1]) + '/' + Number(m[2]) : ''; }
  /** 写真の出し方：{ home: ID } → 'home'、{ ext: URL } → 'ext'、なし → ''。https でない外部の写真は出さない。 */
  function photoKind(p) {
    if (p && typeof p.home === 'string' && /^[A-Za-z0-9_-]{10,200}$/.test(p.home)) return 'home';
    if (p && typeof p.ext === 'string' && /^https:\/\//.test(p.ext)) return 'ext';
    return '';
  }
  /** 開いてよいリンクか（http・https だけ）。 */
  function safeUrl(u) { return /^https?:\/\//.test(String(u || '')) ? String(u) : ''; }
  /** 在庫の状態の色の名前（十分＝ok・残りわずか＝low・切れた＝out）。 */
  function stateClass(s) { return STATE_CLASS[s] || ''; }
  /** レシピのカードの小さな文字：○の回数・出た回数（0 のものは出さない）。 */
  function recipeMeta(texts, r) {
    var out = [];
    if (r.good) out.push(fill(texts.ML_GOOD, { n: r.good }));
    if (r.count) out.push(fill(texts.ML_COUNT, { n: r.count }));
    return out.join('・');
  }
  /** レシピ帳の続きを足す（同じ行は二重にしない）。 */
  function appendPage(list, items) {
    var seen = {};
    list.forEach(function (x) { seen[x.id] = true; });
    return list.concat((items || []).filter(function (x) { return !seen[x.id]; }));
  }
  /** 在庫の画面の「更新した人・日時」の小さな文字。 */
  function stockBy(texts, it) {
    return it.at || it.by ? fill(texts.ML_STOCK_BY, { day: it.at || '', who: it.by || '' }).trim() : '';
  }

  // 失敗したときの文（GAS につながる前でも出せるよう、画面側に持つ）。原因ごとに分け、最後に［合図］を付ける
  var FAIL_TEXT = {
    network: 'あら、つながりませんでしたわ。\n電波の良いところで開き直してくださいな',
    bad_reply: 'GAS からのお返事を読めませんでしたわ。\n電波ではなく、GAS の受け口の不具合ですの',
    auth: 'ご本人の確認ができませんでしたわ。\nLINE のトークから開き直してくださいな',
    internal: 'GAS の中でエラーが起きましたわ。\n少し待って開き直してくださいな（実行ログに残してあります）',
    screen: '画面の中でエラーが起きましたわ。\n開き直してくださいな',
    other: 'うまくいきませんでしたわ。もう一度どうぞ',
  };
  /** GAS の答え（call の結果）の失敗の種類：network（届かない）・bad_reply（答えが読めない）・not_ready（準備中）・
   *  auth（本人を確かめられない・登録がない・期限切れ・その人はできない）・internal（GAS の中のエラー）・other（入力の誤りなど）。成功なら ''。 */
  function failKind(r) {
    if (r && r.ok) return '';
    var e = r && r.error;
    if (e === 'network' || e === 'bad_reply' || e === 'not_ready') return e;
    if (['auth', 'expired', 'unregistered', 'not_allowed'].indexOf(e) >= 0) return 'auth';
    if (e === 'failed') return 'internal';
    return r ? 'other' : 'bad_reply';
  }
  /** 失敗の文：準備中・権限・入力の誤りは GAS の文（なければ画面の文）、つながらない・読めない・中のエラーは画面の文。［合図］つき。 */
  function failText(r) {
    var kind = failKind(r);
    var code = r && r.error ? String(r.error).slice(0, 20) : 'bad_reply';
    var useGas = kind === 'not_ready' || kind === 'auth' || kind === 'other';
    var text = (useGas && r && typeof r.message === 'string' && r.message) || FAIL_TEXT[kind] || FAIL_TEXT.other;
    return kind === 'not_ready' ? text : text + '\n［' + code + (r && r.status ? ' ' + r.status : '') + '］';
  }
  /** fetch の答えを、必ず { ok, … } の形にする（届かない → network、JSON でない・形が違う → bad_reply）。 */
  function readReply(res, text) {
    var j = null;
    try { j = JSON.parse(text); } catch (e) { j = null; }
    if (!j || typeof j !== 'object' || Array.isArray(j) || typeof j.ok !== 'boolean') {
      return { ok: false, error: 'bad_reply', status: res && res.status ? res.status : 0 };
    }
    return j;
  }

  /** C2：「特別な日にする」の欄のはじめの値（もう特別な日なら、その中身）。 */
  function specialDraft(sp, kinds) {
    var list = kinds && kinds.length ? kinds : ['ごちそう', '決まった料理', '献立いらない'];
    if (sp && list.indexOf(sp.kind) >= 0) return { kind: sp.kind, content: sp.content || '', yearly: !!sp.yearly };
    return { kind: list[0], content: '', yearly: false };
  }
  /** C2：送ってよい中身か（決まった料理は内容が要る）。 */
  function specialReady(draft) {
    return !!draft && !!draft.kind && (draft.kind !== '決まった料理' || !!String(draft.content || '').trim());
  }

  /** D：献立の一覧のいちばん上（次のライフ・締め切り・注文の状態・受け取り）の行。summary がなければ []。 */
  function summaryLines(texts, s) {
    if (!s) return [];
    var out = [fill(texts.ML_LO_NEXT, { day: s.label, range: s.range, n: s.days }),
               s.passed ? fill(texts.ML_LO_DUE_PASSED, { due: s.due }) : fill(texts.ML_LO_DUE, { due: s.due, h: s.hoursLeft }),
               fill(texts.ML_LO_STATE, { state: s.state })];
    if (s.slot) out.push(fill(texts.ML_LO_SLOT, { slot: s.slot }));
    return out;
  }
  /** D：各日の食事予定の文（「朝4・昼3・晩4人」「パパの昼：家／お姉ちゃんの昼：給食」「給食：カレー」）。meals がなければ []。 */
  function mealsLines(texts, m) {
    if (!m) return [];
    var out = [fill(texts.ML_MEALS, m), fill(texts.ML_MEALS_LUNCH, m)];
    if (m.kyu) out.push(fill(texts.ML_MEAL_KYU, { name: m.kyu }));
    return out;
  }

  var logic = { VIEWS: VIEWS, fill: fill, md: md, photoKind: photoKind, safeUrl: safeUrl, stateClass: stateClass,
                summaryLines: summaryLines, mealsLines: mealsLines,
                recipeMeta: recipeMeta, appendPage: appendPage, stockBy: stockBy, specialDraft: specialDraft, specialReady: specialReady,
                failKind: failKind, failText: failText, readReply: readReply, FAIL_TEXT: FAIL_TEXT };
  if (typeof module !== 'undefined' && module.exports) { module.exports = logic; return; }
  if (VIEWS.indexOf(root.KAKEIBO_VIEW) < 0) return;   // テンキー・カレンダーのときは何もしない

  // ---- 画面 ----
  var config = root.KAKEIBO_LIFF_CONFIG || {};
  var EARLY = {
    NO_CONFIG: '準備中ですわ\n（config.js に LIFF ID と送り先をお書きになって）',
    LIFF_INIT: 'LINE の画面を始められませんでしたわ。\nLINE のトークから開き直してくださいな',
  };
  var $ = function (id) { return document.getElementById(id); };
  var el = { root: $('ml'), fr: $('mlFr'), jp: $('mlJp'), tabs: $('mlTabs'), bubble: $('mlBubble'), body: $('mlBody'),
             sheet: $('mlSheet'), sheetBody: $('mlSheetBody') };
  var state = {
    view: root.KAKEIBO_VIEW, texts: {}, busy: false,
    menu: null,                                   // liff_menu_list の答え
    recipes: { list: [], next: 0, sort: 'new', q: '', loaded: false, loading: false, total: 0 },
    stock: null,                                  // liff_stock_list の答え
    swap: null,                                   // 差し替えを選んでいるとき { p, d, label, reason }
    photos: {},                                   // わが家の写真 { ID: data URL }
    flash: '', flashError: false,
  };

  // 献立の画面だけを出す（テンキー・カレンダーの部分は menu.css が隠す）。テンキーの動画は止める
  el.root.hidden = false;
  var keypadVideo = $('video');
  if (keypadVideo) { try { keypadVideo.pause(); keypadVideo.removeAttribute('src'); keypadVideo.load(); } catch (e) { /* なくてもよい */ } }

  function T(k) { return state.texts[k] || ''; }
  function say(text, isError) {
    el.bubble.textContent = text || '…';
    el.bubble.classList.toggle('error', !!isError);
  }
  function flash(text, isError) { state.flash = text; state.flashError = !!isError; say(text, isError); }

  /** GAS に頼む。答えは必ず { ok, … }（届かない＝error: 'network'、読めない＝'bad_reply'）。失敗で止まらない（reject しない）。 */
  function call(body) {
    body.idToken = liff.getIDToken();
    // 見出し（Content-Type）を付けない「単純な送信」（テンキー・カレンダーと同じ）
    return fetch(config.gasUrl, { method: 'POST', body: JSON.stringify(body), redirect: 'follow' })
      .then(function (res) {
        return res.text().then(function (t) { return readReply(res, t); }, function () { return readReply(res, ''); });
      }, function () { return { ok: false, error: 'network' }; });
  }
  /** 画面の中のエラー（描くときの不具合）。電波のせいにしない。 */
  function screenError(e) {
    state.busy = false;
    flash(FAIL_TEXT.screen + '\n［' + String((e && e.message) || e || '').slice(0, 60) + '］', true);
  }

  function node(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null && text !== '') n.textContent = text;
    return n;
  }
  function button(cls, text, onClick) {
    var b = node('button', cls + ' k', text);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  function openUrl(url) {
    var u = safeUrl(url);
    if (!u) return;
    try { liff.openWindow({ url: u, external: false }); } catch (e) { root.location.href = u; }
  }

  // ---- 写真 ----
  var photoQueue = [];
  var photoRunning = 0;
  /** 写真の枠を作る。わが家の写真は GAS に頼んで中身を受け取る（2枚ずつ）。写真がなければ「写真なし」の枠。 */
  function photoBox(p, cls, full) {
    var box = node('div', 'ml-photo ' + (cls || ''));
    var kind = photoKind(p);
    if (!kind) { box.classList.add('none'); box.appendChild(node('span', 'ml-photo-none', 'No photo')); return box; }
    var img = node('img');
    img.alt = '';
    img.decoding = 'async';
    img.addEventListener('error', function () { box.classList.add('none'); img.remove(); box.appendChild(node('span', 'ml-photo-none', 'No photo')); });
    box.appendChild(img);
    if (kind === 'ext') {
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      img.src = p.ext;
      return box;
    }
    var key = p.home + (full ? ':full' : '');
    if (state.photos[key]) { img.src = state.photos[key]; return box; }
    box.classList.add('loading');
    photoQueue.push({ id: p.home, full: !!full, key: key, img: img, box: box });
    pumpPhotos();
    return box;
  }
  function pumpPhotos() {
    while (photoRunning < 2 && photoQueue.length) {
      (function (job) {
        if (state.photos[job.key]) { job.img.src = state.photos[job.key]; job.box.classList.remove('loading'); return; }
        photoRunning++;
        call({ action: 'liff_menu_photo', id: job.id, size: job.full ? 'full' : 'thumb' })
          .then(function (r) {
            if (r && r.ok && /^image\//.test(r.mime) && r.data) {
              state.photos[job.key] = 'data:' + r.mime + ';base64,' + r.data;
              job.img.src = state.photos[job.key];
            } else {
              job.img.dispatchEvent(new Event('error'));
            }
          })
          .catch(function () { job.img.dispatchEvent(new Event('error')); })
          .then(function () { job.box.classList.remove('loading'); photoRunning--; pumpPhotos(); });
      })(photoQueue.shift());
    }
  }

  // ---- 共通：見出し・タブ・下から出る欄 ----
  function renderHead() {
    var t = TITLES[state.view];
    el.fr.textContent = t[0];
    el.jp.textContent = state.swap && state.view === 'recipes' ? T('ML_SWAP') : t[1];
    Array.prototype.forEach.call(el.tabs.children, function (b) {
      b.setAttribute('aria-selected', b.dataset.view === state.view ? 'true' : 'false');
    });
  }
  function closeSheet() { el.sheet.hidden = true; el.sheetBody.textContent = ''; }
  function openSheet(children) {
    el.sheetBody.textContent = '';
    children.forEach(function (c) { if (c) el.sheetBody.appendChild(c); });
    el.sheet.hidden = false;
    el.sheet.scrollTop = 0;
  }

  function go(view) {
    if (VIEWS.indexOf(view) < 0) return;
    if (view !== 'recipes') state.swap = null;
    state.view = view;
    state.flash = '';
    closeSheet();
    root.scrollTo(0, 0);
    show();
  }

  function show() {
    renderHead();
    if (state.view === 'menu') return state.menu ? renderMenu() : loadMenu();
    if (state.view === 'recipes') return state.recipes.loaded ? renderRecipes() : loadRecipes(true);
    if (state.view === 'stock') return state.stock ? renderStock() : loadStock();
  }

  function failed(r) {
    if (failKind(r) === 'not_ready') { notReady(r.message); return; }
    var note = el.body.querySelector('.ml-note');                 // 読み込み中の「…」だけ消す（出ている一覧は残す）
    if (note && el.body.children.length === 1) el.body.textContent = '';
    flash(failText(r), true);
  }
  function notReady(message) {
    el.tabs.hidden = true;
    el.body.textContent = '';
    closeSheet();
    say(message || '準備中ですわ');
  }
  function loadingNote() { el.body.textContent = ''; el.body.appendChild(node('div', 'ml-note', '…')); }

  // ---- 献立の一覧 ----
  function loadMenu() {
    loadingNote();
    return call({ action: 'liff_menu_list' }).then(function (r) {
      if (!r || !r.ok) return failed(r);
      state.texts = r.texts || state.texts;
      state.menu = r;
      renderMenu();
    }).catch(screenError);
  }

  function renderMenu() {
    var r = state.menu;
    el.body.textContent = '';
    if (!state.flash) say(r.blocks.some(function (b) { return b.days && b.days.some(function (d) { return d.name; }); }) ? T('ML_MENU_OPEN') : T('ML_MENU_EMPTY'));
    var sum = summaryLines(state.texts, r.summary);                // D：次のライフ・食事予定の締め切り・注文の状態
    if (sum.length) {
      var top = node('section', 'ml-lo' + (r.summary.passed ? ' passed' : ''));
      sum.forEach(function (s, i) { top.appendChild(node('div', i ? 'ml-lo-line' : 'ml-lo-head', s)); });
      el.body.appendChild(top);
    }
    r.blocks.forEach(function (b) {
      if (b.type === 'thursday') {
        var th = node('section', 'ml-thu');
        var head = node('div', 'ml-thu-head');
        head.appendChild(node('span', 'ml-date', b.label));
        head.appendChild(node('span', 'ml-thu-name', T('ML_THURSDAY')));
        if (b.bento) head.appendChild(node('span', 'ml-chip bento', T('ML_BENTO_DAY')));
        if (b.special) head.appendChild(node('span', 'ml-chip special', b.special.kind));
        th.appendChild(head);
        if (b.special) th.appendChild(node('div', 'ml-special', b.special.text));
        th.appendChild(node('div', 'ml-sub', T('ML_THURSDAY_NOTE')));
        mealsLines(state.texts, b.meals).forEach(function (s) { th.appendChild(node('div', 'ml-meals', s)); });
        if (b.specialEditable) {
          var ta = node('div', 'ml-day-acts');
          ta.appendChild(specialButton(b));
          th.appendChild(ta);
        }
        el.body.appendChild(th);
        return;
      }
      var box = node('section', 'ml-period');
      var h = node('div', 'ml-period-head');
      h.appendChild(node('div', 'ml-period-title', b.label));
      h.appendChild(node('span', 'ml-status st-' + b.status, b.statusLabel));
      box.appendChild(h);
      if (b.note) box.appendChild(node('div', 'ml-sub ml-period-note', b.note));   // C：コープは何日着・承認の期限
      b.days.forEach(function (d) { box.appendChild(dayRow(b, d)); });
      if (b.canApprove) box.appendChild(button('gold ml-approve shine', T('ML_APPROVE'), function () { askApprove(b); }));
      el.body.appendChild(box);
    });
  }

  function dayRow(b, d) {
    var row = node('div', 'ml-day');
    row.appendChild(photoBox(d.name ? d.photo : null, 'small'));
    var main = node('div', 'ml-day-main');
    var top = node('div', 'ml-day-top');
    top.appendChild(node('span', 'ml-date', d.label));
    if (d.bento) top.appendChild(node('span', 'ml-chip bento', T('ML_BENTO_DAY')));
    if (d.dup) top.appendChild(node('span', 'ml-chip dup', d.dup));
    if (d.special) top.appendChild(node('span', 'ml-chip special', d.special.kind));
    main.appendChild(top);
    if (d.special) main.appendChild(node('div', 'ml-special', d.special.text));          // C2：特別な日
    var mark = d.lunch ? T('ML_DINNER_MARK') : '';                                    // E：お昼がある日は「晩：」「昼：」で分ける
    if (!(d.special && d.special.none)) main.appendChild(node('div', 'ml-dish' + (d.name ? '' : ' none'), mark + (d.name || T('ML_NO_DISH'))));
    if (d.name && !(d.special && d.special.none)) {                                    // F：晩ごはんの汁物・副菜（空欄なら出さない）
      if (d.soup) main.appendChild(node('div', 'ml-side', fill(T('ML_SOUP'), { name: d.soup })));
      if (d.side) main.appendChild(node('div', 'ml-side', fill(T('ML_SIDE'), { name: d.side })));
    }
    if (d.prep) main.appendChild(node('div', 'ml-sub', fill(T('ML_PREP'), { prep: d.prep })));
    if (d.name && d.memo) main.appendChild(memoBox(d.memo));                          // F：メモ（たたんでおく）
    var acts = node('div', 'ml-day-acts');
    if (safeUrl(d.url)) acts.appendChild(button('ml-mini', T('ML_RECIPE'), function () { openUrl(d.url); }));
    if (d.changeable) acts.appendChild(button('ml-mini change', T('ML_CHANGE'), function () { startSwap(b, d, '晩'); }));
    if (d.specialEditable) acts.appendChild(specialButton(d));
    if (acts.children.length) main.appendChild(acts);
    if (d.lunch) main.appendChild(lunchBox(b, d));                                     // E：お昼ごはん（評価のボタンはなし）
    mealsLines(state.texts, d.meals).forEach(function (s) { main.appendChild(node('div', 'ml-meals', s)); });   // D：食事予定
    row.appendChild(main);
    return row;
  }

  /** F：料理のメモ（量・取り分け方など）。長いので、たたんでおいて「メモを見る」を押すと開く。 */
  function memoBox(text) {
    var box = node('details', 'ml-memo');
    box.appendChild(node('summary', 'ml-memo-open', T('ML_MEMO_OPEN')));
    box.appendChild(node('div', 'ml-memo-text', text));
    return box;
  }

  /** E：その日のお昼（料理名・被りの印・家で食べる人数・レシピ・変更）。 */
  function lunchBox(b, d) {
    var l = d.lunch;
    var box = node('div', 'ml-lunch');
    var line = node('div', 'ml-dish ml-lunch-dish' + (l.name ? '' : ' none'), T('ML_LUNCH_MARK') + (l.name || T('ML_NO_DISH')));
    box.appendChild(line);
    var sub = [];
    if (l.need) sub.push(fill(T('ML_LUNCH_NEED'), { n: l.need }));
    if (sub.length) box.appendChild(node('div', 'ml-sub', sub.join(' ')));
    if (l.dup) box.appendChild(node('span', 'ml-chip dup', l.dup));
    if (l.name && l.memo) box.appendChild(memoBox(l.memo));                            // F
    var acts = node('div', 'ml-day-acts');
    if (safeUrl(l.url)) acts.appendChild(button('ml-mini', T('ML_RECIPE'), function () { openUrl(l.url); }));
    if (l.changeable) acts.appendChild(button('ml-mini change', T('ML_CHANGE'), function () { startSwap(b, d, '昼'); }));
    if (acts.children.length) box.appendChild(acts);
    return box;
  }

  function askApprove(b) {
    var yes = button('gold', T('ML_APPROVE'), function () {
      if (state.busy) return;
      state.busy = true;
      yes.setAttribute('aria-busy', 'true');
      call({ action: 'liff_menu_approve', p: b.key }).then(function (r) {
        state.busy = false;
        closeSheet();
        state.menu = null;
        flash(r && (r.ok || r.error === 'already') ? r.message : failText(r), !(r && (r.ok || r.error === 'already')));
        loadMenu();
      }).catch(function (e) { closeSheet(); screenError(e); });
    });
    var btns = node('div', 'confirm-buttons');
    btns.appendChild(button('ghost', T('ML_BACK'), closeSheet));
    btns.appendChild(yes);
    openSheet([node('div', 'confirm-text', fill(T('ML_APPROVE_CONFIRM'), { label: b.label })), btns]);
  }

  // ---- 特別な日（C2） ----
  function specialButton(d) {
    return button('ml-mini', T(d.special ? 'ML_SPECIAL_EDIT' : 'ML_SPECIAL'), function () { openSpecial(d); });
  }

  /** 下から出る欄：種類（3つから）・内容・毎年 → 「特別な日」シートへ。もう特別な日なら「外す」も。 */
  function openSpecial(d) {
    var draft = specialDraft(d.special, state.menu && state.menu.specialKinds);
    var kinds = node('div', 'ml-sp-kinds');
    var help = node('div', 'ml-sp-help');
    var HELP = { 'ごちそう': 'ML_SPECIAL_HELP_FEAST', '決まった料理': 'ML_SPECIAL_HELP_FIXED', '献立いらない': 'ML_SPECIAL_HELP_NONE' };
    var content = node('input', 'ml-input');
    content.type = 'text';
    content.maxLength = 30;
    content.placeholder = T('ML_SPECIAL_CONTENT');
    content.value = draft.content;
    var save = button('gold', T('ML_SPECIAL_SAVE'), function () { sendSpecial('liff_special_set', d, draft, save); });
    function paint() {
      Array.prototype.forEach.call(kinds.children, function (k) { k.setAttribute('aria-pressed', k.dataset.kind === draft.kind ? 'true' : 'false'); });
      help.textContent = T(HELP[draft.kind] || '');
      save.disabled = !specialReady(draft);
    }
    ((state.menu && state.menu.specialKinds) || ['ごちそう', '決まった料理', '献立いらない']).forEach(function (k) {
      var b = button('ml-sort', k, function () { draft.kind = k; paint(); });
      b.dataset.kind = k;
      kinds.appendChild(b);
    });
    content.addEventListener('input', function () { draft.content = content.value; paint(); });
    var year = node('label', 'ml-sp-year');
    var box = node('input');
    box.type = 'checkbox';
    box.checked = draft.yearly;
    box.addEventListener('change', function () { draft.yearly = box.checked; });
    year.appendChild(box);
    year.appendChild(node('span', '', T('ML_SPECIAL_YEARLY')));
    var btns = node('div', 'confirm-buttons');
    btns.appendChild(button('ghost', T('ML_BACK'), closeSheet));
    btns.appendChild(save);
    var parts = [node('div', 'confirm-text', fill(T('ML_SPECIAL_TITLE'), { day: d.label })), node('div', 'ml-sub', T('ML_SPECIAL_KIND')),
                 kinds, help, content, year, btns];
    if (d.special) {
      var del = button('link', T('ML_SPECIAL_REMOVE'), function () { sendSpecial('liff_special_del', d, null, del); });
      parts.push(del);
    }
    paint();
    openSheet(parts);
  }

  function sendSpecial(action, d, draft, btn) {
    if (state.busy) return;
    if (draft && !specialReady(draft)) return;
    state.busy = true;
    btn.setAttribute('aria-busy', 'true');
    var body = { action: action, d: d.date };
    if (draft) { body.kind = draft.kind; body.content = String(draft.content || '').trim(); body.yearly = !!draft.yearly; }
    call(body).then(function (r) {
      state.busy = false;
      closeSheet();
      if (!r || !r.ok) { flash(failText(r), true); return; }
      state.menu = null;
      flash(r.message);
      loadMenu();
    }).catch(function (e) { closeSheet(); screenError(e); });
  }

  // ---- 変更（差し替えを選ぶ） ----
  function startSwap(b, d, meal) {
    var m = meal === '昼' ? '昼' : '晩';                                               // E：晩ごはんか昼ごはんか
    state.swap = { p: b.key, d: d.date, m: m, label: d.label + (d.lunch ? ' ' + T(m === '昼' ? 'ML_LUNCH' : 'ML_DINNER') : ''), reason: '' };
    state.view = 'recipes';
    state.flash = '';
    closeSheet();
    root.scrollTo(0, 0);
    show();
  }

  function swapBar() {
    var s = state.swap;
    var bar = node('div', 'ml-swap');
    bar.appendChild(node('div', 'ml-swap-text', s.label));
    var reason = node('textarea', 'ml-input ml-reason');
    reason.maxLength = 200;
    reason.rows = 2;
    reason.placeholder = T('ML_CHANGE_REASON');
    reason.value = s.reason;
    reason.addEventListener('input', function () { s.reason = reason.value; });
    bar.appendChild(reason);
    var btns = node('div', 'confirm-buttons');
    btns.appendChild(button('ghost', T('ML_BACK'), function () { go('menu'); }));
    btns.appendChild(button('gold', T('ML_CHANGE_SEND'), function () { sendSwap(null); }));
    bar.appendChild(btns);
    return bar;
  }

  function sendSwap(dish) {
    var s = state.swap;
    if (!s || state.busy) return;
    state.busy = true;
    var body = { action: 'liff_menu_change', p: s.p, d: s.d, m: s.m || '晩', reason: s.reason || '' };
    if (dish) body.dish = { id: dish.id, name: dish.name };
    call(body).then(function (r) {
      state.busy = false;
      if (!r || !r.ok) { closeSheet(); flash(failText(r), true); return; }
      state.swap = null;
      state.menu = null;
      state.view = 'menu';
      closeSheet();
      root.scrollTo(0, 0);
      renderHead();
      flash(r.message);
      loadMenu();
    }).catch(screenError);
  }

  // ---- レシピ帳 ----
  function loadRecipes(reset) {
    var rc = state.recipes;
    if (rc.loading) return;
    if (reset) { rc.list = []; rc.next = 0; rc.loaded = false; if (!el.body.querySelector('.ml-recipes')) loadingNote(); }
    if (rc.next === null) return;
    rc.loading = true;
    return call({ action: 'liff_recipes', sort: rc.sort, q: rc.q, offset: rc.next, limit: PAGE }).then(function (r) {
      rc.loading = false;
      if (!r || !r.ok) return failed(r);
      if (r.texts) state.texts = r.texts;
      rc.list = appendPage(rc.list, r.items);
      rc.next = r.next;
      rc.total = r.total;
      rc.loaded = true;
      renderRecipes();
    }).catch(function (e) { rc.loading = false; screenError(e); });
  }

  var searchTimer = null;
  var observer = null;
  function renderRecipes() {
    var rc = state.recipes;
    var keepFocus = document.activeElement && document.activeElement.id === 'mlSearch';
    el.body.textContent = '';
    if (state.swap) el.body.appendChild(swapBar());
    if (!state.flash) say(state.swap ? fill(T('ML_CHANGE_PICK'), { day: state.swap.label }) : T('ML_RECIPES_OPEN'));
    var tools = node('div', 'ml-tools');
    var sorts = node('div', 'ml-sorts');
    [['new', 'ML_SORT_NEW'], ['fav', 'ML_SORT_FAV'], ['often', 'ML_SORT_OFTEN']].forEach(function (s) {
      var b = button('ml-sort', T(s[1]), function () { if (rc.sort !== s[0]) { rc.sort = s[0]; loadRecipes(true); } });
      b.setAttribute('aria-pressed', rc.sort === s[0] ? 'true' : 'false');
      sorts.appendChild(b);
    });
    tools.appendChild(sorts);
    var search = node('input', 'ml-input ml-search');
    search.id = 'mlSearch';
    search.type = 'search';
    search.maxLength = 40;
    search.placeholder = T('ML_SEARCH');
    search.value = rc.q;
    search.addEventListener('input', function () {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () { rc.q = search.value.trim(); loadRecipes(true); }, 450);
    });
    tools.appendChild(search);
    el.body.appendChild(tools);

    var grid = node('div', 'ml-recipes');
    rc.list.forEach(function (r) { grid.appendChild(recipeCard(r)); });
    el.body.appendChild(grid);
    if (!rc.list.length) el.body.appendChild(node('div', 'ml-note', T('ML_RECIPES_EMPTY')));
    if (rc.next !== null && rc.list.length) {
      var more = button('ghost ml-more', T('ML_MORE'), function () { loadRecipes(false); });
      el.body.appendChild(more);
      if (root.IntersectionObserver) {   // 下までスクロールしたら続きを読む
        if (observer) observer.disconnect();
        observer = new IntersectionObserver(function (es) { if (es[0].isIntersecting) loadRecipes(false); }, { rootMargin: '200px' });
        observer.observe(more);
      }
    }
    if (keepFocus) { search.focus(); try { search.setSelectionRange(search.value.length, search.value.length); } catch (e) { /* なくてもよい */ } }
  }

  function recipeCard(r) {
    var c = node('button', 'ml-card k');
    c.type = 'button';
    c.appendChild(photoBox(r.photo, 'card'));
    c.appendChild(node('div', 'ml-card-name', r.name));
    var meta = recipeMeta(state.texts, r);
    if (meta) c.appendChild(node('div', 'ml-card-meta', meta));
    c.addEventListener('click', function () { openRecipe(r); });
    return c;
  }

  function openRecipe(r) {
    var parts = [photoBox(r.photo, 'large', true), node('div', 'ml-detail-name', r.name)];
    var dl = node('dl', 'ml-detail');
    function item(label, value) { if (!value) return; dl.appendChild(node('dt', '', label)); dl.appendChild(node('dd', '', value)); }
    item(T('ML_ITEMS'), r.items);
    item(T('ML_HOTCOOK'), r.hotcook);
    parts.push(dl);
    var facts = [r.good ? fill(T('ML_GOOD'), { n: r.good }) : '', r.count ? fill(T('ML_COUNT'), { n: r.count }) : '',
                 r.last ? fill(T('ML_LAST'), { day: md(r.last) }) : ''].filter(Boolean);
    if (facts.length) parts.push(node('div', 'ml-sub ml-facts', facts.join('　')));
    if (safeUrl(r.url)) parts.push(button('ghost ml-wide', T('ML_RECIPE'), function () { openUrl(r.url); }));
    var main = state.swap
      ? button('gold ml-wide shine', T('ML_SWAP'), function () { sendSwap(r); })
      : button('gold ml-wide shine', T('ML_WANT'), function () { want(r, main); });
    parts.push(main);
    parts.push(button('link', T('ML_BACK'), closeSheet));
    openSheet(parts);
  }

  function want(r, btn) {
    if (state.busy) return;
    state.busy = true;
    btn.setAttribute('aria-busy', 'true');
    call({ action: 'liff_recipe_want', id: r.id, name: r.name }).then(function (res) {
      state.busy = false;
      closeSheet();
      flash(res && res.ok ? res.message : failText(res), !(res && res.ok));
    }).catch(function (e) { closeSheet(); screenError(e); });
  }

  // ---- 在庫 ----
  function loadStock() {
    loadingNote();
    return call({ action: 'liff_stock_list' }).then(function (r) {
      if (!r || !r.ok) return failed(r);
      state.texts = r.texts || state.texts;
      state.stock = r;
      renderStock();
    }).catch(screenError);
  }

  function renderStock() {
    var s = state.stock;
    el.body.textContent = '';
    if (!state.flash) say(s.groups.length ? T('ML_STOCK_OPEN') : T('ML_STOCK_EMPTY'));
    s.groups.forEach(function (g) {
      var sec = node('section', 'ml-stock-group');
      sec.appendChild(node('div', 'ml-stock-cat', g.category));
      g.items.forEach(function (it) { sec.appendChild(stockRow(it)); });
      el.body.appendChild(sec);
    });
    el.body.appendChild(stockAdd());
  }

  function stockRow(it) {
    var row = node('div', 'ml-stock-row');
    var name = node('div', 'ml-stock-name');
    name.appendChild(node('div', 'ml-stock-item', it.name));
    var by = stockBy(state.texts, it);
    if (by) name.appendChild(node('div', 'ml-stock-by', by));
    row.appendChild(name);
    var btns = node('div', 'ml-stock-btns');
    state.stock.states.forEach(function (st) {
      var b = button('ml-state ' + stateClass(st), state.stock.labels[st] || st, function () { setStock(it, st); });
      b.setAttribute('aria-pressed', it.state === st ? 'true' : 'false');
      btns.appendChild(b);
    });
    row.appendChild(btns);
    return row;
  }

  function setStock(it, st) {
    if (state.busy || it.state === st) return;
    state.busy = true;
    call({ action: 'liff_stock_set', row: it.row, name: it.name, state: st }).then(function (r) {
      state.busy = false;
      if (!r || !r.ok) { flash(failText(r), true); return; }
      it.state = r.item.state; it.by = r.item.by; it.at = r.item.at;
      state.flash = r.message;
      renderStock();
      say(r.message);
    }).catch(screenError);
  }

  function stockAdd() {
    var s = state.stock;
    var box = node('section', 'ml-add');
    box.appendChild(node('div', 'ml-stock-cat', T('ML_STOCK_ADD')));
    var cat = node('select', 'ml-input');
    cat.setAttribute('aria-label', T('ML_STOCK_CATEGORY'));
    s.categories.forEach(function (c) { var o = node('option', '', c); o.value = c; cat.appendChild(o); });
    var other = node('option', '', T('ML_STOCK_NEW_CATEGORY'));
    other.value = '';
    cat.appendChild(other);
    var newCat = node('input', 'ml-input');
    newCat.type = 'text';
    newCat.maxLength = 20;
    newCat.placeholder = T('ML_STOCK_NEW_CATEGORY');
    newCat.hidden = true;
    cat.addEventListener('change', function () { newCat.hidden = cat.value !== ''; if (!newCat.hidden) newCat.focus(); });
    var name = node('input', 'ml-input');
    name.type = 'text';
    name.maxLength = 30;
    name.placeholder = T('ML_STOCK_NAME');
    var add = button('gold ml-wide', T('ML_STOCK_ADD'), function () {
      var category = cat.value || newCat.value.trim();
      if (!category || !name.value.trim() || state.busy) return;
      state.busy = true;
      add.setAttribute('aria-busy', 'true');
      call({ action: 'liff_stock_add', category: category, name: name.value.trim() }).then(function (r) {
        state.busy = false;
        add.setAttribute('aria-busy', 'false');
        if (!r || !r.ok) { flash(failText(r), true); return; }
        state.stock = null;
        state.flash = r.message;
        loadStock().then(function () { say(r.message); });
      }).catch(screenError);
    });
    [cat, newCat, name, add].forEach(function (n) { box.appendChild(n); });
    return box;
  }

  // ---- はじめ ----
  el.tabs.addEventListener('click', function (e) {
    var b = e.target.closest('button[data-view]');
    if (b) go(b.dataset.view);
  });
  el.sheet.addEventListener('click', function (e) { if (e.target === el.sheet) closeSheet(); });
  renderHead();

  if (!config.liffId || !config.gasUrl || !root.liff) { say(EARLY.NO_CONFIG, true); return; }
  liff.init({ liffId: config.liffId })
    .then(function () {
      if (!liff.isLoggedIn()) { liff.login({ redirectUri: location.href }); return; }
      show();
    })
    .catch(function (e) { say(EARLY.LIFF_INIT + '\n［liff_init ' + String((e && (e.code || e.message)) || '').slice(0, 40) + '］', true); });
})(this);
