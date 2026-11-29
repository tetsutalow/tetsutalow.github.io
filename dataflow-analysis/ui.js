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
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const C = DF.circled, S = DF.setText;

  const EXAMPLES = [
    { name: '教科書 リスト 7.5',
      src: 'i=0;\nwhile(i<100){\n  while(s>0){\n    if(p>0){\n      x=y/p;\n    }else{\n      s=s-p;\n    }\n    a=s;\n  }\n  s=s+q;\n  i=i+1;\n  s=s+i;\n  a=s;\n}\n' },
    { name: '1 つの基本ブロック',
      src: 'a = b + c;  // S1\nx = v + z;  // S2\na = a + z;  // S3\n' },
    { name: 'if–else',
      src: 'a = 1;\nb = 2;\nif (a < b) {\n  c = a + b;\n} else {\n  c = a - b;\n  a = 0;\n}\nd = c + a;\n' },
    { name: 'while（合計と平均）',
      src: 'i = 1;\ns = 0;\nwhile (i <= n) {\n  s = s + i;\n  i = i + 1;\n}\nave = s / n;\n' },
    { name: '教科書 図 7.1 風',
      src: 'i = 0;\nwhile (eps > 0.01) {\n  x = q + x;\n  if (q > 0)\n    q = s / q;\n  else\n    q = s;\n  eps = x - y;\n  i++;\n}\nr = x;\n' },
    { name: '最大公約数',
      src: 'while (a != b) {\n  if (a > b) {\n    a = a - b;\n  } else {\n    b = b - a;\n  }\n}\ng = a;\n' },
    { name: 'goto とラベル',
      src: '    j = 10;\n    i = -8;\nl3:\n    i = i+1;\nl4:\n    j = j-1;\n    c = (j!=0);\n    if c then goto l3;\n    j = i/2;\n    c = (i<8);\n    if c then goto l11;\n    i = 2;\nl11:\n    goto l4;\n' }
  ];

  let model = null;      // DF.analyze の結果
  let lay = null;        // FG.layout の結果
  let notation = 'bits'; // 表の表示形式：'bits'（ビット列）か 'sets'（集合）
  let steppers = [];
  let stepper4 = null;

  // フローグラフの文字幅は実測する
  const ctx = document.createElement('canvas').getContext('2d');
  const measure = text => { ctx.font = FG.FONT_SIZE + 'px ' + FG.FONT; return ctx.measureText(text).width; };

  const bname = id => model.blocks[id].name;
  const nums = a => a.map(C).join(',');
  const stmtHTML = no => '<span class="stmt"><span class="n">' + C(no) + '</span> ' + esc(model.stmts[no].label) + '</span>';
  const passName = p => p === 0 ? '初期値' : p + ' 回目';

  // 集合を、いまの表示形式（ビット列／集合）で表す。prev を渡すと、新しく加わった定義を太字にする
  function valHTML(set, prev) {
    const add = new Set(prev ? DF.minus(set, prev) : []);
    if (notation === 'bits') {
      const s = new Set(set);
      let out = '';
      for (let i = 1; i <= model.N; i++) {
        out += add.has(i) ? '<b>1</b>' : s.has(i) ? '1' : '0';
        if (i % 5 === 0 && i < model.N) out += ' ';
      }
      return out;
    }
    if (!set.length) return 'φ';
    return '{' + set.map(d => add.has(d) ? '<b>' + C(d) + '</b>' : C(d)).join(',') + '}';
  }
  const blankHTML = () => notation === 'bits' ? '&nbsp;'.repeat(DF.bitText([], model.N).length) : '&nbsp;';

  function drawGraph(svgId, wrapId, opt) {
    const svg = $(svgId);
    FG.render(svg, lay, model, opt);
    $(wrapId).style.width = (parseFloat(svg.style.maxWidth) + 2) + 'px';
  }

  // ------------------------------------------------------------
  // 「最初／前／次／最後」の操作ボタン
  //   opt.auto : 自動再生と速度のつまみを付ける
  //   opt.skip : 追加の移動ボタン（k → 移動先）
  // ------------------------------------------------------------
  function makeStepper(host, count, render, opt) {
    opt = opt || {};
    host.innerHTML = '';
    let k = 0, shown = -1, timer = null;
    const bFirst = el('button', '', '⏮ 最初'), bPrev = el('button', '', '◀ 前');
    const bNext = el('button', 'primary', '次 ▶'), bLast = el('button', '', '最後 ⏭');
    const cnt = el('span', 'count');
    let bAuto = null, bSkip = null, speed = null;
    const stop = () => { if (timer) { clearTimeout(timer); timer = null; } };
    const go = n => {
      k = Math.max(0, Math.min(count - 1, n));
      render(k, shown);
      shown = k;
      const end = k === count - 1;
      bFirst.disabled = bPrev.disabled = k === 0;
      bNext.disabled = bLast.disabled = end;
      if (bSkip) bSkip.disabled = end;
      if (bAuto) {
        if (end) stop();
        bAuto.disabled = end;
        bAuto.textContent = timer ? '⏸ 停止' : '▶ 自動再生';
      }
      cnt.textContent = 'ステップ ' + (k + 1) + ' / ' + count;
    };
    const manual = n => { stop(); go(n); };
    bFirst.onclick = () => manual(0);
    bPrev.onclick = () => manual(k - 1);
    bNext.onclick = () => manual(k + 1);
    bLast.onclick = () => manual(count - 1);
    host.append(bFirst, bPrev, bNext);
    if (opt.skip) {
      bSkip = el('button', '', opt.skipLabel);
      bSkip.onclick = () => manual(opt.skip(k));
      host.append(bSkip);
    }
    host.append(bLast);
    if (opt.auto) {
      bAuto = el('button', '', '▶ 自動再生');
      const delay = () => [1700, 1150, 750, 450, 220][speed.value - 1];
      const tick = () => {
        timer = null;
        if (k >= count - 1) { go(k); return; }
        timer = setTimeout(tick, delay());
        go(k + 1);
      };
      bAuto.onclick = () => {
        if (timer) { stop(); go(k); }
        else { timer = setTimeout(tick, 200); go(k); }
      };
      host.append(bAuto);
    }
    host.append(cnt);
    if (opt.auto) {
      const lab = el('label', '', '速度 ');
      speed = el('input');
      speed.type = 'range'; speed.min = 1; speed.max = 5; speed.value = 3;
      lab.append(speed);
      host.append(lab);
    }
    if (opt.hint) host.append(el('span', 'hint', opt.hint));
    go(0);
    return { go: manual, refresh: () => go(k), stop: stop, index: () => k };
  }

  // ------------------------------------------------------------
  // ② 文に番号を付け、文ごとの GEN と KILL を求める
  // ------------------------------------------------------------
  function buildSec1() {
    let lines = model.src.split('\n');
    const numsOnLine = lines.map(() => []);
    for (let no = 1; no <= model.N; no++) numsOnLine[DF.lineCol(model.src, model.stmts[no].pos).line].push(no);
    const first = lines.findIndex(l => l.trim() !== '');
    let lastLine = lines.length - 1;
    while (lastLine > first && lines[lastLine].trim() === '') lastLine--;

    const render = function (k) {
      const cur = k + 1, s = model.stmts[cur];

      const box = $('listing');
      box.innerHTML = '';
      for (let i = first; i <= lastLine; i++) {
        const row = el('div', 'ln');
        row.append(el('span', 'lcode', lines[i].replace(/\t/g, '  ')));
        const ns = el('span', 'lnums');
        numsOnLine[i].forEach(function (no) {
          const c = el('span', 'sn', C(no));
          if (no === cur) c.classList.add('cur');
          else if (s.kill.indexOf(no) >= 0) c.classList.add('kill');
          ns.append(c);
        });
        if (numsOnLine[i].indexOf(cur) >= 0) row.classList.add('cur');
        row.append(ns);
        box.append(row);
      }

      let h = '<tr><th>文</th><th>種類</th><th>GEN</th><th>KILL</th></tr>';
      for (let no = 1; no <= model.N; no++) {
        const t = model.stmts[no], done = no <= cur;
        const kind = t.kind === 'def' ? '<span class="tag def">代入</span> <span class="mono">' + esc(t.target) + '</span> を定義'
          : t.kind === 'cond' ? '<span class="tag cond">条件</span> ' + t.ctx
          : t.kind === 'cjump' ? '<span class="tag cond">条件分岐</span> <span class="mono">' + esc(t.dest) + '</span> へ'
          : '<span class="tag jump">分岐</span> <span class="mono">' + esc(t.dest) + '</span> へ';
        h += '<tr' + (no === cur ? ' class="cur"' : '') + '><td>' + stmtHTML(no) + '</td><td>' + kind + '</td>' +
          (done ? '<td class="set">' + S(t.gen) + '</td><td class="set">' + S(t.kill) + '</td>' : '<td class="todo"></td><td class="todo"></td>') + '</tr>';
      }
      $('tblStmt').innerHTML = h;

      h = '<tr><th>変数</th><th>定義点</th></tr>';
      model.vars.forEach(function (v) {
        const d = model.defsOf[v];
        h += '<tr' + (s.kind === 'def' && s.target === v ? ' class="cur"' : '') + '><td class="mono">' + esc(v) + '</td>' +
          (d.length ? '<td class="set">' + nums(d) + '</td>' : '<td class="dimtext">定義なし（使用のみ）</td>') + '</tr>';
      });
      $('tblDefs').innerHTML = h;

      let msg;
      const me = '<b>' + C(cur) + ' ' + esc(s.label) + '</b>';
      if (s.kind === 'def') {
        const v = '<b>' + esc(s.target) + '</b>';
        msg = me + ' は変数 ' + v + ' への代入（定義）なので、GEN[' + C(cur) + '] = ' + S(s.gen) + '。';
        if (s.kill.length) {
          msg += 'プログラム中の ' + v + ' の定義は ' + nums(model.defsOf[s.target]) + ' で、この文が実行されると ' + v +
            ' の値が上書きされて他の定義は無効になるので、KILL[' + C(cur) + '] = ' + S(s.kill) + '。';
        } else {
          msg += v + ' の定義はこの文だけなので、KILL[' + C(cur) + '] = φ。';
        }
      } else if (s.kind === 'cond') {
        msg = me + ' は ' + s.ctx + ' の条件式です。変数を使用するだけで代入（定義）はしないので、GEN[' + C(cur) + '] = φ、KILL[' + C(cur) + '] = φ。';
      } else if (s.kind === 'cjump') {
        msg = me + ' は条件分岐です（条件が成り立てばラベル <b>' + esc(s.dest) + '</b> へ跳び、成り立たなければ次の文へ進む）。' +
          '変数を使用するだけで代入（定義）はしないので、GEN[' + C(cur) + '] = φ、KILL[' + C(cur) + '] = φ。';
      } else {
        msg = me + ' は無条件分岐です（必ずラベル <b>' + esc(s.dest) + '</b> へ跳ぶ）。' +
          '変数の使用も代入（定義）もないので、GEN[' + C(cur) + '] = φ、KILL[' + C(cur) + '] = φ。';
      }
      if (cur === model.N) msg += ' これですべての文の GEN と KILL が求まりました。';
      $('msg1').innerHTML = msg;
      $('msg1').classList.toggle('ok', cur === model.N);
    };
    steppers.push(makeStepper($('ctl1'), model.N, render, {
      hint: (model.unstructured ? '代入文・条件式・goto に上から順に番号を付け（ラベルには付けません）' : '代入文と条件式に上から順に番号を付け') + '、1 文ずつ GEN と KILL を求めます。'
    }));
  }

  // ------------------------------------------------------------
  // ③ 基本ブロックとフローグラフ、ブロックごとの GEN と KILL
  // ------------------------------------------------------------
  const REASON = {
    'start': 'プログラムの先頭',
    'while': 'while の条件（ループの戻り先）',
    'then': '条件が真のときの行き先',
    'else': '条件が偽のときの行き先',
    'body': 'ループ本体の先頭（条件が真のときの行き先）',
    'join': 'if の後の合流点',
    'exit': 'ループを抜けた先（条件が偽のときの行き先）'
  };

  function buildSec2() {
    const nb = model.blocks.length;
    const toExit = new Set(model.edges.filter(e => e.to === DF.EXIT).map(e => e.from));

    const render = function (k) {
      const cur = k - 1;                                 // k = 0 は全体の説明
      drawGraph('graph2', 'wrap2', { cur: cur });

      let h = '<tr><th>基本ブロック</th><th>文</th><th>先頭になる理由</th><th>先行</th><th>後続</th><th>GEN</th><th>KILL</th></tr>';
      model.blocks.forEach(function (b) {
        const preds = (b.id === 0 ? ['入口'] : []).concat(b.preds.map(bname));
        const succs = b.succs.map(bname).concat(toExit.has(b.id) ? ['出口'] : []);
        const reason = b.reasonText ? esc(b.reasonText) : (b.id === 0 && b.reason !== 'start' ? REASON.start + '・' : '') + REASON[b.reason];
        const labels = b.labels.length ? '<span class="lbl">' + esc(b.labels.map(l => l + ':').join(' ')) + '</span><br>' : '';
        h += '<tr' + (b.id === cur ? ' class="cur"' : '') + '><td class="mono"><b>' + esc(b.name) + '</b></td>' +
          '<td>' + labels + b.stmts.map(stmtHTML).join('<br>') + '</td><td>' + reason + '</td>' +
          '<td class="mono">' + preds.join(', ') + '</td><td class="mono">' + succs.join(', ') + '</td>' +
          (b.id <= cur ? '<td class="set">' + S(b.gen) + '</td><td class="set">' + S(b.kill) + '</td>' : '<td class="todo"></td><td class="todo"></td>') + '</tr>';
      });
      $('tblBlock').innerHTML = h;

      let msg;
      if (k === 0) {
        msg = 'プログラムを ' + nb + ' 個の基本ブロック（' + bname(0) + (nb > 1 ? '〜' + bname(nb - 1) : '') + '）に分けました。' +
          '基本ブロックは、途中に分岐も合流もなく必ず続けて実行される文のかたまりです。' +
          (model.unstructured
            ? 'プログラムの先頭、分岐の行き先になる文（goto の行き先のラベルが付いた文）、分岐の直後の文を「先頭」とし、次の先頭の直前までを 1 つのブロックにします（goto や条件分岐はブロックの最後の文になります）。' +
              '実行順にブロックを矢印で結んだものがフローグラフです。goto があるので、ブロックを上から 1 列に並べ、前へ戻る辺を左側、先へ跳ぶ辺を右側に描いています。'
            : 'プログラムの先頭、分岐の行き先になる文、分岐の直後の文を「先頭」とし、次の先頭の直前までを 1 つのブロックにします（条件式はブロックの最後の文になります）。' +
              '実行順にブロックを矢印で結んだものがフローグラフです。') +
          '「次 ▶」でブロックごとの GEN と KILL を求めます。';
      } else {
        const b = model.blocks[cur];
        const B = '<b>' + esc(b.name) + '</b>';
        msg = '基本ブロック ' + B + '（' + nums(b.stmts) + '）：';
        if (!b.defVars.length) {
          msg += '代入文がないので、GEN[' + b.name + '] = φ、KILL[' + b.name + '] = φ。';
        } else {
          msg += b.defVars.map(function (d) {
            const v = '<b>' + esc(d.v) + '</b>';
            return d.inBlock.length > 1
              ? v + ' への代入は ' + nums(d.inBlock) + ' があり、出口まで届くのは最後の ' + C(d.last)
              : v + ' への代入は ' + C(d.last);
          }).join('、') + '。よって GEN[' + b.name + '] = ' + S(b.gen) + '。';
          msg += b.name + ' で代入される変数（' + b.defVars.map(d => esc(d.v)).join(', ') + '）に対するプログラム中のすべての定義は ' + S(b.allDefs) +
            ' で、そこから GEN[' + b.name + '] を除くと KILL[' + b.name + '] = ' + S(b.kill) + '。';
        }
        if (k === nb) msg += ' これですべての基本ブロックの GEN と KILL が求まりました。';
      }
      $('msg2').innerHTML = msg;
      $('msg2').classList.toggle('ok', k === nb);
    };
    steppers.push(makeStepper($('ctl2'), nb + 1, render, { hint: 'フローグラフの入口から順に、基本ブロックを 1 つずつ見ていきます。' }));
  }

  // ------------------------------------------------------------
  // ④ データフロー方程式
  // ------------------------------------------------------------
  const eqIn = b => 'IN[' + b.name + '] = ' + (b.preds.length ? b.preds.map(p => 'OUT[' + bname(p) + ']').join(' ∪ ') : 'φ');
  const eqOut = b => 'OUT[' + b.name + '] = GEN[' + b.name + '] ∪ (IN[' + b.name + '] − KILL[' + b.name + '])';

  function buildSec3() {
    const box = $('eqs');
    box.innerHTML = '';
    model.blocks.forEach(function (b) {
      const pair = el('div', 'pair');
      pair.append(el('div', '', eqIn(b)), el('div', '', eqOut(b)));
      box.append(pair);
    });
    renderTables3();
  }

  function renderTables3() {
    let h = '<tr><th class="corner">基本ブロック</th><th>KILL</th><th>GEN</th></tr>';
    model.blocks.forEach(function (b) {
      h += '<tr><th class="bn">' + esc(b.name) + '</th><td>' + valHTML(b.kill) + '</td><td>' + valHTML(b.gen) + '</td></tr>';
    });
    $('tblGK').innerHTML = h;
    h = '<tr><th class="corner">基本ブロック</th><th>IN</th><th>OUT</th></tr>';
    model.blocks.forEach(function (b) {
      h += '<tr><th class="bn">' + esc(b.name) + '</th><td>' + valHTML(model.history[0].IN[b.id]) + '</td><td>' + valHTML(model.history[0].OUT[b.id]) + '</td></tr>';
    });
    $('tblInit').innerHTML = h;

    const conds = [];
    for (let no = 1; no <= model.N; no++) if (model.stmts[no].kind !== 'def') conds.push(no);
    $('bitHint').textContent = notation === 'bits'
      ? 'ビット列は、左から ' + C(1) + (model.N > 1 ? '〜' + C(model.N) : '') + ' の順に、その定義が集合に含まれていれば 1 としたものです（5 ビットごとに空白で区切っています）。' +
        (conds.length ? (model.unstructured ? '条件式や goto（' : '条件式（') + nums(conds) + '）は定義ではないので、その位置は常に 0 です。' : '')
      : '集合の要素は文の番号（定義点）です。φ は空集合を表します。';
  }

  // ------------------------------------------------------------
  // ⑤ 反復計算
  // ------------------------------------------------------------
  // ビットを 1 つずつ並べた行。marks.add = 新しく加わった定義、marks.cut = KILL で取り除かれた定義
  function bitHeader() {
    let h = '<tr class="hdr"><th></th>';
    for (let i = 1; i <= model.N; i++) h += '<td class="b' + (i % 5 === 0 && i < model.N ? ' g' : '') + '">' + C(i) + '</td>';
    return h + '<td class="set"></td></tr>';
  }
  function bitRow(cls, label, note, set, marks) {
    const s = new Set(set);
    marks = marks || {};
    let h = '<tr class="' + cls + '"><th>' + label + (note ? '<small>' + note + '</small>' : '') + '</th>';
    for (let i = 1; i <= model.N; i++) {
      const c = ['b'];
      if (i % 5 === 0 && i < model.N) c.push('g');
      if (s.has(i)) c.push('on');
      if (marks.cut && marks.cut.has(i)) c.push('cut');
      if (marks.add && marks.add.has(i)) c.push('new');
      h += '<td class="' + c.join(' ') + '">' + (s.has(i) ? 1 : 0) + '</td>';
    }
    return h + '<td class="set">' + S(set) + '</td></tr>';
  }

  function renderHist(st) {
    const nb = model.blocks.length;
    const curPass = st.pass;
    const curB = st.kind === 'block' ? st.b : Infinity;  // 初期化・回の終わりではその回のすべてを表示
    const stepOf = (p, b) => p === 0 ? 0 : 1 + (p - 1) * (nb + 1) + b;
    let h = '<tr><th rowspan="2" class="corner">基本ブロック</th>';
    for (let p = 0; p <= curPass; p++) h += '<th colspan="2"' + (p === curPass ? ' class="passcur"' : '') + '>' + passName(p) + '</th>';
    h += '</tr><tr>';
    for (let p = 0; p <= curPass; p++) h += '<th>IN</th><th>OUT</th>';
    h += '</tr>';
    model.blocks.forEach(function (b) {
      h += '<tr' + (st.kind === 'block' && st.b === b.id ? ' class="rowcur"' : '') + '><th class="bn">' + esc(b.name) + '</th>';
      for (let p = 0; p <= curPass; p++) {
        const done = p < curPass || b.id <= curB;
        ['IN', 'OUT'].forEach(function (key) {
          const cls = ['jump'];
          let inner = blankHTML();
          if (done) {
            const val = model.history[p][key][b.id];
            const prev = p > 0 ? model.history[p - 1][key][b.id] : null;
            if (prev && !DF.same(val, prev)) cls.push('chg');
            if (p === curPass && st.kind === 'block' && st.b === b.id) cls.push('now');
            inner = valHTML(val, prev);
          } else {
            cls.push('todo');
          }
          h += '<td class="' + cls.join(' ') + '" data-step="' + stepOf(p, b.id) + '">' + inner + '</td>';
        });
      }
      h += '</tr>';
    });
    $('tblHist').innerHTML = h;
    const w = $('histWrap');
    w.scrollLeft = w.scrollWidth;
  }

  // 値の変化を「⑤ が加わった」の形で述べる
  function diffText(name, now, prev) {
    const add = DF.minus(now, prev), del = DF.minus(prev, now);
    const parts = [];
    if (add.length) parts.push(nums(add) + ' が加わり');
    if (del.length) parts.push(nums(del) + ' がなくなり');
    return parts.length ? name + ' に ' + parts.join('、') + 'ました' : '';
  }

  function render4(k) {
    const st = model.steps[k];
    const msg = $('msg4');
    msg.classList.remove('ok');

    if (st.kind === 'init') {
      drawGraph('graph4', 'wrap4', {});
      $('calcTitle').textContent = '初期化';
      $('calc').innerHTML = '<div class="calc-eq">IN[B] = φ</div><div class="calc-eq">OUT[B] = GEN[B]</div>' +
        '<p class="calc-note">すべての基本ブロックの IN を空集合に、OUT をそのブロックの GEN にします。下の表の「初期値」がその結果です。</p>';
      msg.innerHTML = '<b>初期化</b>：すべての基本ブロック B について IN[B] = φ、OUT[B] = GEN[B] とします。' +
        '「次 ▶」で 1 回目の計算を、フローグラフの入口のブロック ' + esc(bname(0)) + ' から順に始めます。';
    } else if (st.kind === 'block') {
      const b = model.blocks[st.b];
      const n = b.name;
      drawGraph('graph4', 'wrap4', { cur: b.id, preds: new Set(b.preds) });
      $('calcTitle').textContent = st.pass + ' 回目・基本ブロック ' + n + ' の計算';
      const hdr = bitHeader();
      const op = text => '<tr class="op"><th colspan="' + (model.N + 2) + '"><div class="eqline">' + text + '</div></th></tr>' + hdr;
      const rule = '<tr class="rule"><td colspan="' + (model.N + 2) + '"></td></tr>';
      let h = '<table class="bits">' + op(eqIn(b));
      if (!st.srcs.length) {
        h += bitRow('res', 'IN[' + n + ']', '先行ブロックなし', st.inVal);
      } else {
        st.srcs.forEach(function (s) {
          const note = s.pass === 0 ? '初期値' : s.pass === st.pass ? s.pass + ' 回目の値' : s.pass + ' 回目の値（前の回）';
          h += bitRow('', 'OUT[' + bname(s.p) + ']', note, s.val);
        });
        h += rule + bitRow('res', 'IN[' + n + ']', '', st.inVal, { add: new Set(DF.minus(st.inVal, st.inPrev)) });
      }
      h += op(eqOut(b));
      h += bitRow('', 'IN[' + n + ']', '', st.inVal);
      h += bitRow('r-kill', 'KILL[' + n + ']', '', b.kill);
      h += bitRow('', 'IN[' + n + '] − KILL[' + n + ']', '', st.surv, { cut: new Set(st.inVal.filter(d => b.kill.indexOf(d) >= 0)) });
      h += bitRow('r-gen', 'GEN[' + n + ']', '', b.gen);
      h += rule + bitRow('res', 'OUT[' + n + ']', '', st.outVal, { add: new Set(DF.minus(st.outVal, st.outPrev)) });
      h += '</table><p class="calc-note hint">太枠のビットは' + (st.pass === 1 ? '初期値' : '前の回（' + (st.pass - 1) + ' 回目）') +
        'から新しく加わった定義、赤い 0 は KILL で取り除かれた定義です。</p>';
      $('calc').innerHTML = h;

      let m = '<b>' + st.pass + ' 回目・基本ブロック ' + esc(n) + '</b>：';
      if (!b.preds.length) m += '先行ブロックがないので IN[' + n + '] = φ。';
      else if (b.preds.length === 1) m += '先行ブロック ' + esc(bname(b.preds[0])) + ' の OUT がそのまま IN[' + n + '] になります。';
      else m += '先行ブロック ' + b.preds.map(bname).map(esc).join(', ') + ' の OUT の和集合が IN[' + n + '] になります。';
      m += '続いて OUT[' + n + '] = GEN[' + n + '] ∪ (IN[' + n + '] − KILL[' + n + ']) を計算します。';
      const d = [diffText('IN[' + n + ']', st.inVal, st.inPrev), diffText('OUT[' + n + ']', st.outVal, st.outPrev)].filter(x => x);
      m += d.length ? '<br>→ ' + d.join('。') + '。' : '<br>→ IN[' + n + ']・OUT[' + n + '] とも' + (st.pass === 1 ? '初期値' : '前の回') + 'と同じです。';
      msg.innerHTML = m;
    } else {
      drawGraph('graph4', 'wrap4', {});
      const prevName = st.pass === 1 ? '初期値' : ' ' + (st.pass - 1) + ' 回目';   // 文中に入れる形
      $('calcTitle').textContent = st.pass + ' 回目の結果';
      let h;
      if (st.converged) {
        h = '<p class="calc-note">' + st.pass + ' 回目は' + prevName + 'とまったく同じ値になりました。</p>' +
          '<div class="calc-eq">' + (st.pass === 1 ? '最初から' : (st.pass - 1) + ' 回の計算で') + '収束</div>' +
          '<p class="calc-note">下の表の ' + st.pass + ' 回目の IN・OUT が、各基本ブロックの入口・出口に到達する定義です。</p>';
        msg.innerHTML = '<b>' + st.pass + ' 回目が終了</b>：どの基本ブロックの IN・OUT も' + prevName + 'から変化しませんでした。' +
          'これ以上繰り返しても値は変わらないので、<b>収束</b>です' + (st.pass > 1 ? '（' + (st.pass - 1) + ' 回で収束し、' + st.pass + ' 回目が同じになりました）' : '') + '。' +
          '求まった IN[B] が「基本ブロック B の入口に到達する定義」、OUT[B] が「出口に到達する定義」です。';
        msg.classList.add('ok');
      } else {
        h = '<p class="calc-note">' + prevName.trim() + 'から値が変化した基本ブロック：</p><table><tr><th>基本ブロック</th><th>IN の変化</th><th>OUT の変化</th></tr>';
        st.changed.forEach(function (id) {
          const cell = function (key) {
            const add = DF.minus(model.history[st.pass][key][id], model.history[st.pass - 1][key][id]);
            return add.length ? '<td class="set">' + nums(add) + ' が加わった</td>' : '<td class="dimtext">変化なし</td>';
          };
          h += '<tr><td class="mono"><b>' + esc(bname(id)) + '</b></td>' + cell('IN') + cell('OUT') + '</tr>';
        });
        h += '</table>';
        msg.innerHTML = '<b>' + st.pass + ' 回目が終了</b>：基本ブロック ' + st.changed.map(bname).map(esc).join(', ') + ' の IN・OUT が' + prevName +
          'から変化しました。まだ収束していないので、入口のブロックからもう 1 回計算します。';
      }
      $('calc').innerHTML = h;
    }
    renderHist(st);
  }

  function buildSec4() {
    // 「この回の終わりまで」：次の passEnd のステップへ
    const skip = function (k) {
      for (let i = k + 1; i < model.steps.length; i++) if (model.steps[i].kind === 'passEnd') return i;
      return model.steps.length - 1;
    };
    // ステップを進めても下の表が上下に動かないよう、計算欄の高さを最も大きくなる場合に合わせておく
    const calc = $('calc');
    calc.style.minHeight = '';
    let widest = 1, tallest = 0;
    model.steps.forEach(function (st, i) {
      if (st.kind === 'block' && st.srcs.length > model.steps[widest].srcs.length) widest = i;
    });
    [widest, model.blocks.length + 1].forEach(function (i) {
      render4(i);
      tallest = Math.max(tallest, calc.offsetHeight);
    });
    calc.style.minHeight = tallest + 'px';
    stepper4 = makeStepper($('ctl4'), model.steps.length, render4, { auto: true, skip: skip, skipLabel: 'この回の終わりまで ⏩' });
    steppers.push(stepper4);
    $('tblHist').onclick = function (e) {
      const td = e.target.closest('td[data-step]');
      if (td) stepper4.go(Number(td.dataset.step));
    };
  }

  // ------------------------------------------------------------
  // ⑥ 使用定義連鎖
  // ------------------------------------------------------------
  function buildSec5() {
    const cv = model.vars.filter(v => model.chains.some(c => c.v === v && c.defs.length));  // 連鎖のある変数
    const color = v => FG.PALETTE[cv.indexOf(v) % FG.PALETTE.length];
    const state = { v: null, hover: -1 };

    const draw = function () {
      const arrows = [], rowMark = {};
      model.chains.forEach(function (c, ci) {
        const vi = cv.indexOf(c.v);
        if (vi < 0 || (state.v && state.v !== c.v)) return;
        const hi = state.hover === ci;
        c.defs.forEach(function (d, i) {
          arrows.push({ d: d, u: c.use, color: vi, side: vi % 2 ? 1 : -1, lane: Math.floor(vi / 2), local: c.local[i], hi: hi, dim: state.hover >= 0 && !hi });
          if (hi) rowMark[d] = 'def';
        });
        if (hi) rowMark[c.use] = 'use';
      });
      drawGraph('graph5', 'wrap5', { chains: arrows, rowMark: rowMark });
      document.querySelectorAll('#tblChain tr.use').forEach(function (tr) {
        tr.classList.toggle('off', !!state.v && tr.dataset.v !== state.v);
      });
      document.querySelectorAll('#varChips button').forEach(function (b) {
        b.classList.toggle('on', (b.dataset.v || null) === state.v);
      });
    };

    // 変数の切り替え
    const chips = $('varChips');
    chips.innerHTML = '';
    const all = el('button', '', 'すべて');
    all.onclick = () => { state.v = null; draw(); };
    chips.append(all);
    cv.forEach(function (v) {
      const b = el('button');
      b.dataset.v = v;
      const dot = el('span', 'dot');
      dot.style.background = color(v);
      b.append(dot, document.createTextNode(v));
      b.onclick = () => { state.v = v; draw(); };
      chips.append(b);
    });

    // 表
    let h = '<tr><th>基本ブロック</th><th>使用点</th><th>変数</th><th>届く定義（定義点）</th></tr>';
    let total = 0;
    model.blocks.forEach(function (b) {
      const list = model.chains.map((c, ci) => ({ c: c, ci: ci })).filter(x => x.c.block === b.id);
      const head = '<th class="blk" rowspan="' + Math.max(1, list.length) + '">' + esc(b.name) +
        '<small>入口に届く定義<br>IN[' + esc(b.name) + '] = ' + S(model.result.IN[b.id]) + '</small></th>';
      if (!list.length) {
        h += '<tr>' + head + '<td colspan="3" class="dimtext">変数の使用なし</td></tr>';
        return;
      }
      list.forEach(function (x, i) {
        const c = x.c;
        total += c.defs.length;
        const sameUse = list.filter(y => y.c.use === c.use);
        h += '<tr class="use" data-ci="' + x.ci + '" data-v="' + esc(c.v) + '">' + (i === 0 ? head : '');
        if (sameUse[0] === x) h += '<td rowspan="' + sameUse.length + '">' + stmtHTML(c.use) + '</td>';
        h += '<td class="mono">' + (c.defs.length ? '<span class="dot" style="background:' + color(c.v) + '"></span>' : '') + esc(c.v) + '</td><td>';
        if (c.defs.length) {
          h += c.defs.map((d, j) => '<span class="def">' + stmtHTML(d) + (c.local[j] ? ' <span class="tag loc">ブロック内</span>' : '') + '</span>').join('');
        } else {
          h += '<span class="dimtext">' + (c.hasDefs ? '届く定義なし（代入される前に使用している）' : '定義なし（このプログラムの外で与えられる値）') + '</span>';
        }
        h += '</td></tr>';
      });
    });
    const tbl = $('tblChain');
    tbl.innerHTML = h;
    tbl.querySelectorAll('tr.use').forEach(function (tr) {
      const ci = Number(tr.dataset.ci);
      tr.onmouseenter = () => { state.hover = ci; draw(); };
      tr.onmouseleave = () => { state.hover = -1; draw(); };
    });

    $('msg5').innerHTML = '変数を使用している文（<b>使用点</b>）ごとに、その変数の値を決めた代入文（<b>定義点</b>）を求めます。' +
      '手がかりは、基本ブロックの入口に届く定義 IN[B]（⑤ で求めた解）と、同じブロックの中でそれより前にある代入です。' +
      '定義点と使用点を結んだものが<b>使用定義連鎖</b>（use-define chain）で、この例では ' + total + ' 本できました。';
    draw();
  }

  // ------------------------------------------------------------
  // 表示形式（ビット列／集合）の切り替え
  // ------------------------------------------------------------
  function setNotation(n) {
    notation = n;
    document.querySelectorAll('[data-notation] button').forEach(b => b.classList.toggle('on', b.dataset.n === n));
    if (model) {
      renderTables3();
      if (stepper4) stepper4.refresh();
    }
  }
  document.querySelectorAll('[data-notation]').forEach(function (host) {
    [['bits', 'ビット列'], ['sets', '集合']].forEach(function (p) {
      const b = el('button', '', p[1]);
      b.dataset.n = p[0];
      b.onclick = () => setNotation(p[0]);
      host.append(b);
    });
  });

  // ------------------------------------------------------------
  // 入力 → 全体の組み立て
  // ------------------------------------------------------------
  const SECTIONS = ['sec1', 'sec2', 'sec3', 'sec4', 'sec5'];

  function showError(src, err) {
    const s = DF.normalize(src);
    const lc = DF.lineCol(s, Math.max(0, Math.min(err.pos, s.length)));
    const line = (s.split('\n')[lc.line] || '').replace(/\t/g, ' ');
    const pad = Array.from(line.slice(0, lc.col)).map(ch => ch.charCodeAt(0) > 0xFF ? '　' : ' ').join('');
    const e = $('error');
    e.textContent = '構文エラー（' + (lc.line + 1) + ' 行目）：' + err.message + '\n\n  ' + line + '\n  ' + pad + '^';
    e.hidden = false;
    SECTIONS.forEach(id => { $(id).hidden = true; });
  }

  function build() {
    steppers.forEach(s => s.stop());
    steppers = [];
    stepper4 = null;
    const src = $('src').value;
    $('error').hidden = true;
    try {
      model = DF.analyze(src);
    } catch (e) {
      model = null;
      if (e && e.syntax) { showError(src, e); return; }
      throw e;
    }
    lay = FG.layout(model, measure);
    SECTIONS.forEach(id => { $(id).hidden = false; });
    buildSec1();
    buildSec2();
    buildSec3();
    buildSec4();
    buildSec5();
  }

  $('btnBuild').onclick = build;
  $('src').addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); build(); }
  });
  EXAMPLES.forEach(function (ex) {
    const b = el('button', 'ex', ex.name);
    b.onclick = () => { $('src').value = ex.src; build(); };
    $('examples').append(b);
  });

  $('src').value = EXAMPLES[0].src;
  setNotation('bits');
  build();
})();
