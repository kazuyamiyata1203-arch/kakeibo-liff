/**
 * どの画面を出すか（テンキー／予定カレンダー／献立の画面）を、ページを描く前に決める。
 * ・https://liff.line.me/<LIFF ID>?view=calendar で開くとカレンダー。何も付けなければ今までどおりテンキー
 * ・B：?view=menu（献立の一覧）・?view=recipes（リクエスト・レシピ帳）・?view=stock（在庫）は献立の画面（menu.js）
 * ・LINE は最初、付けた部分を「liff.state」に入れてこのページを開き、liff.init のあとで ?view=calendar の形に開き直す
 *   （LINE の公式ドキュメント「Opening a LIFF app」）。どちらの形でもカレンダーと分かるようにする
 * ・<html data-view="calendar"> にして、style.css・calendar.css で見せる部分を切り替える
 */
(function (root) {
  var VIEWS = ['calendar', 'menu', 'recipes', 'stock'];
  function known(v) { return VIEWS.indexOf(v) >= 0 ? v : ''; }
  function viewOf(search) {
    var q = String(search || '').replace(/^\?/, '');
    var parts = q ? q.split('&') : [];
    for (var i = 0; i < parts.length; i++) {
      var kv = parts[i].split('=');
      var key = decodeURIComponent(kv[0] || '');
      var val = '';
      try { val = decodeURIComponent((kv.slice(1).join('=') || '').replace(/\+/g, ' ')); } catch (e) { val = ''; }
      if (key === 'view' && known(val)) return val;
      var m = key === 'liff.state' ? val.match(/(?:^|[?&])view=([a-z]+)(?:&|#|$)/) : null;
      if (m && known(m[1])) return m[1];
    }
    return 'keypad';
  }

  if (typeof module !== 'undefined' && module.exports) { module.exports = { viewOf: viewOf, VIEWS: VIEWS }; return; }
  var view = viewOf(root.location && root.location.search);
  root.KAKEIBO_VIEW = view;
  root.document.documentElement.setAttribute('data-view', view);
})(this);
