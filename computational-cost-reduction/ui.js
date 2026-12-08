// ui.js  画面表示
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const fmt = SR.fmtNum;
  const CLS = ['logic', 'add', 'mul', 'div', 'fused'];
  const PRESETS = [
    { name: '標準', S: 1, A: 1, M: 5, D: 30, cpu: 'none', F: 1 },
    { name: '乗算が遅い CPU', S: 1, A: 1, M: 10, D: 40, cpu: 'none', F: 1 },
    { name: 'Intel64 風（lea あり）', S: 1, A: 1, M: 3, D: 25, cpu: 'x86', F: 1 },
    { name: 'ARM64 風（add … lsl あり）', S: 1, A: 1, M: 3, D: 12, cpu: 'arm', F: 2 }
  ];

  let model = null;    // { src, tree, vars, P, steps, final, check }
  let stepper = null;

  // ------------------------------------------------------------
  // 部品
  // ------------------------------------------------------------
  // 式を、演算子を種類ごとに色分けして表示する。focus の部分式は枠で囲む
  function exprDOM(tree, focus, cls) {
    const root = document.createDocumentFragment();
    const stack = [root];
    SR.print(tree, {
      open: function (n) {
        if (n !== focus) return;
        const s = el('span', 'hl' + (cls ? ' ' + cls : ''));
        stack[stack.length - 1].append(s);
        stack.push(s);
      },
      close: function (n) { if (n === focus && stack.length > 1) stack.pop(); },
      text: function (t, c) { stack[stack.length - 1].append(el('span', c, t)); }
    });
    return root;
  }
  function setFormula(host, tree, focus, cls) {
    host.innerHTML = '';
    host.append(exprDOM(tree, focus, cls));
  }
  // 使い回す部分式に名前を付けた書き方（使い回しがなければ何も表示しない）
  function setLetForm(host, tree) {
    host.innerHTML = '';
    const lf = SR.letForm(tree);
    if (!lf.defs.length) return;
    host.append('同じ部分式は 1 回だけ計算: ');
    lf.defs.forEach(function (d) { host.append(el('b', '', d.name + ' = ' + SR.toText(d.tree)), '、 '); });
    host.append('結果 = ', el('b', '', SR.toText(lf.body)));
  }
  const tag = cls => el('span', 'tag ' + cls, SR.CLASS[cls]);

  // 命令列の表。values を渡すと各命令の計算結果の列を付ける
  function insTable(tbl, cost, values) {
    tbl.innerHTML = '';
    const head = el('tr');
    ['', '命令', '種類', 'コスト'].concat(values ? ['値'] : []).forEach(function (h) { head.append(el('th', '', h)); });
    tbl.append(head);
    cost.instrs.forEach(function (x, i) {
      const tr = el('tr');
      const body = el('td', 'mono', x.dst + ' ← ' + x.text);
      if (x.wide) body.append(el('small', '', '64 ビットで計算'));
      const c = el('td');
      c.append(tag(x.cls));
      tr.append(el('td', 'no', String(i + 1)), body, c, el('td', 'r', fmt(x.cost)));
      if (values) tr.append(el('td', 'val', String(values[i])));
      if (values && i === cost.instrs.length - 1) tr.classList.add('res');
      tbl.append(tr);
    });
    if (!cost.instrs.length) {
      const tr = el('tr');
      const td = el('td', 'mono', '結果 = ' + cost.result);
      td.append(el('small', '', '演算は不要'));
      td.colSpan = 2;
      tr.append(el('td', 'no', ''), td, el('td', 'r', '0'));
      if (values) { tr.append(el('td', 'val', String(values.result))); tr.classList.add('res'); }
      tbl.append(tr);
    }
    const tot = el('tr', 'total');
    const lab = el('td', '', '合計');
    lab.colSpan = 3;
    tot.append(lab, el('td', 'r', fmt(cost.total)));
    if (values) tot.append(el('td'));
    tbl.append(tot);
  }
  // 種類ごとの集計の表
  function sumTable(tbl, cost) {
    tbl.innerHTML = '';
    const head = el('tr');
    ['種類', '回数', '1 回のコスト', '小計'].forEach(function (h) { head.append(el('th', '', h)); });
    tbl.append(head);
    CLS.forEach(function (c) {
      if (!cost.counts[c]) return;
      const tr = el('tr'), td = el('td');
      td.append(tag(c));
      tr.append(td, el('td', 'r', String(cost.counts[c])), el('td', 'r', fmt(cost.unit[c])), el('td', 'r', fmt(cost.counts[c] * cost.unit[c])));
      tbl.append(tr);
    });
    const tot = el('tr', 'total');
    const lab = el('td', '', '合計');
    lab.colSpan = 3;
    tot.append(lab, el('td', 'r', fmt(cost.total)));
    tbl.append(tot);
  }
  // 元の式と変形後の式の比較の表
  function cmpTable(tbl, c0, c1) {
    tbl.innerHTML = '';
    const h1 = el('tr'), h2 = el('tr');
    const k = el('th', '', '種類');
    k.rowSpan = 2;
    const a = el('th', '', '元の式'), b = el('th', '', '変形後の式');
    a.colSpan = 2; b.colSpan = 2;
    h1.append(k, a, b);
    ['回数', '小計', '回数', '小計'].forEach(function (h) { h2.append(el('th', '', h)); });
    tbl.append(h1, h2);
    CLS.forEach(function (c) {
      if (!c0.counts[c] && !c1.counts[c]) return;
      const tr = el('tr'), td = el('td');
      td.append(tag(c));
      tr.append(td, el('td', 'r', String(c0.counts[c])), el('td', 'r', fmt(c0.counts[c] * c0.unit[c])),
        el('td', 'r', String(c1.counts[c])), el('td', 'r', fmt(c1.counts[c] * c1.unit[c])));
      tbl.append(tr);
    });
    const tot = el('tr', 'total');
    const x = el('td', 'r', fmt(c0.total)), y = el('td', 'r', fmt(c1.total));
    x.colSpan = 2; y.colSpan = 2;
    tot.append(el('td', '', '合計'), x, y);
    tbl.append(tot);
  }
  // コストの棒グラフ（種類ごとに色分けした積み上げ）
  function bars(host, rows, max) {
    host.innerHTML = '';
    rows.forEach(function (r) {
      const bar = el('div', 'bar');
      CLS.forEach(function (c) {
        const v = r.cost.counts[c] * r.cost.unit[c];
        if (v <= 0) return;
        const seg = el('div', 'seg ' + c);
        seg.style.width = (max > 0 ? v / max * 100 : 0) + '%';
        seg.title = SR.CLASS[c] + ' ' + fmt(v);
        bar.append(seg);
      });
      host.append(el('div', 'lab', r.label), bar, el('div', 'tot', fmt(r.cost.total)));
    });
  }
  function legend(host, P) {
    host.innerHTML = '';
    const list = [['logic', P.S], ['add', P.A], ['mul', P.M], ['div', P.D]];
    if (P.cpu !== 'none') list.push(['fused', P.F]);
    list.forEach(function (x) {
      const s = el('span');
      s.append(el('i', 'dot ' + x[0]), SR.CLASS[x[0]] + '（コスト ' + fmt(x[1]) + '）');
      host.append(s);
    });
    const s = el('span');
    s.append(el('i', 're'), '計算済みの値を使い回す');
    host.append(s);
  }
  const depthNote = cost => '参考: 命令を 1 つずつ順に実行すると合計 ' + fmt(cost.total) +
    '、互いに依存しない命令を同時に実行できる CPU では、依存関係のいちばん長い経路の ' + fmt(cost.depth) + ' が計算時間の目安になります。';

  // 「最初／前／次／最後」の操作ボタン
  function makeStepper(host, count, render) {
    host.innerHTML = '';
    let k = 0;
    const bFirst = el('button', '', '⏮ 最初'), bPrev = el('button', '', '◀ 前');
    const bNext = el('button', 'primary', '次 ▶'), bLast = el('button', '', '最後 ⏭');
    const cnt = el('span', 'count');
    const go = function (n) {
      const prev = k;
      k = Math.max(0, Math.min(count - 1, n));
      render(k, prev);
      bFirst.disabled = bPrev.disabled = k === 0;
      bNext.disabled = bLast.disabled = k === count - 1;
      cnt.textContent = 'ステップ ' + k + ' / ' + (count - 1);
    };
    bFirst.onclick = () => go(0);
    bPrev.onclick = () => go(k - 1);
    bNext.onclick = () => go(k + 1);
    bLast.onclick = () => go(count - 1);
    host.append(bFirst, bPrev, bNext, bLast, cnt);
    go(0);
    return { go: go };
  }

  // ------------------------------------------------------------
  // ② 元の式の計算コスト
  // ------------------------------------------------------------
  function renderOriginal() {
    const s = model.steps[0];
    $('msg1').textContent = '式に現れる演算を 1 つずつ命令に直し、命令ごとのコストを合計します。この式の計算コストは ' + fmt(s.cost.total) + ' です。';
    setFormula($('expr1'), s.tree);
    ExprTree.draw($('tree1'), s.tree, s.cost);
    legend($('legend1'), model.P);
    insTable($('ins1'), s.cost);
    sumTable($('sum1'), s.cost);
    $('depth1').textContent = depthNote(s.cost);
  }

  // ------------------------------------------------------------
  // ③ 式の変形
  // ------------------------------------------------------------
  function deltaText(a, b, kept) {
    const d = el('span', 'delta');
    d.append('計算コスト: ', el('b', '', fmt(a) + ' → ' + fmt(b)));
    if (kept) d.append('（変形なし）');
    else if (b < a - 1e-9) { d.classList.add('down'); d.append('（' + fmt(a - b) + ' 減）'); }
    else if (b > a + 1e-9) { d.classList.add('up'); d.append('（一時的に ' + fmt(b - a) + ' 増えますが、このあとの変形で減ります）'); }
    else d.append('（変わらず）');
    return d;
  }
  // 分数 a / b を小数（小数点以下 digits 桁、切り捨て）で表す
  function decimal(a, b, digits) {
    const q = a * 10n ** BigInt(digits) / b;
    const s = q.toString().padStart(digits + 1, '0');
    return s.slice(0, s.length - digits) + '.' + s.slice(s.length - digits);
  }
  function renderCands(host, s) {
    host.innerHTML = '';
    if (!s.cands) return;
    host.append(el('h3', '', '計算方法の比較（この演算だけのコスト）'));
    const tbl = el('table', 'cands');
    const head = el('tr');
    ['方法', '式', 'コスト', '最長経路', ''].forEach(function (h) { head.append(el('th', '', h)); });
    tbl.append(head);
    s.cands.forEach(function (c) {
      const tr = el('tr', c.chosen ? 'cur' : '');
      const f = el('td');
      const box = el('div', 'formula small');
      box.append(exprDOM(c.tree));
      f.append(box);
      tr.append(el('td', '', c.label), f, el('td', 'r', fmt(c.total)), el('td', 'r', fmt(c.depth)), el('td', '', c.chosen ? '✔ 採用' : ''));
      tbl.append(tr);
    });
    const wrap = el('div', 'tblwrap');
    wrap.append(tbl);
    host.append(wrap);
  }
  function renderMagic(host, s) {
    host.innerHTML = '';
    const mg = s.magic;
    if (!mg) return;
    host.append(el('h3', '', '1/d ≒ c / 2^n となる c と n（32 ビットの符号なし整数の場合）'));
    const box = el('div', 'magic');
    const D = 28;
    box.append('d = ' + mg.d + ' のとき  n = ' + mg.n + '、 c = ⌈2^' + mg.n + ' / ' + mg.d + '⌉ = ' + mg.c, el('br'),
      'c / 2^n = ' + decimal(mg.c, 1n << BigInt(mg.n), D) + '…', el('br'),
      '1 / d   = ' + decimal(1n, mg.d, D) + '…', el('br'),
      el('small', '', '0 〜 4294967295 のどの x についても (x × c) >> n が x ÷ d の商に一致する、最小の n を選んでいます。'));
    host.append(box);
    const det = el('details');
    det.append(el('summary', '', 'c と n の求め方（n を小さい方から順に試す）'));
    const tbl = el('table', 'trace');
    const head = el('tr');
    ['n', 'c = ⌈2^n / d⌉', 'e = d × c − 2^n', 'e × M_d < 2^n ?'].forEach(function (h) { head.append(el('th', '', h)); });
    tbl.append(head);
    mg.trace.forEach(function (t) {
      const tr = el('tr', t.ok ? 'hit' : '');
      tr.append(el('td', '', String(t.n)), el('td', '', String(t.c)), el('td', '', String(t.e)), el('td', '', t.ok ? '成立 → 採用' : '不成立'));
      tbl.append(tr);
    });
    const note = el('p', 'hint', 'M = 4294967295（32 ビットの最大値）、M_d = M − ((M + 1) mod d) = ' + mg.Md +
      '。誤差 e が十分に小さくなり、条件 e × M_d < 2^n が初めて成り立つ n を採用します。');
    const wrap = el('div', 'tblwrap');
    wrap.append(tbl);
    det.append(note, wrap);
    host.append(det);
  }
  function renderStep(k, prevK) {
    const steps = model.steps, s = steps[k], last = steps.length - 1;
    const msg = $('msg2');
    msg.innerHTML = '';
    msg.className = 'explain';
    if (k === 0) {
      msg.append(last === 0
        ? '入力された式です。この式には、計算コストを下げられる変形が見つかりませんでした。'
        : '入力された式です（計算コスト ' + fmt(s.cost.total) + '）。「次 ▶」を押すと、計算コストが小さくなるように式を 1 段階ずつ変形します。');
    } else {
      msg.append(el('span', 'rule' + (s.kept ? ' kept' : ''), s.rule), s.msg, deltaText(steps[k - 1].cost.total, s.cost.total, s.kept));
      if (k === last) {
        msg.classList.add('ok');
        msg.lastChild.append(' これで変形は終わりです。');
      }
    }
    const showBefore = k > 0 && !s.kept;
    $('capBefore').hidden = $('before2').hidden = !showBefore;
    $('capAfter').textContent = k === 0 ? '式' : s.kept ? '式（変形なし）' : '変形後';
    $('capTree2').textContent = showBefore ? '変形後の式の木' : '式の木';
    if (showBefore) setFormula($('before2'), s.prev, s.focusOld, 'old');
    setFormula($('after2'), s.tree, s.focusNew, k === prevK + 1 && !s.kept ? 'new' : '');
    setLetForm($('let2'), s.tree);
    const rows = [{ label: '元の式', cost: steps[0].cost }];
    if (k > 0) rows.push({ label: s.kept ? 'この式' : '変形後', cost: s.cost });
    bars($('bars2'), rows, model.maxCost);
    renderCands($('cands2'), s);
    renderMagic($('magic2'), s);
    ExprTree.draw($('tree2'), s.tree, s.cost, { focus: s.focusNew });
    Array.from($('hist2').querySelectorAll('tbody tr')).forEach(function (tr, i) { tr.classList.toggle('cur', i === k); });
  }
  function buildHistory() {
    const tbl = $('hist2');
    tbl.innerHTML = '';
    const thead = el('thead'), head = el('tr');
    ['', '変形の種類', '式', '計算コスト'].forEach(function (h) { head.append(el('th', '', h)); });
    thead.append(head);
    const body = el('tbody');
    model.steps.forEach(function (s, i) {
      const tr = el('tr', s.kept ? 'kept' : '');
      const f = el('td', 'fx');
      f.append(exprDOM(s.tree));
      const c = el('td', 'ct');
      c.append(el('span', 'mono', fmt(s.cost.total)));
      const m = el('span', 'mini');
      m.style.width = (model.maxCost > 0 ? s.cost.total / model.maxCost * 120 : 0) + 'px';
      c.append(m);
      tr.append(el('td', 'no', String(i)), el('td', 'rl', i === 0 ? '元の式' : s.rule), f, c);
      tr.onclick = () => stepper.go(i);
      body.append(tr);
    });
    tbl.append(thead, body);
  }

  // ------------------------------------------------------------
  // ④ 変形後の計算コスト
  // ------------------------------------------------------------
  function renderFinal() {
    const s0 = model.steps[0], s1 = model.steps[model.steps.length - 1];
    const a = s0.cost.total, b = s1.cost.total;
    const msg = $('msg3');
    msg.className = 'explain';
    if (b < a - 1e-9) {
      msg.classList.add('ok');
      msg.textContent = '計算コストは ' + fmt(a) + ' から ' + fmt(b) + ' に減りました（' + fmt((a - b) / a * 100) + '% 減' +
        (b > 0 ? '、約 ' + fmt(a / b) + ' 倍の速さ' : '、実行時の計算は不要') + '）。';
    } else if (a === 0) {
      msg.textContent = 'この式には演算がないので、計算コストは 0 です。';
    } else {
      msg.textContent = '計算コストは ' + fmt(a) + ' のままです。この式には、いまのコストの設定で得になる変形がありませんでした。';
    }
    setFormula($('expr3'), s1.tree);
    setLetForm($('let3'), s1.tree);
    ExprTree.draw($('tree3'), s1.tree, s1.cost);
    legend($('legend3'), model.P);
    bars($('bars3'), [{ label: '元の式', cost: s0.cost }, { label: '変形後', cost: s1.cost }], Math.max(a, b));
    cmpTable($('cmp3'), s0.cost, s1.cost);
    $('depth3').textContent = '参考: 互いに依存しない命令を同時に実行できる CPU では、依存関係のいちばん長い経路が計算時間の目安になります。' +
      '最長経路は、元の式が ' + fmt(s0.cost.depth) + '、変形後の式が ' + fmt(s1.cost.depth) + ' です。';
    insTable($('ins3'), s1.cost);
  }

  // ------------------------------------------------------------
  // ⑤ 検算
  // ------------------------------------------------------------
  const DEFAULTS = [7, 3, 12, 5, 9, 4, 20, 6];
  function buildCheck() {
    const host = $('ctl4');
    host.innerHTML = '';
    model.inputs = {};
    model.vars.forEach(function (v, i) {
      const lab = el('label', '', v + ' = ');
      const inp = el('input');
      inp.type = 'text';
      inp.inputMode = 'numeric';
      inp.value = String(DEFAULTS[i % DEFAULTS.length]);
      inp.setAttribute('aria-label', v + ' の値');
      inp.oninput = renderCheck;
      lab.append(inp);
      host.append(lab);
      model.inputs[v] = inp;
    });
    if (model.vars.length) {
      const b = el('button', '', '乱数で値を決める');
      b.onclick = function () {
        model.vars.forEach(function (v) {
          const r = Math.random();
          model.inputs[v].value = String(r < 0.5 ? Math.floor(Math.random() * 1000) : Math.floor(Math.random() * 4294967296));
        });
        renderCheck();
      };
      host.append(b, el('span', 'hint', '0 〜 4294967295 の整数を入力できます'));
    } else {
      host.append(el('span', 'hint', 'この式には変数がありません。'));
    }
    const c = model.check;
    $('note4').textContent = c.ok
      ? 'このほかに、0 や 4294967295 などの境界の値と乱数を合わせた ' + c.tested + ' 組の値で、すべてのステップの式が元の式と同じ値になることを確認しています。'
      : '注意: 自動の検査で、元の式と値が一致しない場合が見つかりました（ステップ ' + c.step + '）。';
    renderCheck();
  }
  function runValues(cost, env) {
    const vals = cost.instrs.map(function (x) {
      return x.wide ? SR.evaluate(x.node.a, env) * x.node.c : SR.evaluate(x.node, env);
    });
    return vals;
  }
  function renderCheck() {
    const msg = $('msg4');
    msg.className = 'explain';
    const env = {};
    let bad = null;
    model.vars.forEach(function (v) {
      const t = model.inputs[v].value.trim();
      if (!/^\d+$/.test(t) || BigInt(t) > 4294967295n) bad = v;
      else env[v] = BigInt(t);
    });
    const s0 = model.steps[0], s1 = model.steps[model.steps.length - 1];
    if (bad) {
      msg.classList.add('ng');
      msg.textContent = bad + ' には 0 〜 4294967295 の整数を入力してください。';
      insTable($('run0'), s0.cost); insTable($('run1'), s1.cost);
      return;
    }
    let v0, v1, r0, r1;
    try {
      v0 = SR.evaluate(s0.tree, env); r0 = runValues(s0.cost, env); r0.result = v0;
      v1 = SR.evaluate(s1.tree, env); r1 = runValues(s1.cost, env); r1.result = v1;
    } catch (e) {
      if (!e || !e.divzero) throw e;
      msg.classList.add('ng');
      msg.textContent = 'この値では 0 で割ることになるため、計算できません。';
      insTable($('run0'), s0.cost); insTable($('run1'), s1.cost);
      return;
    }
    insTable($('run0'), s0.cost, r0);
    insTable($('run1'), s1.cost, r1);
    const at = model.vars.length ? model.vars.map(v => v + ' = ' + env[v]).join('、') + ' のとき、' : '';
    if (v0 === v1) {
      msg.classList.add('ok');
      msg.textContent = at + '元の式の値は ' + v0 + '、変形後の式の値も ' + v1 + ' で、一致します。';
    } else {
      msg.classList.add('ng');
      msg.textContent = at + '元の式の値は ' + v0 + '、変形後の式の値は ' + v1 + ' で、一致しません。';
    }
  }

  // ------------------------------------------------------------
  // 入力 → 全体の組み立て
  // ------------------------------------------------------------
  const SECS = ['sec1', 'sec2', 'sec3', 'sec4'];
  function showError(text) {
    const e = $('error');
    e.textContent = text;
    e.hidden = false;
    SECS.forEach(function (id) { $(id).hidden = true; });
    model = null;
  }
  // コストの設定を読む。0 以上の数値でない欄があれば、その欄に印を付けて null を返す
  function readParams() {
    const P = { cpu: $('pCpu').value };
    let bad = false;
    [['S', 'pS'], ['A', 'pA'], ['M', 'pM'], ['D', 'pD'], ['F', 'pF']].forEach(function (x) {
      const inp = $(x[1]);
      const v = Number(inp.value);
      let ok = inp.value.trim() !== '' && isFinite(v) && v >= 0;
      if (x[0] === 'F' && P.cpu === 'none') { ok = true; P.F = 1; }      // 使わない欄は調べない
      else if (ok) P[x[0]] = v;
      inp.classList.toggle('bad', !ok);
      if (!ok) bad = true;
    });
    return bad ? null : P;
  }
  function syncParamUI() {
    const off = $('pCpu').value === 'none';
    $('pFwrap').classList.toggle('off', off);
    $('pF').disabled = off;
    const cur = [$('pS').value, $('pA').value, $('pM').value, $('pD').value, $('pCpu').value, off ? '' : $('pF').value].join('|');
    Array.from($('presets').children).forEach(function (b, i) {
      const p = PRESETS[i];
      b.classList.toggle('on', cur === [p.S, p.A, p.M, p.D, p.cpu, p.cpu === 'none' ? '' : p.F].join('|'));
    });
  }

  function build() {
    $('error').hidden = true;
    syncParamUI();
    const src = $('expr').value;
    const P = readParams();
    if (!P) return;                 // コストの欄を入力している途中。表示はそのままにしておく
    let parsed, r;
    try {
      parsed = SR.parse(src);
      r = SR.optimize(parsed.tree, P);
    } catch (e) {
      if (!e || !e.user) throw e;
      showError(e.pos === undefined ? 'エラー：' + e.message
        : '構文エラー：' + e.message + '\n\n  ' + src + '\n  ' + ' '.repeat(Math.max(0, e.pos)) + '^');
      return;
    }
    model = { src: src, tree: parsed.tree, vars: parsed.vars, P: P, steps: r.steps, final: r.final };
    model.maxCost = r.steps.reduce((m, s) => Math.max(m, s.cost.total), 0);
    model.check = SR.verify(parsed.tree, r.steps, parsed.vars, 300);
    SECS.forEach(function (id) { $(id).hidden = false; });
    renderOriginal();
    buildHistory();
    stepper = makeStepper($('ctl2'), model.steps.length, renderStep);
    renderFinal();
    buildCheck();
  }

  PRESETS.forEach(function (p) {
    const b = el('button', '', p.name + '： ' + [p.S, p.A, p.M, p.D].join(' / ') + (p.cpu === 'none' ? '' : ' ＋ ' + p.F));
    b.title = '論理演算・シフト / 加減算 / 乗算 / 除算' + (p.cpu === 'none' ? '' : ' ＋ シフト付き加算');
    b.onclick = function () {
      $('pS').value = p.S; $('pA').value = p.A; $('pM').value = p.M; $('pD').value = p.D;
      $('pCpu').value = p.cpu; $('pF').value = p.F;
      build();
    };
    $('presets').append(b);
  });
  ['pS', 'pA', 'pM', 'pD', 'pF'].forEach(function (id) { $(id).addEventListener('input', build); });
  $('pCpu').addEventListener('change', build);
  $('btnBuild').onclick = build;
  $('expr').addEventListener('keydown', function (e) { if (e.key === 'Enter') build(); });
  document.querySelectorAll('button.ex').forEach(function (b) {
    b.onclick = function () { $('expr').value = b.textContent; build(); };
  });
  build();
})();
