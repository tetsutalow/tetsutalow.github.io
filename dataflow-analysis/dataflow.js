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
  //   id  : 変数名・ラベル名   num : 数値   kw : while / if / else / goto / then
  //   op  : 演算子と区切り記号              eof : 入力の終わり
  // ---------------------------------------------------------------
  const KEYWORDS = { 'while': true, 'if': true, 'else': true, 'goto': true, 'then': true };
  const OPS2 = ['++', '--', '+=', '-=', '*=', '/=', '%=', '==', '!=', '<=', '>=', '&&', '||'];
  const OPS1 = '+-*/%<>=!(){};:';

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
  //        |  goto ラベル ;  |  if 条件 then goto ラベル ;  |  if ( 条件 ) goto ラベル ;
  //        |  ラベル : 文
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

    // goto の後のラベル名（と、省略できる ;）
    function parseTarget() {
      const l = peek();
      if (l.type !== 'id') throw SyntaxErr('goto の後にはラベル名が必要ですが、' + found(l), l.pos);
      next();
      if (isOp(';')) next();
      return l;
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
        const save = p;
        let cond = null;
        if (isOp('(')) {
          cond = parseCond('if');
          // if (a+b)*2 > 3 then goto L のように括弧の後ろにも式が続くなら、括弧なしの条件として読み直す
          if (peek().type === 'op' && BINARY.some(ops => ops.indexOf(peek().text) >= 0)) { p = save; cond = null; }
        }
        if (!cond) {                                     // if 条件 then goto ラベル
          const start = peek();
          if (start.type === 'eof' || isKw('then')) throw SyntaxErr('if の条件式がありません。', start.pos);
          const e = finishExpr(parseExpr(0));
          cond = { text: e.text, uses: e.uses, pos: start.pos };
          if (!isKw('then')) {
            throw SyntaxErr('if の条件式は ( ) で囲むか、「if 条件 then goto ラベル」の形で書きますが、' + found(peek()), peek().pos);
          }
        }
        if (isKw('then')) {
          next();
          if (!isKw('goto')) {
            throw SyntaxErr('then の後には「goto ラベル」を書きます（それ以外は「if (条件) { 文… }」の形で書いてください）。', peek().pos);
          }
          next();
          const l = parseTarget();
          return [{ type: 'cgoto', cond: cond, target: l.text, targetPos: l.pos, pos: t.pos }];
        }
        if (isKw('goto')) {                              // if (条件) goto ラベル;  else がなければ 1 つの条件分岐
          const save2 = p;
          next();
          const l = parseTarget();
          if (!isKw('else')) return [{ type: 'cgoto', cond: cond, target: l.text, targetPos: l.pos, pos: t.pos }];
          p = save2;
        }
        const thenPart = parseBody('if');
        let elsePart = null;
        if (isKw('else')) { next(); elsePart = parseBody('else'); }
        return [{ type: 'if', cond: cond, then: thenPart, else: elsePart, pos: t.pos }];
      }
      if (isKw('else')) throw SyntaxErr('この else に対応する if がありません。', t.pos);
      if (isKw('then')) throw SyntaxErr('この then に対応する if がありません。', t.pos);
      if (isKw('goto')) {
        next();
        const l = parseTarget();
        return [{ type: 'goto', target: l.text, targetPos: l.pos, pos: t.pos }];
      }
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
        if (isOp(':')) {                                 // ラベル。後ろに文があればそれに付く
          next();
          const lab = { type: 'label', name: t.text, pos: t.pos };
          if (isOp(';')) { next(); return [lab]; }
          if (peek().type === 'eof' || isOp('}')) return [lab];
          return [lab].concat(parseStatement());
        }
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
        throw SyntaxErr(t.text + ' の後には「=」などの代入（ラベルなら「:」）が必要ですが、' + found(op), op.pos);
      }
      throw SyntaxErr('文は「変数 = 式」・while・if・goto・ラベルのいずれかで始めますが、' + found(t), t.pos);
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

    // --- ラベルの検査 ---
    const labelAt = new Map();                           // ラベル名 → 書かれている位置
    const gotos = [];
    (function walk(list) {
      list.forEach(function (s) {
        if (s.type === 'label') {
          if (labelAt.has(s.name)) throw SyntaxErr('ラベル ' + s.name + ' が 2 回書かれています。', s.pos);
          labelAt.set(s.name, s.pos);
        } else if (s.type === 'goto' || s.type === 'cgoto') {
          gotos.push(s);
        } else if (s.type === 'while') {
          walk(s.body);
        } else if (s.type === 'if') {
          walk(s.then);
          if (s.else) walk(s.else);
        }
      });
    })(ast);
    gotos.forEach(function (g) {
      if (!labelAt.has(g.target)) throw SyntaxErr('goto の行き先のラベル ' + g.target + ' がありません。', g.targetPos);
    });
    const unstructured = gotos.length > 0;               // goto があれば、構造によらない一般の方法で基本ブロックを作る

    // --- 文に番号を付ける（代入文・条件式・goto。教科書リスト 7.5 と同じ付け方。ラベルには付けない） ---
    //   kind : def（代入）/ cond（while・if の条件式）/ cjump（条件付きの goto）/ jump（goto）
    const stmts = [null];                                // 1 始まり
    (function number(list) {
      list.forEach(function (s) {
        if (s.type === 'label') return;
        if (s.type === 'assign') {
          s.no = stmts.length;
          stmts.push({ no: s.no, kind: 'def', target: s.target, uses: s.uses, text: s.text, label: s.text + ';', pos: s.pos });
        } else if (s.type === 'goto') {
          s.no = stmts.length;
          stmts.push({ no: s.no, kind: 'jump', target: null, dest: s.target, uses: [], text: 'goto ' + s.target, label: 'goto ' + s.target + ';', pos: s.pos });
        } else if (s.type === 'cgoto') {
          s.no = stmts.length;
          const text = 'if ' + s.cond.text + ' then goto ' + s.target;
          stmts.push({ no: s.no, kind: 'cjump', target: null, dest: s.target, uses: s.cond.uses, text: text, label: text + ';', pos: s.pos });
        } else {
          s.cond.no = stmts.length;
          stmts.push({ no: s.cond.no, kind: 'cond', ctx: s.type, target: null, uses: s.cond.uses, text: s.cond.text, label: s.cond.text, pos: s.pos });
          if (s.type === 'while') number(s.body);
          else { number(s.then); if (s.else) number(s.else); }
        }
      });
    })(ast);
    const N = stmts.length - 1;
    if (N === 0) throw SyntaxErr('文がありません。代入文や while・if・goto を書いてください。', 0);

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

    // --- 基本ブロックへの分割とフローグラフの辺 ---
    // goto のないプログラムは、構造（文の並び・if・while）をたどりながら次の文を基本ブロックの先頭にする。
    //   プログラムの先頭 / while の条件（戻り先）/ 分岐の行き先 / if の後の合流点 / ループの出口
    // 条件式は基本ブロックの最後の文になる。この構造（region）はフローグラフの配置にも使う。
    // goto のあるプログラムは、下の buildGeneral で分岐命令の列に直してから分割する。
    const blocks = [];
    const edges = [];
    const addEdge = (from, to, label, back) => edges.push({ from: from, to: to, label: label || '', back: !!back });
    function newBlock(reason) {
      const b = { id: blocks.length, name: blockName(blocks.length), stmts: [], reason: reason, reasonText: '', labels: [], term: null, preds: [], succs: [] };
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
        if (s.type === 'label') return;                  // 使われていないラベル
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

    // goto のあるプログラム：制御構造をすべて「条件分岐」と「無条件分岐」の列に直し、
    //   プログラムの先頭 / 分岐の行き先 / 分岐の直後
    // の命令を先頭（リーダー）として、次の先頭の直前までを 1 つの基本ブロックにする。
    function buildGeneral() {
      // 1. 命令の列。{op: 'stmt' | 'cjump' | 'jump', no, to, when}
      //    no は文の番号（while・if を直したときに補う無条件分岐は 0）、to は行き先のラベル、
      //    when は条件分岐が「条件が真のとき跳ぶ」(true) か「偽のとき跳ぶ」(false) か
      const code = [];
      const at = new Map();                              // ラベル → 命令の位置（末尾なら code.length）
      const marks = [];                                  // 命令の位置に付いているラベル
      const place = function (lab) { at.set(lab, code.length); marks.push({ index: code.length, lab: lab }); };
      (function lower(list) {
        list.forEach(function (s) {
          if (s.type === 'label') {
            place(s.name);
          } else if (s.type === 'assign') {
            code.push({ op: 'stmt', no: s.no });
          } else if (s.type === 'goto') {
            code.push({ op: 'jump', no: s.no, to: s.target });
          } else if (s.type === 'cgoto') {
            code.push({ op: 'cjump', no: s.no, to: s.target, when: true });
          } else if (s.type === 'while') {
            const head = { why: 'while' }, exit = { why: 'exit' };
            place(head);
            code.push({ op: 'cjump', no: s.cond.no, to: exit, when: false, ctx: 'while' });
            lower(s.body);
            code.push({ op: 'jump', no: 0, to: head });
            place(exit);
          } else {
            const els = { why: 'else' }, end = { why: 'join' };
            code.push({ op: 'cjump', no: s.cond.no, to: s.else ? els : end, when: false, ctx: 'if' });
            lower(s.then);
            if (s.else) {
              code.push({ op: 'jump', no: 0, to: end });
              place(els);
              lower(s.else);
            }
            place(end);
          }
        });
      })(ast);

      // 2. 先頭（リーダー）を決めて区切る
      const n = code.length;
      const leader = new Array(n + 1).fill(false);
      leader[0] = true;
      code.forEach(function (c, i) {
        if (c.op === 'stmt') return;
        leader[at.get(c.to)] = true;                     // 分岐の行き先
        leader[i + 1] = true;                            // 分岐の直後
      });
      const raw = [], rawOf = [];
      for (let i = 0; i < n; i++) {
        if (leader[i]) raw.push({ start: i, end: i + 1, id: -1 });
        else raw[raw.length - 1].end = i + 1;
        rawOf[i] = raw.length - 1;
      }
      // 補った無条件分岐だけの区間は基本ブロックにせず、行き先へつなぎ直す
      const hop = r => r.end - r.start === 1 && code[r.start].op === 'jump' && code[r.start].no === 0;
      raw.forEach(function (r) {
        if (hop(r)) return;
        const b = newBlock('general');
        r.id = b.id;
        for (let i = r.start; i < r.end; i++) if (code[i].no) b.stmts.push(code[i].no);
      });
      const resolve = function (i) {                     // 命令の位置 → 基本ブロック（末尾なら出口）
        for (let guard = 0; guard <= n; guard++) {
          if (i >= n) return EXIT;
          const r = raw[rawOf[i]];
          if (!hop(r)) return r.id;
          i = at.get(code[r.start].to);
        }
        return EXIT;
      };

      // 3. 辺
      addEdge(ENTRY, resolve(0), '');
      raw.forEach(function (r) {
        if (r.id < 0) return;
        const last = code[r.end - 1];
        const edge = function (i, label) {
          const to = resolve(i);
          addEdge(r.id, to, label, to >= 0 && to <= r.id);
        };
        if (last.op === 'jump') {
          edge(at.get(last.to), '');
        } else if (last.op === 'cjump') {
          edge(r.end, last.when ? 'F' : 'T');            // 跳ばずに次へ進む
          edge(at.get(last.to), last.when ? 'T' : 'F');  // 跳ぶ
        } else {
          edge(r.end, '');
        }
      });

      // 4. ブロックの先頭のラベルと、先頭になる理由
      const jumpedTo = new Set(code.filter(c => c.op !== 'stmt').map(c => c.to));
      const WHY = {
        'while': 'while の条件（ループの戻り先）',
        'exit': 'ループを抜けた先（条件が偽のときの行き先）',
        'else': '条件が偽のときの行き先',
        'join': 'if の後の合流点'
      };
      const reasons = blocks.map(() => []);
      marks.forEach(function (m) {
        if (m.index >= n || !leader[m.index]) return;
        const id = resolve(m.index);
        if (id < 0) return;
        if (typeof m.lab === 'string') {
          blocks[id].labels.push(m.lab);
          if (jumpedTo.has(m.lab)) reasons[id].push('ラベル ' + m.lab + '（goto の行き先）');
        } else if (raw[rawOf[m.index]].id === id) {
          reasons[id].push(WHY[m.lab.why]);
        }
      });
      raw.forEach(function (r) {
        if (r.id < 0) return;
        const list = reasons[r.id];
        if (r.start === 0) {
          list.unshift('プログラムの先頭');
        } else {
          const prev = code[r.start - 1];
          if (prev.op === 'cjump' && prev.ctx === 'while') list.push('ループ本体の先頭（条件が真のときの行き先）');
          else if (prev.op === 'cjump' && prev.ctx === 'if') list.push('条件が真のときの行き先');
          else if (prev.op === 'cjump') list.push('条件分岐 ' + circled(prev.no) + ' の直後');
          else if (prev.op === 'jump' && prev.no) list.push('goto ' + circled(prev.no) + ' の直後');
        }
        blocks[r.id].reasonText = Array.from(new Set(list)).join('・');
      });
    }

    let region = null;
    if (unstructured) {
      buildGeneral();
    } else {
      region = buildSeq(ast, 'start');
      connect(region, [{ from: ENTRY, label: '' }]).forEach(e => addEdge(e.from, EXIT, e.label));
    }
    const blockOf = [];
    blocks.forEach(b => b.stmts.forEach(no => { blockOf[no] = b.id; stmts[no].block = b.id; }));
    edges.forEach(function (e) {
      if (e.from < 0 || e.to < 0) return;
      if (blocks[e.to].preds.indexOf(e.from) < 0) blocks[e.to].preds.push(e.from);
      if (blocks[e.from].succs.indexOf(e.to) < 0) blocks[e.from].succs.push(e.to);
    });
    blocks.forEach(b => { b.preds.sort(byNum); b.succs.sort(byNum); });
    // goto の直後にあってラベルもない文には、どこからも制御が来ない
    blocks.forEach(function (b) {
      if (unstructured && b.id > 0 && !b.preds.length) b.reasonText += '（どこからも到達しない）';
    });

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
      blocks: blocks, blockOf: blockOf, region: region, edges: edges, unstructured: unstructured,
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
