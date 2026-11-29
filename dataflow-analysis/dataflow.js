// dataflow.js
// 中核ロジック（画面表示に依存しない部分）
//   tokenize : プログラム文字列 → トークン列（字句解析）
//   parse    : トークン列 → 構文木
//   analyze  : プログラム → 文の番号付け・文ごとの GEN/KILL・基本ブロック・フローグラフ・
//              基本ブロックの GEN/KILL・データフロー方程式の反復解法・使用定義連鎖
(function (global) {
  'use strict';

  function SyntaxErr(message, pos) {
    return { syntax: true, message: message, pos: pos };
  }

  // ---------------------------------------------------------------
  // 集合の演算（集合は文番号の昇順配列で表す）
  // ---------------------------------------------------------------
  const byNum = (x, y) => x - y;
  function union(a, b) {
    const s = new Set(a);
    b.forEach(x => s.add(x));
    return Array.from(s).sort(byNum);
  }
  function minus(a, b) {
    const s = new Set(b);
    return a.filter(x => !s.has(x));
  }
  function same(a, b) {
    return a.length === b.length && a.every((x, i) => x === b[i]);
  }

  // ---------------------------------------------------------------
  // 表示用の文字列
  // ---------------------------------------------------------------
  // 丸数字 ①〜㊿（51 以上は (51) のように表す）
  function circled(n) {
    if (n >= 1 && n <= 20) return String.fromCharCode(0x2460 + n - 1);
    if (n >= 21 && n <= 35) return String.fromCharCode(0x3251 + n - 21);
    if (n >= 36 && n <= 50) return String.fromCharCode(0x32B1 + n - 36);
    return '(' + n + ')';
  }
  // 集合の表記 {①,⑨}（空集合は φ）
  function setText(a) {
    return a.length ? '{' + a.map(circled).join(',') + '}' : 'φ';
  }
  // ビット列の表記。左から ①②③… の順で、5 ビットごとに空白を入れる（教科書 図 7.4 と同じ）
  function bitText(a, n) {
    const s = new Set(a);
    let out = '';
    for (let i = 1; i <= n; i++) {
      out += s.has(i) ? '1' : '0';
      if (i % 5 === 0 && i < n) out += ' ';
    }
    return out;
  }
  // 基本ブロックの名前 A, B, …, Z, A1, B1, …
  function blockName(i) {
    const L = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    return i < 26 ? L[i] : L[i % 26] + Math.floor(i / 26);
  }

  // ---------------------------------------------------------------
  // 字句解析
  //   id  : 変数名      num : 数値      kw : while / if / else
  //   op  : 演算子と区切り記号          eof : 入力の終わり
  // ---------------------------------------------------------------
  const KEYWORDS = { 'while': true, 'if': true, 'else': true };
  const OPS2 = ['++', '--', '+=', '-=', '*=', '/=', '%=', '==', '!=', '<=', '>=', '&&', '||'];
  const OPS1 = '+-*/%<>=!(){};';

  // 全角の英数字・記号（！〜～）は半角として読む
  function normalize(src) {
    return src.replace(/\r\n?/g, '\n').split('').map(function (ch) {
      const c = ch.charCodeAt(0);
      return c >= 0xFF01 && c <= 0xFF5E ? String.fromCharCode(c - 0xFEE0) : ch;
    }).join('');
  }

  function tokenize(src) {
    const s = normalize(src);
    const n = s.length;
    const tokens = [];
    const isIdStart = c => /[\p{L}_$]/u.test(c);
    const isIdPart = c => /[\p{L}\p{N}_$]/u.test(c);
    const isDigit = c => c >= '0' && c <= '9';
    let i = 0;
    while (i < n) {
      const c = s[i];
      if (/\s/.test(c)) { i++; continue; }
      if (c === '/' && s[i + 1] === '/') {              // 行末までのコメント
        while (i < n && s[i] !== '\n') i++;
        continue;
      }
      if (c === '/' && s[i + 1] === '*') {              // /* ... */ のコメント
        const j = s.indexOf('*/', i + 2);
        if (j < 0) throw SyntaxErr('コメント /* が閉じていません。', i);
        i = j + 2;
        continue;
      }
      if (isIdStart(c)) {
        let j = i + 1;
        while (j < n && isIdPart(s[j])) j++;
        const text = s.slice(i, j);
        tokens.push({ type: KEYWORDS[text] ? 'kw' : 'id', text: text, pos: i });
        i = j;
        continue;
      }
      if (isDigit(c) || (c === '.' && i + 1 < n && isDigit(s[i + 1]))) {
        let j = i;
        while (j < n && isDigit(s[j])) j++;
        if (s[j] === '.' && j + 1 < n && isDigit(s[j + 1])) {
          j++;
          while (j < n && isDigit(s[j])) j++;
        }
        tokens.push({ type: 'num', text: s.slice(i, j), pos: i });
        i = j;
        continue;
      }
      const two = s.substr(i, 2);
      if (OPS2.indexOf(two) >= 0) { tokens.push({ type: 'op', text: two, pos: i }); i += 2; continue; }
      if (OPS1.indexOf(c) >= 0) { tokens.push({ type: 'op', text: c, pos: i }); i++; continue; }
      if (c === '[' || c === ']') throw SyntaxErr('配列（[ ]）は使えません。変数はすべて単純変数として書いてください。', i);
      throw SyntaxErr('使えない文字「' + c + '」があります。', i);
    }
    tokens.push({ type: 'eof', text: '', pos: n });
    return tokens;
  }

  // トークンを詰めて並べる。ただし a - -b のように演算子同士がくっついて
  // 別の演算子に見えてしまうところだけ空白を入れる
  function joinTokens(toks) {
    const GLUE = OPS2.concat(['//', '/*']);
    let out = '';
    toks.forEach(function (t) {
      if (out && GLUE.indexOf(out[out.length - 1] + t[0]) >= 0 && OPS1.indexOf(t[0]) >= 0) out += ' ';
      out += t;
    });
    return out;
  }

  // ---------------------------------------------------------------
  // 構文解析（再帰下降）
  //   プログラム → 文*
  //   文   → 変数 = 式 ;  |  変数 op= 式 ;  |  変数 ++ ;  |  変数 -- ;
  //        |  while ( 条件 ) 本体  |  if ( 条件 ) 本体 [ else 本体 ]
  //   本体 → { 文* }  |  文
  //   条件 → 式
  //   式   → || && == != < <= > >= + - * / % と単項 - + !、変数、数値、( 式 )
  // 文末の ; は省略してもよい
  // ---------------------------------------------------------------
  const BINARY = [['||'], ['&&'], ['==', '!='], ['<', '<=', '>', '>='], ['+', '-'], ['*', '/', '%']];
  const ASSIGN = ['=', '+=', '-=', '*=', '/=', '%='];

  function parse(tokens) {
    let p = 0;
    const peek = () => tokens[p];
    const next = () => tokens[p++];
    const isOp = text => tokens[p].type === 'op' && tokens[p].text === text;
    const isKw = text => tokens[p].type === 'kw' && tokens[p].text === text;
    // 「…が必要ですが、」に続ける言い方
    const found = t => t.type === 'eof' ? 'ここでプログラムが終わっています。' : '「' + t.text + '」があります。';

    function expectOp(text, where) {
      if (isOp(text)) return next();
      const t = peek();
      if (text === ')' && t.type === 'op' && ASSIGN.indexOf(t.text) >= 0) {
        throw SyntaxErr('式の中では代入「' + t.text + '」は使えません（等しいかどうかの比較は == です）。', t.pos);
      }
      throw SyntaxErr(where + '「' + text + '」が必要ですが、' + found(t), t.pos);
    }

    function parseExpr(level) {
      if (level === BINARY.length) return parseUnary();
      let left = parseExpr(level + 1);
      while (peek().type === 'op' && BINARY[level].indexOf(peek().text) >= 0) {
        const op = next().text;
        const right = parseExpr(level + 1);
        left = { toks: left.toks.concat([op], right.toks), uses: left.uses.concat(right.uses) };
      }
      return left;
    }
    function parseUnary() {
      const t = peek();
      if (t.type === 'op' && (t.text === '-' || t.text === '+' || t.text === '!')) {
        next();
        const e = parseUnary();
        return { toks: [t.text].concat(e.toks), uses: e.uses };
      }
      return parsePrimary();
    }
    function parsePrimary() {
      const t = peek();
      if (t.type === 'id') {
        next();
        if (isOp('(')) throw SyntaxErr('関数呼び出し ' + t.text + '(…) は使えません。', t.pos);
        return { toks: [t.text], uses: [t.text] };
      }
      if (t.type === 'num') { next(); return { toks: [t.text], uses: [] }; }
      if (isOp('(')) {
        next();
        const e = parseExpr(0);
        expectOp(')', '式の括弧を閉じる');
        return { toks: ['('].concat(e.toks, [')']), uses: e.uses };
      }
      if (t.type === 'eof') throw SyntaxErr('式が途中で終わっています。', t.pos);
      throw SyntaxErr('ここには変数・数値・「(」のいずれかが必要ですが、' + found(t), t.pos);
    }
    function finishExpr(e) {
      return { text: joinTokens(e.toks), uses: Array.from(new Set(e.uses)) };
    }

    function parseCond(word) {
      expectOp('(', word + ' の後に');
      if (isOp(')')) throw SyntaxErr(word + ' の条件式がありません。', peek().pos);
      const start = peek().pos;
      const e = finishExpr(parseExpr(0));
      expectOp(')', word + ' の条件式の後に');
      return { text: e.text, uses: e.uses, pos: start };
    }

    function parseBody(word) {
      if (isOp('{')) {
        next();
        const list = parseStatements(true);
        expectOp('}', word + ' の本体の終わりに');
        return list;
      }
      if (peek().type === 'eof') throw SyntaxErr(word + ' の本体がありません。', peek().pos);
      if (isOp(';')) { next(); return []; }
      return parseStatement();
    }

    // 1 つの文を読み、文のリスト（{ } は中身を展開するので複数になりうる）を返す
    function parseStatement() {
      const t = peek();
      if (isKw('while')) {
        next();
        const cond = parseCond('while');
        return [{ type: 'while', cond: cond, body: parseBody('while'), pos: t.pos }];
      }
      if (isKw('if')) {
        next();
        const cond = parseCond('if');
        const thenPart = parseBody('if');
        let elsePart = null;
        if (isKw('else')) { next(); elsePart = parseBody('else'); }
        return [{ type: 'if', cond: cond, then: thenPart, else: elsePart, pos: t.pos }];
      }
      if (isKw('else')) throw SyntaxErr('この else に対応する if がありません。', t.pos);
      if (isOp('{')) {
        next();
        const list = parseStatements(true);
        expectOp('}', 'ブロックの終わりに');
        return list;
      }
      if (isOp('++') || isOp('--')) {                    // ++i; --i;
        const op = next().text;
        const v = peek();
        if (v.type !== 'id') throw SyntaxErr(op + ' の後には変数が必要です。', v.pos);
        next();
        if (isOp(';')) next();
        return [{ type: 'assign', target: v.text, uses: [v.text], text: op + v.text, pos: t.pos }];
      }
      if (t.type === 'id') {
        next();
        const op = peek();
        if (isOp('++') || isOp('--')) {                  // i++; i--;
          next();
          if (isOp(';')) next();
          return [{ type: 'assign', target: t.text, uses: [t.text], text: t.text + op.text, pos: t.pos }];
        }
        if (op.type === 'op' && ASSIGN.indexOf(op.text) >= 0) {
          next();
          const e = finishExpr(parseExpr(0));
          if (isOp(';')) next();
          const uses = op.text === '=' ? e.uses : Array.from(new Set([t.text].concat(e.uses)));
          return [{ type: 'assign', target: t.text, uses: uses, text: t.text + op.text + e.text, pos: t.pos }];
        }
        throw SyntaxErr('変数 ' + t.text + ' の後には「=」などの代入が必要ですが、' + found(op), op.pos);
      }
      throw SyntaxErr('文は「変数 = 式」・while・if のいずれかで始めますが、' + found(t), t.pos);
    }

    function parseStatements(inBraces) {
      let list = [];
      for (;;) {
        const t = peek();
        if (t.type === 'eof') break;
        if (isOp('}')) {
          if (inBraces) break;
          throw SyntaxErr('対応する「{」のない「}」があります。', t.pos);
        }
        if (isOp(';')) { next(); continue; }             // 空文
        list = list.concat(parseStatement());
      }
      return list;
    }

    return parseStatements(false);
  }

  // ---------------------------------------------------------------
  // 解析全体
  // ---------------------------------------------------------------
  const ENTRY = -1, EXIT = -2;

  function analyze(source) {
    const src = normalize(source);
    const ast = parse(tokenize(src));

    // --- 文に番号を付ける（代入文と条件式。教科書リスト 7.5 と同じ付け方） ---
    const stmts = [null];                                // 1 始まり
    (function number(list) {
      list.forEach(function (s) {
        if (s.type === 'assign') {
          s.no = stmts.length;
          stmts.push({ no: s.no, kind: 'def', target: s.target, uses: s.uses, text: s.text, label: s.text + ';', pos: s.pos });
        } else {
          s.cond.no = stmts.length;
          stmts.push({ no: s.cond.no, kind: 'cond', ctx: s.type, target: null, uses: s.cond.uses, text: s.cond.text, label: s.cond.text, pos: s.pos });
          if (s.type === 'while') number(s.body);
          else { number(s.then); if (s.else) number(s.else); }
        }
      });
    })(ast);
    const N = stmts.length - 1;
    if (N === 0) throw SyntaxErr('文がありません。代入文や while・if を書いてください。', 0);

    // --- 変数ごとの定義点 ---
    const vars = [];                                     // 現れた順
    const defsOf = {};
    const seen = v => { if (!(v in defsOf)) { defsOf[v] = []; vars.push(v); } };
    for (let no = 1; no <= N; no++) {
      const s = stmts[no];
      if (s.kind === 'def') { seen(s.target); defsOf[s.target].push(no); }
      s.uses.forEach(seen);
    }

    // --- 文ごとの GEN と KILL（リスト 7.1） ---
    //   GEN[S]  = {S}
    //   KILL[S] = プログラム中の同じ変数のすべての定義 − {S}
    for (let no = 1; no <= N; no++) {
      const s = stmts[no];
      s.gen = s.kind === 'def' ? [no] : [];
      s.kill = s.kind === 'def' ? minus(defsOf[s.target], [no]) : [];
    }

    // --- 基本ブロックへの分割 ---
    // 構造（文の並び・if・while）をたどりながら、次の文を基本ブロックの先頭にする。
    //   プログラムの先頭 / while の条件（戻り先）/ 分岐の行き先 / if の後の合流点 / ループの出口
    // 条件式は基本ブロックの最後の文になる。
    const blocks = [];
    function newBlock(reason) {
      const b = { id: blocks.length, name: blockName(blocks.length), stmts: [], reason: reason, term: null, preds: [], succs: [] };
      blocks.push(b);
      return b;
    }
    function buildSeq(list, firstReason) {
      const items = [];
      let cur = null, reason = firstReason;
      const open = function () {
        if (!cur) { cur = newBlock(reason); items.push({ type: 'block', block: cur.id }); }
        return cur;
      };
      list.forEach(function (s) {
        if (s.type === 'assign') {
          open().stmts.push(s.no);
        } else if (s.type === 'if') {
          const b = open();
          b.stmts.push(s.cond.no);
          b.term = 'if';
          cur = null;
          const thenSeq = buildSeq(s.then, 'then');
          const elseSeq = buildSeq(s.else || [], 'else');
          items.push({ type: 'if', cond: b.id, then: thenSeq, else: elseSeq, hasElse: !!s.else });
          reason = 'join';
        } else {
          cur = null;
          const h = newBlock('while');
          h.stmts.push(s.cond.no);
          h.term = 'while';
          const body = buildSeq(s.body, 'body');
          items.push({ type: 'while', header: h.id, body: body });
          reason = 'exit';
        }
      });
      return { type: 'seq', items: items };
    }
    const region = buildSeq(ast, 'start');
    const blockOf = [];
    blocks.forEach(b => b.stmts.forEach(no => { blockOf[no] = b.id; stmts[no].block = b.id; }));

    // --- フローグラフの辺 ---
    const edges = [];
    const addEdge = (from, to, label, back) => edges.push({ from: from, to: to, label: label || '', back: !!back });
    function connect(seq, incoming) {
      let pend = incoming;
      seq.items.forEach(function (it) {
        if (it.type === 'block') {
          pend.forEach(e => addEdge(e.from, it.block, e.label));
          pend = [{ from: it.block, label: '' }];
        } else if (it.type === 'if') {
          const t = connect(it.then, pend.map(e => ({ from: e.from, label: 'T' })));
          const f = connect(it.else, pend.map(e => ({ from: e.from, label: 'F' })));
          pend = t.concat(f);
        } else {
          pend.forEach(e => addEdge(e.from, it.header, e.label));
          const out = connect(it.body, [{ from: it.header, label: 'T' }]);
          out.forEach(e => addEdge(e.from, it.header, e.label, true));
          pend = [{ from: it.header, label: 'F' }];
        }
      });
      return pend;
    }
    connect(region, [{ from: ENTRY, label: '' }]).forEach(e => addEdge(e.from, EXIT, e.label));
    edges.forEach(function (e) {
      if (e.from < 0 || e.to < 0) return;
      if (blocks[e.to].preds.indexOf(e.from) < 0) blocks[e.to].preds.push(e.from);
      if (blocks[e.from].succs.indexOf(e.to) < 0) blocks[e.from].succs.push(e.to);
    });
    blocks.forEach(b => { b.preds.sort(byNum); b.succs.sort(byNum); });

    // --- 基本ブロックの GEN と KILL ---
    //   GEN[B]  = ブロックの中で生成され、出口まで到達する定義（各変数への最後の代入）
    //   KILL[B] = ブロックの中で代入される変数に対するプログラム中のすべての定義 − GEN[B]
    blocks.forEach(function (b) {
      const last = {}, order = [];
      b.stmts.forEach(function (no) {
        const s = stmts[no];
        if (s.kind !== 'def') return;
        if (!(s.target in last)) order.push(s.target);
        last[s.target] = no;
      });
      b.gen = order.map(v => last[v]).sort(byNum);
      b.allDefs = order.reduce((acc, v) => union(acc, defsOf[v]), []);
      b.kill = minus(b.allDefs, b.gen);
      b.defVars = order.map(v => ({
        v: v,
        inBlock: b.stmts.filter(no => stmts[no].kind === 'def' && stmts[no].target === v),
        last: last[v],
        all: defsOf[v]
      }));
    });

    // --- データフロー方程式を解く反復アルゴリズム（リスト 7.4） ---
    //   初期化：IN[B] = φ, OUT[B] = GEN[B]
    //   フローグラフの入口から順に
    //     IN[B]  = ∪ OUT[P]   （P は B の直接先行ブロック）
    //     OUT[B] = GEN[B] ∪ (IN[B] − KILL[B])
    //   を、どの IN・OUT も変化しなくなるまで繰り返す
    const IN = blocks.map(() => []);
    const OUT = blocks.map(b => b.gen.slice());
    const snapshot = () => ({ IN: IN.map(s => s.slice()), OUT: OUT.map(s => s.slice()) });
    const history = [snapshot()];                        // history[k] = k 回目を終えた時点の値（0 は初期値）
    const steps = [{ kind: 'init', pass: 0 }];
    let pass = 0, converged = false;
    while (!converged && pass < 200) {
      pass++;
      const changed = [];
      blocks.forEach(function (b) {
        // 先行ブロックの OUT。自分より前に計算済みのものは今回の値、そうでなければ前回の値になる
        const srcs = b.preds.map(p => ({ p: p, val: OUT[p].slice(), pass: p < b.id ? pass : pass - 1 }));
        const inVal = srcs.reduce((acc, s) => union(acc, s.val), []);
        const surv = minus(inVal, b.kill);
        const outVal = union(b.gen, surv);
        const st = {
          kind: 'block', pass: pass, b: b.id, srcs: srcs,
          inPrev: IN[b.id], outPrev: OUT[b.id], inVal: inVal, surv: surv, outVal: outVal,
          inChanged: !same(inVal, IN[b.id]), outChanged: !same(outVal, OUT[b.id])
        };
        if (st.inChanged || st.outChanged) changed.push(b.id);
        IN[b.id] = inVal;
        OUT[b.id] = outVal;
        steps.push(st);
      });
      history.push(snapshot());
      converged = changed.length === 0;
      steps.push({ kind: 'passEnd', pass: pass, changed: changed, converged: converged });
    }
    const result = history[history.length - 1];

    // --- 使用定義連鎖 ---
    // 各使用点について、基本ブロックの IN と、ブロック内でそれより前にある定義から、届く定義を求める
    const chains = [];
    blocks.forEach(function (b) {
      let reach = result.IN[b.id].map(d => ({ d: d, local: false }));
      b.stmts.forEach(function (no) {
        const s = stmts[no];
        s.uses.forEach(function (v) {
          const hit = reach.filter(r => stmts[r.d].target === v);
          chains.push({ block: b.id, use: no, v: v, defs: hit.map(r => r.d), local: hit.map(r => r.local), hasDefs: defsOf[v].length > 0 });
        });
        if (s.kind === 'def') {
          reach = reach.filter(r => stmts[r.d].target !== s.target);
          reach.push({ d: no, local: true });
          reach.sort((x, y) => x.d - y.d);
        }
      });
    });

    return {
      src: src, ast: ast, stmts: stmts, N: N, vars: vars, defsOf: defsOf,
      blocks: blocks, blockOf: blockOf, region: region, edges: edges,
      history: history, steps: steps, passes: pass, converged: converged, result: result,
      chains: chains
    };
  }

  // 文字位置 → 行と桁（0 始まり）
  function lineCol(src, pos) {
    const before = src.slice(0, pos).split('\n');
    return { line: before.length - 1, col: before[before.length - 1].length };
  }

  global.DF = {
    tokenize: tokenize, parse: parse, analyze: analyze, normalize: normalize, lineCol: lineCol,
    circled: circled, setText: setText, bitText: bitText, blockName: blockName,
    union: union, minus: minus, same: same, ENTRY: ENTRY, EXIT: EXIT
  };
})(typeof window !== 'undefined' ? window : globalThis);
