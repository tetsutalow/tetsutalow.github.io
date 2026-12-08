// reduction.js
// 中核ロジック（画面表示に依存しない部分）
//   parse    : 入力文字列 → 式の木
//   analyze  : 式の木 → 命令列と計算コスト
//   optimize : 式の木 → 計算コストを小さくする変形の列
//   evaluate : 式の木 → 値（符号なし 32 ビット整数）
//   magic    : 定数の除数 d → 1/d ≒ c/2^n となる c と n
//
// 値はすべて符号なし 32 ビット整数（C の unsigned int）として扱う。
// 加減算・乗算は 2^32 を法とする計算、除算は小数点以下の切り捨て。
(function (global) {
  'use strict';

  const MOD = 1n << 32n, HALF = 1n << 31n;
  const u32 = v => BigInt.asUintN(32, v);
  // 2^32 を法として絶対値が最小になる代表（-2^31 < c <= 2^31）。4294967293 → -3
  const cen = v => (v > HALF ? v - MOD : v);
  const EPS = 1e-9;
  const TERM_LIMIT = 40;          // 展開した多項式の項数の上限

  function UserErr(message, pos) { return { user: true, message: message, pos: pos }; }

  // ---------------------------------------------------------------
  // 式の木
  //   num(v) var(name) neg(a) add sub mul div(a,b) pow(a,n)
  //   shl(a,n) shr(a,n)        : 定数ビットのシフト
  //   mulshr(a,c,n)            : (a × c) >> n を 64 ビットで計算（定数除算の置き換え）
  // ---------------------------------------------------------------
  // 定数は 0〜2^32-1 の値で持つ。sg は「負の数として表示する」印（-3 と書かれた定数など）
  const num = v => ({ t: 'num', v: u32(BigInt(v)) });
  const snum = v => { const n = num(v); if (cen(n.v) < 0n) n.sg = true; return n; };
  const sval = n => (n.sg ? cen(n.v) : n.v);          // 表示どおりの値
  const vr = name => ({ t: 'var', name: name });
  const neg = a => ({ t: 'neg', a: a });
  const add = (a, b) => ({ t: 'add', a: a, b: b });
  const sub = (a, b) => ({ t: 'sub', a: a, b: b });
  const mul = (a, b) => ({ t: 'mul', a: a, b: b });
  const div = (a, b) => ({ t: 'div', a: a, b: b });
  const pow = (a, n) => ({ t: 'pow', a: a, n: n });
  const shl = (a, n) => ({ t: 'shl', a: a, n: n });
  const shr = (a, n) => ({ t: 'shr', a: a, n: n });
  const mulshr = (a, c, n) => ({ t: 'mulshr', a: a, c: c, n: n });

  function kids(n) {
    switch (n.t) {
      case 'num': case 'var': return [];
      case 'neg': case 'pow': case 'shl': case 'shr': case 'mulshr': return [n.a];
      default: return [n.a, n.b];
    }
  }
  function withKids(n, k) {
    switch (n.t) {
      case 'num': case 'var': return n;
      case 'neg': return k[0] === n.a ? n : neg(k[0]);
      case 'pow': return k[0] === n.a ? n : pow(k[0], n.n);
      case 'shl': return k[0] === n.a ? n : shl(k[0], n.n);
      case 'shr': return k[0] === n.a ? n : shr(k[0], n.n);
      case 'mulshr': return k[0] === n.a ? n : mulshr(k[0], n.c, n.n);
      default: return (k[0] === n.a && k[1] === n.b) ? n : { t: n.t, a: k[0], b: k[1] };
    }
  }

  // 構造が同じ部分式に同じ文字列を与える（加算・乗算は左右を入れ替えても同じ）
  const keyCache = new WeakMap();
  function key(n) {
    let k = keyCache.get(n);
    if (k !== undefined) return k;
    switch (n.t) {
      case 'num': k = '#' + n.v; break;
      case 'var': k = '$' + n.name; break;
      case 'neg': k = 'neg(' + key(n.a) + ')'; break;
      case 'add': case 'mul': {
        const x = key(n.a), y = key(n.b);
        k = n.t + '(' + (x <= y ? x + ',' + y : y + ',' + x) + ')';
        break;
      }
      case 'sub': case 'div': k = n.t + '(' + key(n.a) + ',' + key(n.b) + ')'; break;
      case 'pow': case 'shl': case 'shr': k = n.t + '(' + key(n.a) + ',' + n.n + ')'; break;
      case 'mulshr': k = 'mulshr(' + key(n.a) + ',' + n.c + ',' + n.n + ')'; break;
      default: throw new Error('unknown node ' + n.t);
    }
    keyCache.set(n, k);
    return k;
  }

  // ---------------------------------------------------------------
  // 字句解析・構文解析
  //   式   := 項 { (+|-) 項 }
  //   項   := 単項 { (*|/) 単項 }
  //   単項 := (+|-) 単項 | べき
  //   べき := 一次 [ ^ 単項 ]        指数は 0〜64 の定数
  //   一次 := 整数 | 変数 | ( 式 )
  // ---------------------------------------------------------------
  function normChar(ch) {
    const code = ch.charCodeAt(0);
    if (code >= 0xFF01 && code <= 0xFF5E) return String.fromCharCode(code - 0xFEE0);   // 全角の英数字・記号
    if (ch === '×') return '*';
    if (ch === '÷') return '/';
    if (ch === '−') return '-';
    if (ch === '　') return ' ';
    return ch;
  }

  function tokenize(src) {
    const tokens = [];
    const n = src.length;
    const at = j => (j < n ? normChar(src[j]) : '');
    const isDigit = c => c >= '0' && c <= '9';
    const isAlpha = c => (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c === '_';
    let i = 0;
    while (i < n) {
      const c = at(i);
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue; }
      if (isDigit(c)) {
        let j = i, text = '';
        while (isDigit(at(j))) { text += at(j); j++; }
        tokens.push({ type: 'num', text: text, pos: i });
        i = j;
      } else if (isAlpha(c)) {
        let j = i, text = '';
        while (isAlpha(at(j)) || isDigit(at(j))) { text += at(j); j++; }
        tokens.push({ type: 'id', text: text, pos: i });
        i = j;
      } else if (c === '*' && at(i + 1) === '*') {
        tokens.push({ type: 'op', text: '^', pos: i }); i += 2;
      } else if ('+-*/^'.indexOf(c) >= 0) {
        tokens.push({ type: 'op', text: c, pos: i }); i++;
      } else if (c === '(') {
        tokens.push({ type: 'lp', text: '(', pos: i }); i++;
      } else if (c === ')') {
        tokens.push({ type: 'rp', text: ')', pos: i }); i++;
      } else {
        throw UserErr('使えない文字「' + src[i] + '」があります。', i);
      }
    }
    return tokens;
  }

  function parse(src) {
    const tokens = tokenize(src);
    if (!tokens.length) throw UserErr('式が入力されていません。', 0);
    let p = 0;
    const vars = [];
    const isOp = s => p < tokens.length && tokens[p].type === 'op' && tokens[p].text === s;

    function expr() {
      let l = term();
      while (isOp('+') || isOp('-')) {
        const op = tokens[p++].text;
        const r = term();
        l = op === '+' ? add(l, r) : sub(l, r);
      }
      return l;
    }
    function term() {
      let l = unary();
      while (isOp('*') || isOp('/')) {
        const op = tokens[p++].text;
        const r = unary();
        l = op === '*' ? mul(l, r) : div(l, r);
      }
      return l;
    }
    function unary() {
      if (isOp('-')) {
        p++;
        const a = unary();
        return a.t === 'num' ? snum(-a.v) : neg(a);    // -3 は負の定数として扱う
      }
      if (isOp('+')) { p++; return unary(); }
      return power();
    }
    function power() {
      const base = primary();
      if (!isOp('^')) return base;
      const tk = tokens[p++];
      const e = unary();
      const ev = constValue(e);
      if (ev === null) throw UserErr('べき乗の指数には定数を書いてください（変数は使えません）。', tk.pos);
      const c = cen(ev);
      if (c < 0n || c > 64n) throw UserErr('べき乗の指数は 0 以上 64 以下の整数にしてください。', tk.pos);
      return pow(base, Number(c));
    }
    function primary() {
      const tk = tokens[p];
      if (!tk) throw UserErr('式が途中で終わっています。', src.length);
      if (tk.type === 'num') {
        p++;
        const v = BigInt(tk.text);
        if (v >= MOD) throw UserErr('数値 ' + tk.text + ' は大きすぎます（符号なし 32 ビットで表せるのは 4294967295 まで）。', tk.pos);
        return num(v);
      }
      if (tk.type === 'id') {
        p++;
        if (vars.indexOf(tk.text) < 0) vars.push(tk.text);
        return vr(tk.text);
      }
      if (tk.type === 'lp') {
        p++;
        if (tokens[p] && tokens[p].type === 'rp') throw UserErr('括弧の中に式がありません。', tk.pos);
        const e = expr();
        if (!tokens[p] || tokens[p].type !== 'rp') throw UserErr('「(」に対応する「)」がありません。', tk.pos);
        p++;
        return e;
      }
      if (tk.type === 'rp') throw UserErr('「)」の前に式がありません。', tk.pos);
      throw UserErr('演算子「' + tk.text + '」の左側に数値・変数・括弧が必要です。', tk.pos);
    }

    const tree = expr();
    if (p < tokens.length) {
      const tk = tokens[p];
      if (tk.type === 'rp') throw UserErr('対応する「(」のない「)」があります。', tk.pos);
      throw UserErr('ここには演算子（+ - * /）が必要です。', tk.pos);
    }
    return { tree: tree, vars: vars };
  }

  // ---------------------------------------------------------------
  // 値の計算（符号なし 32 ビット）
  // ---------------------------------------------------------------
  function evaluate(root, env) {
    const cache = new Map();
    function ev(n) {
      if (n.t === 'num') return n.v;
      const k = key(n);
      let v = cache.get(k);
      if (v !== undefined) return v;
      switch (n.t) {
        case 'var':
          if (env[n.name] === undefined) throw { novar: true, name: n.name };
          v = u32(BigInt(env[n.name])); break;
        case 'neg': v = u32(-ev(n.a)); break;
        case 'add': v = u32(ev(n.a) + ev(n.b)); break;
        case 'sub': v = u32(ev(n.a) - ev(n.b)); break;
        case 'mul': v = u32(ev(n.a) * ev(n.b)); break;
        case 'div': {
          const a = ev(n.a), b = ev(n.b);
          if (b === 0n) throw { divzero: true };
          v = a / b; break;
        }
        case 'pow': { const a = ev(n.a); v = 1n; for (let i = 0; i < n.n; i++) v = u32(v * a); break; }
        case 'shl': v = u32(ev(n.a) << BigInt(n.n)); break;
        case 'shr': v = ev(n.a) >> BigInt(n.n); break;
        case 'mulshr': v = u32((ev(n.a) * n.c) >> BigInt(n.n)); break;
        default: throw new Error('unknown node ' + n.t);
      }
      cache.set(k, v);
      return v;
    }
    return ev(root);
  }
  // 変数を含まない式の値（変数を含むときは null）
  function constValue(n) {
    try { return evaluate(n, {}); } catch (e) {
      if (e && e.novar) return null;
      if (e && e.divzero) throw UserErr('0 で割っています。', undefined);
      throw e;
    }
  }

  // ---------------------------------------------------------------
  // 式の表示
  //   out.open(node) / out.text(文字列, 種類, node) / out.close(node) を順に呼ぶ
  //   シフトは + - より優先順位が低いので、必ず括弧で囲む
  // ---------------------------------------------------------------
  const PREC = { add: 1, sub: 1, mul: 2, div: 2, neg: 3, shl: 0, shr: 0, mulshr: 0, pow: 4, num: 5, 'var': 5 };
  const isNegNum = (n, uns) => n.t === 'num' && !uns && !!n.sg;
  const precOf = (n, uns) => (isNegNum(n, uns) ? 3 : PREC[n.t]);
  function leadMinus(n, uns) {
    if (n.t === 'neg' || isNegNum(n, uns)) return true;
    if (n.t === 'add' || n.t === 'sub' || n.t === 'mul' || n.t === 'div') {
      const cu = n.t === 'div';
      return precOf(n.a, cu) >= PREC[n.t] && leadMinus(n.a, cu);
    }
    return false;
  }
  function print(root, out) {
    function pr(n, min, uns, right) {
      const paren = precOf(n, uns) < min || (right && leadMinus(n, uns));
      out.open(n);
      if (paren) out.text('(', 'par', n);
      switch (n.t) {
        case 'num': out.text(String(uns ? n.v : sval(n)), 'num', n); break;
        case 'var': out.text(n.name, 'var', n); break;
        case 'neg': out.text('-', 'op logic', n); pr(n.a, 3, false, true); break;
        case 'add': pr(n.a, 1, false, false); out.text(' + ', 'op add', n); pr(n.b, 2, false, true); break;
        case 'sub': pr(n.a, 1, false, false); out.text(' - ', 'op add', n); pr(n.b, 2, false, true); break;
        case 'mul': pr(n.a, 2, false, false); out.text('*', 'op mul', n); pr(n.b, 3, false, true); break;
        case 'div': pr(n.a, 2, true, false); out.text('/', 'op div', n); pr(n.b, 3, true, true); break;
        case 'pow': pr(n.a, 5, false, false); out.text('^', 'op mul', n); out.text(String(n.n), 'num', n); break;
        case 'shl': pr(n.a, 5, true, false); out.text(' << ', 'op logic', n); out.text(String(n.n), 'num', n); break;
        case 'shr': pr(n.a, 5, true, false); out.text(' >> ', 'op logic', n); out.text(String(n.n), 'num', n); break;
        case 'mulshr':
          out.text('(', 'par', n); pr(n.a, 3, true, false); out.text('*', 'op mul', n); out.text(String(n.c), 'num', n);
          out.text(')', 'par', n); out.text(' >> ', 'op logic', n); out.text(String(n.n), 'num', n);
          break;
        default: throw new Error('unknown node ' + n.t);
      }
      if (paren) out.text(')', 'par', n);
      out.close(n);
    }
    pr(root, 0, true, false);
  }
  const textCache = new WeakMap();
  function toText(n) {
    const cached = textCache.get(n);
    if (cached) return cached;
    let s = '';
    print(n, { open: function () {}, close: function () {}, text: function (t) { s += t; } });
    textCache.set(n, s);
    return s;
  }
  // 式の一部として文中に書くときの表示（演算を含むなら括弧で囲む）
  const quote = n => (kids(n).length ? '(' + toText(n) + ')' : toText(n));

  // ---------------------------------------------------------------
  // 計算コスト
  //   同じ部分式は 1 回だけ計算し、結果を使い回すものとして数える。
  //   P = { S: 論理演算・シフト, A: 加減算, M: 乗算, D: 除算,
  //         cpu: 'none' | 'x86' | 'arm', F: シフト付き加算 1 命令のコスト }
  //   cpu が 'x86' のとき : a + (b << n) [+ 定数]（n = 1〜3）と a + b + 定数 を 1 命令（lea）とする
  //   cpu が 'arm' のとき : a ± (b << n)（n = 1〜31）を 1 命令とする
  //   戻り値 { total, depth, counts, instrs, result, info }
  //     depth : 互いに独立な命令を同時に実行できるとしたときの時間（最長経路）
  // ---------------------------------------------------------------
  function analyze(root, P) {
    const order = [], info = new Map();
    (function walk(n, parent, slot) {
      const k = key(n);
      let e = info.get(k);
      if (!e) {
        e = { key: k, node: n, uses: [], kids: [] };
        info.set(k, e);
        const ks = kids(n);
        for (let i = 0; i < ks.length; i++) e.kids.push(walk(ks[i], e, i));
        order.push(e);
      }
      if (parent) e.uses.push({ parent: parent, slot: slot });
      return e;
    })(root, null, 0);

    // シフト付き加算にまとめられる箇所を決める
    const mode = P.cpu || 'none';
    if (mode !== 'none') {
      const maxSh = mode === 'x86' ? 3 : 31;
      const isCand = function (e, slot) {
        const c = e.kids[slot].node;
        if (c.t !== 'shl' || c.n < 1 || c.n > maxSh) return false;
        if (e.node.t === 'add') return true;
        return e.node.t === 'sub' && mode === 'arm' && slot === 1;
      };
      const shls = order.filter(e => e.node.t === 'shl');
      shls.forEach(function (s) { s.fusable = s.uses.length > 0 && s.uses.every(u => isCand(u.parent, u.slot)); });
      let changed = true;
      while (changed) {
        changed = false;
        order.forEach(function (e) {
          if ((e.node.t !== 'add' && e.node.t !== 'sub') || e.pick !== undefined) return;
          for (const slot of [1, 0]) {
            if (isCand(e, slot) && e.kids[slot].fusable && !e.kids[slot].dead) { e.pick = slot; changed = true; break; }
          }
        });
        shls.forEach(function (s) {
          if (!s.fusable || s.dead) return;
          if (!s.uses.every(u => u.parent.pick === u.slot)) {      // 他でも使うので単独の命令として計算する
            s.dead = true; changed = true;
            s.uses.forEach(function (u) { if (u.parent.pick === u.slot) u.parent.pick = undefined; });
          }
        });
      }
      shls.forEach(function (s) { s.absorbed = !!s.fusable && !s.dead; });
      if (mode === 'x86') {
        order.forEach(function (e) {
          const t = e.node.t;
          if (t !== 'add' && t !== 'sub') return;
          let xi = -1;
          if (e.kids[1].node.t === 'num') xi = 0; else if (t === 'add' && e.kids[0].node.t === 'num') xi = 1;
          if (xi < 0) return;
          const X = e.kids[xi];
          if (X.node.t !== 'add' || X.uses.length !== 1 || X.mergeX) return;
          if (X.kids[0].node.t === 'num' || X.kids[1].node.t === 'num') return;
          e.mergeX = X; X.merged = true;
        });
      }
    }

    const unit = { logic: P.S, add: P.A, mul: P.M, div: P.D, fused: P.F };
    const instrs = [], counts = { logic: 0, add: 0, mul: 0, div: 0, fused: 0 };
    let total = 0, tno = 0;
    const pre = tmpPrefix(order);
    const base = e => { while (e.alias) e = e.alias; return e; };
    const ref = function (e, uns) {
      e = base(e);
      if (e.one) return '1';
      const n = e.node;
      if (n.t === 'num') { const v = uns ? n.v : sval(n); return v < 0n ? '(' + v + ')' : String(v); }
      if (n.t === 'var') return n.name;
      return e.name;
    };
    const ready = e => base(e).ready || 0;
    const emit = function (e, cls, text, deps) {
      const cost = unit[cls];
      const name = pre + (++tno);
      instrs.push({ dst: name, text: text, cls: cls, cost: cost, key: e.key, node: e.node });
      counts[cls]++; total += cost;
      e.name = name; e.cls = cls;
      e.ready = Math.max.apply(null, [0].concat(deps)) + cost;
    };
    // a + (b << n) の形の本体（まとめる側の命令から使う）
    const fusedBody = function (e) {
      const sym = e.node.t === 'add' ? ' + ' : ' - ';
      if (e.pick !== undefined) {
        const s = e.kids[e.pick], o = e.kids[1 - e.pick];
        const st = '(' + ref(s.kids[0]) + ' << ' + s.node.n + ')';
        return { text: e.pick === 1 ? ref(o) + sym + st : st + sym + ref(o), deps: [ready(o), ready(s.kids[0])] };
      }
      return { text: ref(e.kids[0]) + sym + ref(e.kids[1]), deps: [ready(e.kids[0]), ready(e.kids[1])] };
    };

    order.forEach(function (e) {
      const n = e.node, k = e.kids;
      switch (n.t) {
        case 'num': case 'var': e.ready = 0; break;
        case 'neg': emit(e, 'logic', '-' + ref(k[0]), [ready(k[0])]); break;
        case 'shl':
          if (e.absorbed) { e.cls = 'fused'; e.ready = ready(k[0]); }
          else emit(e, 'logic', ref(k[0], true) + ' << ' + n.n, [ready(k[0])]);
          break;
        case 'shr': emit(e, 'logic', ref(k[0], true) + ' >> ' + n.n, [ready(k[0])]); break;
        case 'add': case 'sub': {
          if (e.merged) { e.cls = 'fused'; e.ready = Math.max.apply(null, fusedBody(e).deps); break; }   // 親の命令にまとめる
          if (e.mergeX) {
            const X = e.mergeX, b = fusedBody(X);
            const K = k[0] === X ? k[1] : k[0];
            emit(e, 'fused', b.text + (n.t === 'add' ? ' + ' : ' - ') + ref(K), b.deps);
          } else if (e.pick !== undefined) {
            const b = fusedBody(e);
            emit(e, 'fused', b.text, b.deps);
          } else {
            emit(e, 'add', ref(k[0]) + (n.t === 'add' ? ' + ' : ' - ') + ref(k[1]), [ready(k[0]), ready(k[1])]);
          }
          break;
        }
        case 'mul': emit(e, 'mul', ref(k[0]) + ' * ' + ref(k[1]), [ready(k[0]), ready(k[1])]); break;
        case 'div': emit(e, 'div', ref(k[0], true) + ' / ' + ref(k[1], true), [ready(k[0]), ready(k[1])]); break;
        case 'pow':
          if (n.n === 0) { e.one = true; e.ready = 0; }
          else if (n.n === 1) { e.alias = k[0]; }
          else {
            emit(e, 'mul', ref(k[0]) + ' * ' + ref(k[0]), [ready(k[0])]);
            instrs[instrs.length - 1].node = pow(n.a, 2);
            for (let i = 2; i < n.n; i++) {
              emit(e, 'mul', e.name + ' * ' + ref(k[0]), [e.ready, ready(k[0])]);
              instrs[instrs.length - 1].node = pow(n.a, i + 1);
            }
          }
          break;
        case 'mulshr':
          emit(e, 'mul', ref(k[0], true) + ' * ' + n.c, [ready(k[0])]);
          instrs[instrs.length - 1].wide = true;
          emit(e, 'logic', e.name + ' >> ' + n.n, [e.ready]);
          e.cls = 'mul';
          break;
        default: throw new Error('unknown node ' + n.t);
      }
    });
    const re = info.get(key(root));
    return { total: total, depth: ready(re), counts: counts, instrs: instrs, result: ref(re, true), info: info, unit: unit };
  }

  function tmpPrefix(order) {
    const names = order.filter(e => e.node.t === 'var').map(e => e.node.name);
    return ['t', 'r', 'u', 'w', 'tmp_'].find(p => !names.some(s => s.indexOf(p) === 0 && /^\d+$/.test(s.slice(p.length)))) || 'tmp_';
  }
  // 2 回以上使われる部分式に名前を付けて、「t1 = …; t2 = …; 本体」の形に書き直す
  //   戻り値 { defs: [{ name, tree }], body }（使い回しがなければ defs は空）
  function letForm(root) {
    const order = [], info = new Map();
    (function walk(n) {
      const k = key(n);
      let e = info.get(k);
      if (!e) {
        e = { node: n, uses: 0 };
        info.set(k, e);
        kids(n).forEach(walk);
        order.push(e);
      }
      e.uses++;
    })(root);
    const pre = tmpPrefix(order);
    const defs = [];
    const memo = new Map();
    function go(n) {
      const k = key(n);
      if (memo.has(k)) return memo.get(k);
      const ks = kids(n);
      let r = ks.length ? withKids(n, ks.map(go)) : n;
      if (ks.length && info.get(k).uses >= 2) {
        const name = pre + (defs.length + 1);
        defs.push({ name: name, tree: r });
        r = vr(name);
      }
      memo.set(k, r);
      return r;
    }
    const body = go(root);
    return { defs: defs, body: body };
  }

  // ---------------------------------------------------------------
  // 木の書き換えの補助
  // ---------------------------------------------------------------
  // 構造が同じ部分式（key が等しいもの）をすべて置き換える
  function replaceAll(root, k, by) {
    const memo = new Map();
    function go(n) {
      if (memo.has(n)) return memo.get(n);
      let r;
      if (key(n) === k) r = by;
      else {
        const ks = kids(n);
        r = ks.length ? withKids(n, ks.map(go)) : n;
      }
      memo.set(n, r);
      return r;
    }
    return go(root);
  }
  function getAt(root, path) { let n = root; for (const s of path) n = n[s]; return n; }
  function setAt(root, path, by) {
    if (!path.length) return by;
    const n = root, s = path[0];
    const c = setAt(n[s], path.slice(1), by);
    const ks = kids(n);
    return withKids(n, s === 'a' ? [c].concat(ks.slice(1)) : [ks[0], c]);
  }
  // 変形の前後で変わった部分（もっとも小さい部分式）を求める
  function diff(o, n) {
    if (toText(o) === toText(n)) return null;
    for (;;) {
      if (o.t !== n.t) break;
      const ok = kids(o), nk = kids(n);
      if (!ok.length) break;
      if (o.n !== n.n || o.c !== n.c) break;
      const ds = [];
      for (let i = 0; i < ok.length; i++) if (ok[i] !== nk[i] && toText(ok[i]) !== toText(nk[i])) ds.push(i);
      if (ds.length !== 1) break;
      o = ok[ds[0]]; n = nk[ds[0]];
    }
    return { o: o, n: n };
  }

  // 定数倍の形 c * E（c は 0, 1 以外の定数）
  function asCmul(n) {
    if (n.t !== 'mul') return null;
    const an = n.a.t === 'num', bn = n.b.t === 'num';
    if (an === bn) return null;
    const c = cen(an ? n.a.v : n.b.v);
    if (c === 0n || c === 1n) return null;
    return { c: c, E: an ? n.b : n.a };
  }
  // 符号つきの項の並びと定数項から、和の木を作る（先頭には正の項を置く）
  function sumTree(items, c0) {
    const its = items.slice();
    let acc;
    const pi = its.findIndex(x => x.sign > 0);
    if (pi >= 0) { acc = its[pi].tree; its.splice(pi, 1); }
    else if (c0 > 0n) { acc = num(c0); c0 = 0n; }
    else if (its.length) {
      const f = its.shift().tree, cm = asCmul(f);
      acc = cm && cm.c > 0n ? mul(snum(-cm.c), cm.E) : neg(f);
    } else return num(c0);
    its.forEach(function (x) { acc = x.sign > 0 ? add(acc, x.tree) : sub(acc, x.tree); });
    if (c0 > 0n) acc = add(acc, num(c0)); else if (c0 < 0n) acc = sub(acc, num(-c0));
    return acc;
  }
  // a の e 乗を、途中の積を使い回す形の乗算にする（x^4 → (x*x)*(x*x)）
  function powTree(a, e) {
    if (e === 1) return a;
    if (e % 2 === 0) { const h = powTree(a, e / 2); return mul(h, h); }
    return mul(powTree(a, e - 1), a);
  }
  const powMuls = e => (e === 1 ? 0 : e % 2 === 0 ? powMuls(e / 2) + 1 : powMuls(e - 1) + 1);

  // ---------------------------------------------------------------
  // 定数除数の除算（スライド p.26 のアルゴリズム）
  //   32 ビットの符号なし整数 x（0 <= x <= M）について x / d = (x * c) >> n となる
  //   最小の n と c = ceil(2^n / d) を求める。d < 2^31 が必要。
  // ---------------------------------------------------------------
  function magic(d) {
    d = BigInt(d);
    if (d < 2n || d >= HALF) return null;
    const M = MOD - 1n, Md = M - (MOD % d);
    let n0 = 0;
    while ((1n << BigInt(n0)) < d) n0++;          // ceil(log2 d)
    const trace = [];
    for (let n = n0; n < 64; n++) {
      const A = 1n << BigInt(n), c = (A + d - 1n) / d, e = d * c - A, ok = e * Md < A;
      trace.push({ n: n, c: c, e: e, ok: ok });
      if (ok) return { d: d, n: n, c: c, Md: Md, trace: trace };
    }
    return null;
  }

  // ---------------------------------------------------------------
  // 定数倍をシフトと加減算に置き換える
  // ---------------------------------------------------------------
  const XVAR = vr('\u0001');      // 掛けられる式を表す仮の葉
  function subst(t, E) {
    const memo = new Map();
    function go(n) {
      if (n === XVAR) return E;
      if (memo.has(n)) return memo.get(n);
      const ks = kids(n);
      const r = ks.length ? withKids(n, ks.map(go)) : n;
      memo.set(n, r);
      return r;
    }
    return go(t);
  }
  function makeCtx(P) { return { P: P, mMemo: new Map(), planMemo: new Map(), lowMemo: new Map(), planCalls: 0 }; }
  function measure(tree, ctx) {
    const k = key(tree);
    let m = ctx.mMemo.get(k);
    if (!m) {
      const a = analyze(tree, ctx.P);
      m = { total: a.total, depth: a.depth, size: a.instrs.length };
      ctx.mMemo.set(k, m);
    }
    return m;
  }
  // a が b より良い（合計コスト → 最長経路 → 命令数 の順に比べる）
  function better(a, b) {
    if (Math.abs(a.total - b.total) > EPS) return a.total < b.total;
    if (Math.abs(a.depth - b.depth) > EPS) return a.depth < b.depth;
    return a.size < b.size;
  }
  function pick(cands, ctx) {
    let best = null, bm = null;
    cands.forEach(function (t) {
      const m = measure(t, ctx);
      if (!bm || better(m, bm)) { bm = m; best = t; }
    });
    return best;
  }
  const tz = c => { let k = 0; while ((c & 1n) === 0n) { c >>= 1n; k++; } return k; };
  const isPow2 = c => c > 0n && (c & (c - 1n)) === 0n;
  const xterm = k => (k === 0 ? XVAR : shl(XVAR, k));
  // 2 進数の 1 の桁
  function binDigits(c) {
    const d = [];
    for (let k = 0; c > 0n; k++, c >>= 1n) if (c & 1n) d.push({ s: 1, k: k });
    return d;
  }
  // 非隣接形式（1 と -1 の桁を使い、0 でない桁を最少にする）。15 = 16 - 1
  function nafDigits(c) {
    const d = [];
    for (let k = 0; c > 0n; k++, c >>= 1n) {
      if (c & 1n) {
        const s = (c & 3n) === 3n ? -1 : 1;
        d.push({ s: s, k: k });
        c -= BigInt(s);
      }
    }
    return d;
  }
  // 桁の並びから (x << k1) ± (x << k2) ± … の木を作る。asc のときはシフト量の小さい項から並べる
  function flat(digits, asc, flip) {
    let ds = digits.map(d => ({ s: flip ? -d.s : d.s, k: d.k }));
    ds.sort((a, b) => (asc ? a.k - b.k : b.k - a.k));
    const pi = ds.findIndex(d => d.s > 0);
    if (pi < 0) return null;
    const first = ds.splice(pi, 1)[0];
    let acc = xterm(first.k);
    ds.forEach(function (d) { acc = d.s > 0 ? add(acc, xterm(d.k)) : sub(acc, xterm(d.k)); });
    return acc;
  }
  function flatBest(digits, ctx, flip) {
    const c = [flat(digits, false, flip)];
    if (ctx.P.cpu && ctx.P.cpu !== 'none') c.push(flat(digits, true, flip));
    return c[0] ? pick(c, ctx) : null;
  }
  // 正の定数 c に対して、c 倍をシフトと加減算だけで計算するもっとも安い木（XVAR の c 倍）
  function bestPos(c, ctx) {
    const mk = String(c);
    if (ctx.planMemo.has(mk)) return ctx.planMemo.get(mk);
    let res;
    if (c === 1n) res = XVAR;
    else if (isPow2(c)) res = shl(XVAR, tz(c));
    else {
      const cands = [];
      const k = tz(c);
      if (k > 0) cands.push(shl(bestPos(c >> BigInt(k), ctx), k));           // 奇数倍してからシフト
      cands.push(flatBest(binDigits(c), ctx), flatBest(nafDigits(c), ctx));
      if (k === 0 && ++ctx.planCalls < 3000) {
        const m1 = c - 1n, k1 = tz(m1), p1 = c + 1n, k2 = tz(p1);
        cands.push(add(shl(bestPos(m1 >> BigInt(k1), ctx), k1), XVAR));      // (c-1) 倍 + x
        cands.push(sub(shl(bestPos(p1 >> BigInt(k2), ctx), k2), XVAR));      // (c+1) 倍 - x
        for (let j = 1; j < 32; j++) {                                        // c = c' × (2^j + 1)
          const f = (1n << BigInt(j)) + 1n;
          if (f >= c) break;
          if (c % f === 0n) { const t = bestPos(c / f, ctx); cands.push(add(shl(t, j), t)); }
        }
        for (let j = 2; j < 32; j++) {                                        // c = c' × (2^j - 1)
          const f = (1n << BigInt(j)) - 1n;
          if (f >= c) break;
          if (c % f === 0n) { const t = bestPos(c / f, ctx); cands.push(sub(shl(t, j), t)); }
        }
      }
      res = pick(cands, ctx);
    }
    ctx.planMemo.set(mk, res);
    return res;
  }
  // XVAR 上の木が表す倍率を「8 + 2 + 1」のような式にする
  function coefFormula(t) {
    const par = (x, min) => (x.p < min ? '(' + x.s + ')' : x.s);
    function f(n) {
      if (n === XVAR) return { s: '1', p: 9 };
      switch (n.t) {
        case 'shl': {
          const a = f(n.a), w = String(1n << BigInt(n.n));
          return a.s === '1' ? { s: w, p: 9 } : { s: par(a, 2) + ' × ' + w, p: 2 };
        }
        case 'add': return { s: par(f(n.a), 1) + ' + ' + par(f(n.b), 2), p: 1 };
        case 'sub': return { s: par(f(n.a), 1) + ' − ' + par(f(n.b), 2), p: 1 };
        case 'neg': return { s: '−' + par(f(n.a), 3), p: 3 };
        default: return { s: '?', p: 9 };
      }
    }
    return f(t).s;
  }
  // c * E の計算方法の候補を比べる
  //   戻り値 { keep: 乗算のままにするか, tree: 置き換える木, cands: 候補の一覧, formula }
  function planConst(c, E, ctx, orig) {
    const list = [];
    const push = function (label, t) {
      if (!t) return;
      const k = key(t);
      if (!list.some(x => x.k === k)) list.push({ label: label, k: k, x: t, m: measure(t, ctx) });
    };
    push('乗算のまま', mul(snum(c), XVAR));
    if (c > 0n) {
      if (isPow2(c)) push('左シフト', shl(XVAR, tz(c)));
      else {
        push('シフトと加算（2 進数で 1 の桁ごとに足す）', flatBest(binDigits(c), ctx));
        push('シフトと加減算（2 のべきから引く形も使う）', flatBest(nafDigits(c), ctx));
        push('途中の結果をさらにシフト・加減算する', bestPos(c, ctx));
      }
    } else {
      const a = -c;
      push('正の定数倍を求めてから符号を反転する', neg(bestPos(a, ctx)));
      push('元の値から引く形にする', flatBest(nafDigits(a), ctx, true));
      if (a + 1n < MOD) push('元の値から引く形にする', sub(XVAR, bestPos(a + 1n, ctx)));
    }
    let bi = 0;
    for (let i = 1; i < list.length; i++) if (bi === 0 || better(list[i].m, list[bi].m)) bi = i;
    const mm = list[0].m;
    let keep = bi === 0;
    if (!keep) {
      const bm = list[bi].m;
      keep = mm.total < bm.total - EPS || (Math.abs(mm.total - bm.total) <= EPS && mm.depth < bm.depth - EPS);
    }
    const ci = keep ? 0 : bi;
    return {
      keep: keep,
      tree: keep ? null : subst(list[bi].x, E),
      formula: bi > 0 ? coefFormula(list[bi].x) : '',
      alt: bi > 0 ? list[bi].m : null,
      cands: list.map((x, i) => ({ label: x.label, tree: i === 0 && orig ? orig : subst(x.x, E), total: x.m.total, depth: x.m.depth, chosen: i === ci }))
    };
  }
  // E / d（d は 2 以上の定数）の計算方法の候補を比べる
  function planDiv(E, d, ctx) {
    const list = [{ label: '除算のまま', x: div(XVAR, num(d)) }];
    let mg = null;
    if (isPow2(d)) list.push({ label: '右シフト', x: shr(XVAR, tz(d)) });
    else {
      mg = magic(d);
      if (mg) list.push({ label: '逆数の近似値を掛けてから右シフト', x: mulshr(XVAR, mg.c, mg.n) });
    }
    list.forEach(function (x) { x.m = measure(x.x, ctx); });
    const keep = list.length < 2 || list[0].m.total < list[1].m.total - EPS;
    const ci = keep ? 0 : 1;
    return {
      keep: keep,
      tree: keep ? null : subst(list[1].x, E),
      magic: mg,
      alt: list.length > 1 ? list[1].m : null,
      cands: list.map((x, i) => ({ label: x.label, tree: subst(x.x, E), total: x.m.total, depth: x.m.depth, chosen: i === ci }))
    };
  }
  const isConstDiv = n => n.t === 'div' && n.b.t === 'num' && n.b.v >= 2n;
  // 定数倍・定数除算をすべて置き換えた木（途中経過は記録しない。コストの見積もりに使う）
  function lowerAll(root, ctx) {
    function go(n) {
      const ks = kids(n);
      if (!ks.length) return n;
      const k = key(n);
      if (ctx.lowMemo.has(k)) return ctx.lowMemo.get(k);
      let r = withKids(n, ks.map(go));
      const cm = asCmul(r);
      if (cm) { const p = planConst(cm.c, cm.E, ctx); if (!p.keep) r = p.tree; }
      else if (isConstDiv(r)) { const p = planDiv(r.a, r.b.v, ctx); if (!p.keep) r = p.tree; }
      ctx.lowMemo.set(k, r);
      return r;
    }
    return go(root);
  }

  // ---------------------------------------------------------------
  // 多項式（2^32 を法とする整数係数）
  //   Map<単項式のキー, { m: [[原子の番号, 指数], …], c: 係数 }>
  //   原子 = 変数、または除算など多項式として展開できない部分式
  // ---------------------------------------------------------------
  const TOO_BIG = { tooBig: true };
  const mkey = m => m.map(x => x[0] + '^' + x[1]).join('*');
  const mdeg = m => m.reduce((s, x) => s + x[1], 0);
  function mcmp(a, b) {
    const da = mdeg(a), db = mdeg(b);
    if (da !== db) return db - da;
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      if (a[i][0] !== b[i][0]) return a[i][0] - b[i][0];
      if (a[i][1] !== b[i][1]) return b[i][1] - a[i][1];
    }
    return a.length - b.length;
  }
  function mMul(a, b) {
    const r = [];
    let i = 0, j = 0;
    while (i < a.length || j < b.length) {
      if (j >= b.length || (i < a.length && a[i][0] < b[j][0])) r.push(a[i++]);
      else if (i >= a.length || b[j][0] < a[i][0]) r.push(b[j++]);
      else { r.push([a[i][0], a[i][1] + b[j][1]]); i++; j++; }
    }
    return r;
  }
  function pAddTo(p, m, c) {
    const k = mkey(m), t = p.get(k);
    const v = u32((t ? t.c : 0n) + c);
    if (v === 0n) p.delete(k); else p.set(k, { m: m, c: v });
  }
  function pConst(c) { const p = new Map(); pAddTo(p, [], BigInt(c)); return p; }
  function pAtom(id) { const p = new Map(); pAddTo(p, [[id, 1]], 1n); return p; }
  function pAdd(a, b, sgn) {
    const p = new Map(a);
    b.forEach(function (t) { pAddTo(p, t.m, sgn < 0 ? -t.c : t.c); });
    if (p.size > TERM_LIMIT) throw TOO_BIG;
    return p;
  }
  function pMul(a, b) {
    const p = new Map();
    a.forEach(function (ta) {
      b.forEach(function (tb) { pAddTo(p, mMul(ta.m, tb.m), ta.c * tb.c); });
      if (p.size > TERM_LIMIT) throw TOO_BIG;
    });
    return p;
  }
  const pTerms = p => Array.from(p.values()).sort((x, y) => mcmp(x.m, y.m));
  const pKey = p => pTerms(p).map(t => mkey(t.m) + ':' + t.c).join(';');
  const leadSign = p => { const t = pTerms(p); return t.length && cen(t[0].c) < 0n ? -1 : 1; };
  // 係数に s を掛けて g で割る（g は全係数の約数）
  function pScale(p, s, g) {
    const r = new Map();
    p.forEach(function (t, k) { r.set(k, { m: t.m, c: u32(cen(t.c) * s / g) }); });
    return r;
  }
  const bgcd = (a, b) => { while (b) { const t = a % b; a = b; b = t; } return a; };
  function pGcd(p) {
    let g = 0n;
    p.forEach(function (t) { const c = cen(t.c); g = bgcd(g, c < 0n ? -c : c); });
    return g;
  }
  function atomId(reg, n) {
    const k = key(n);
    let id = reg.ids.get(k);
    if (id === undefined) { id = reg.atoms.length; reg.atoms.push(n); reg.ids.set(k, id); }
    return id;
  }
  function toPoly(n, reg) {
    switch (n.t) {
      case 'num': return pConst(n.v);
      case 'neg': return pAdd(new Map(), toPoly(n.a, reg), -1);
      case 'add': return pAdd(toPoly(n.a, reg), toPoly(n.b, reg), 1);
      case 'sub': return pAdd(toPoly(n.a, reg), toPoly(n.b, reg), -1);
      case 'mul': return pMul(toPoly(n.a, reg), toPoly(n.b, reg));
      case 'pow': {
        const b = toPoly(n.a, reg);
        let p = pConst(1n);
        for (let i = 0; i < n.n; i++) p = pMul(p, b);
        return p;
      }
      default: return pAtom(atomId(reg, n));
    }
  }

  // 係数 c（正）と単項式から項の木を作る。10*x*x のように左から順に掛ける形にする
  function termTree(c, m, reg) {
    if (m.every(x => x[1] <= 3)) {
      let acc = c === 1n ? null : num(c);
      m.forEach(function (x) { for (let i = 0; i < x[1]; i++) acc = acc ? mul(acc, reg.atoms[x[0]]) : reg.atoms[x[0]]; });
      return acc;
    }
    let mono = null;
    m.forEach(function (x) { const t = powTree(reg.atoms[x[0]], x[1]); mono = mono ? mul(mono, t) : t; });
    return c === 1n ? mono : mul(num(c), mono);
  }
  // 展開した形（次数の高い順に項を並べた和）
  function plainItems(P, hc) {
    const items = [];
    let c0 = 0n;
    pTerms(P).forEach(function (t) {
      const c = cen(t.c);
      if (!t.m.length) { c0 = c; return; }
      items.push({ sign: c < 0n ? -1 : 1, tree: termTree(c < 0n ? -c : c, t.m, hc.reg) });
    });
    return { items: items, c0: c0 };
  }

  // ---------------------------------------------------------------
  // 多項式の計算方法を決める（ホーナー法と共通因数のくくり出し）
  //   plain : 展開した形のまま
  //   split : P = ±(v1 + v2 + …) × g × Q + R     （v でくくり出す。g は Q から v の側に移した定数）
  //   gcd   : P = ±g × inner + c0                （係数に共通の定数をくくり出す）
  // ---------------------------------------------------------------
  const sumOf = r => sumTree(r.items, r.c0);
  // rv = null のときは完成形、{ k, idx } のときは k 番目までの判断だけを反映した途中の形
  function render(plan, rv, hc) {
    const ix = rv ? rv.idx.get(plan) : null;
    if (plan.type === 'plain' || (rv && !(ix && ix.d1 < rv.k))) return plainItems(plan.poly, hc);
    if (plan.type === 'gcd') {
      return { items: [{ sign: plan.sign, tree: mul(num(plan.g), sumOf(render(plan.inner, rv, hc))) }], c0: plan.c0 };
    }
    const moved = plan.g > 1n && (!rv || ix.d2 < rv.k);
    let left;
    if (plan.vs.length === 1) {
      const a = hc.reg.atoms[plan.vs[0]];
      left = moved ? mul(num(plan.g), a) : a;
    } else {
      left = sumTree(plan.vs.map(v => ({ sign: 1, tree: hc.reg.atoms[v] })), 0n);
    }
    const inner = plan.g > 1n && !moved ? sumOf(plainItems(plan.qfull, hc)) : sumOf(render(plan.Q, rv, hc));
    const rest = plan.R ? render(plan.R, rv, hc) : { items: [], c0: 0n };
    return { items: [{ sign: plan.qsign, tree: mul(left, inner) }].concat(rest.items), c0: rest.c0 };
  }
  function H(P, hc) {
    const pk = pKey(P);
    if (hc.memo.has(pk)) return hc.memo.get(pk);
    const terms = pTerms(P);
    const nc = terms.filter(t => t.m.length);
    let best = { type: 'plain', poly: P };
    if (nc.length >= 2) {
      hc.calls++;
      const thrifty = hc.calls > 1200;
      const cands = [best];
      const cnt = new Map();
      nc.forEach(function (t) { t.m.forEach(function (x) { cnt.set(x[0], (cnt.get(x[0]) || 0) + 1); }); });
      const vs = Array.from(cnt.entries()).filter(e => e[1] >= 2)
        .sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(e => e[0]).slice(0, thrifty ? 1 : 3);
      vs.forEach(function (v) {
        let Q = new Map();
        const R = new Map();
        terms.forEach(function (t) {
          const i = t.m.findIndex(x => x[0] === v);
          if (i < 0) { R.set(mkey(t.m), t); return; }
          const m = t.m.slice();
          if (m[i][1] === 1) m.splice(i, 1); else m[i] = [v, m[i][1] - 1];
          Q.set(mkey(m), { m: m, c: t.c });
        });
        const qsign = leadSign(Q);
        if (qsign < 0) Q = pScale(Q, -1n, 1n);
        const Rp = R.size ? H(R, hc) : null;
        const a = { type: 'split', poly: P, vs: [v], g: 1n, qsign: qsign, qfull: Q, Q: H(Q, hc), R: Rp };
        cands.push(a);
        const g = pGcd(Q);
        if (g > 1n && !thrifty) {
          cands.push({ type: 'split', poly: P, vs: [v], g: g, qsign: qsign, qfull: Q, Q: H(pScale(Q, 1n, g), hc), R: Rp });
        }
        // a*Q + b*Q + … → (a + b)*Q + …
        if (Rp && Rp.type === 'split' && Rp.g === 1n && Rp.qsign === qsign && Rp.vs.indexOf(v) < 0 && pKey(Rp.qfull) === pKey(Q)) {
          cands.push({ type: 'split', poly: P, vs: [v].concat(Rp.vs), g: 1n, qsign: qsign, qfull: Q, Q: a.Q, R: Rp.R });
        }
      });
      const gAll = pGcd(P);
      if (gAll > 1n) {
        const s = leadSign(P);
        cands.push({ type: 'gcd', poly: P, g: gAll, sign: s, inner: H(pScale(P, BigInt(s), gAll), hc), c0: 0n });
      }
      const ct = P.get('');
      if (ct && !thrifty) {
        const Pn = new Map(P);
        Pn.delete('');
        const g2 = pGcd(Pn);
        if (g2 > 1n && g2 !== gAll) {
          const s = leadSign(Pn);
          cands.push({ type: 'gcd', poly: P, g: g2, sign: s, inner: H(pScale(Pn, BigInt(s), g2), hc), c0: cen(ct.c) });
        }
      }
      let bm = null;
      cands.forEach(function (c) {
        const m = measure(lowerAll(sumOf(render(c, null, hc)), hc.ctx), hc.ctx);
        if (!bm || better(m, bm)) { bm = m; best = c; }
      });
    }
    hc.memo.set(pk, best);
    return best;
  }
  // 判断を外側から順に並べる（途中経過の表示に使う）
  function decisions(plan) {
    const list = [], idx = new Map();
    (function visit(p) {
      if (!p || p.type === 'plain' || idx.has(p)) return;
      const ix = { d1: list.length };
      idx.set(p, ix);
      list.push({ plan: p, stage: 1 });
      if (p.type === 'split') {
        if (p.g > 1n) { ix.d2 = list.length; list.push({ plan: p, stage: 2 }); }
        visit(p.Q); visit(p.R);
      } else visit(p.inner);
    })(plan);
    return { list: list, idx: idx };
  }

  // ---------------------------------------------------------------
  // 変形の列を作る
  //   steps[k] = { rule, msg, tree, prev, focusOld, focusNew, cost, kept?, cands?, magic? }
  // ---------------------------------------------------------------
  function emit(st, rule, msg, newRoot, extra) {
    const old = st.root;
    const d = diff(old, newRoot);
    st.root = newRoot;
    st.steps.push(Object.assign({
      rule: rule, msg: msg, tree: newRoot, prev: old,
      focusOld: d ? d.o : null, focusNew: d ? d.n : null,
      cost: analyze(newRoot, st.P)
    }, extra || {}));
  }

  // ---- (1) 定数の畳み込みと自明な演算の除去 ----
  const UNIT = { S: 1, A: 1, M: 1, D: 1, F: 1, cpu: 'none' };
  const opCount = n => analyze(n, UNIT).total;       // 演算の回数（同じ部分式は 1 回と数える）
  function localRule(n, P) {
    const R = (rule, msg, node) => ({ rule: rule, msg: msg, node: node });
    const T = toText;
    if (n.t === 'neg') {
      if (n.a.t === 'num') return R('定数の畳み込み', '定数だけの計算は、コンパイル時に済ませておきます。', snum(-n.a.v));
      if (n.a.t === 'neg') return R('不要な演算の除去', '符号の反転を 2 回行うと元の値に戻るので、どちらも取り除きます。', n.a.a);
      return null;
    }
    if (n.t !== 'add' && n.t !== 'sub' && n.t !== 'mul' && n.t !== 'div') return null;
    const a = n.a, b = n.b;
    const isN = (x, v) => x.t === 'num' && x.v === v;
    if (n.t === 'div' && isN(b, 0n)) throw UserErr('0 で割っています（' + T(n) + '）。', undefined);
    if (a.t === 'num' && b.t === 'num') {
      const v = evaluate(n, {});
      // 表示どおりの値で計算した結果が負になるときは、負の数として表示する（2 - 5 → -3）
      const x = sval(a), y = sval(b);
      const exact = n.t === 'add' ? x + y : n.t === 'sub' ? x - y : n.t === 'mul' ? x * y : 0n;
      const node = exact < 0n && exact > -HALF ? snum(v) : num(v);
      return R('定数の畳み込み', '定数どうしの計算 ' + T(n) + ' は、コンパイル時に計算して ' + sval(node) +
        ' にしておきます。' + (node.sg ? '（符号なし 32 ビットでは ' + v + ' です。）' : exact >= MOD ? '（2^32 以上の桁はあふれて捨てられます。）' : ''), node);
    }
    if (n.t === 'mul') {
      if (isN(a, 0n) || isN(b, 0n)) return R('不要な演算の除去', '0 を掛けた結果は必ず 0 なので、計算する必要がありません。', num(0));
      if (isN(a, 1n)) return R('不要な演算の除去', '1 を掛けても値は変わらないので、乗算を取り除きます。', b);
      if (isN(b, 1n)) return R('不要な演算の除去', '1 を掛けても値は変わらないので、乗算を取り除きます。', a);
      // 定数の因数が 2 つ以上あればまとめる
      const fs = [];
      (function fl(x) { if (x.t === 'mul') { fl(x.a); fl(x.b); } else fs.push(x); })(n);
      const ns = fs.filter(x => x.t === 'num');
      if (ns.length >= 2) {
        const exact = ns.reduce((s, x) => s * sval(x), 1n);
        const c = u32(exact);
        const cn = exact < 0n && exact > -HALF ? snum(c) : num(c);
        let acc = null;
        fs.forEach(function (x) { if (x.t !== 'num') acc = acc ? mul(acc, x) : x; });
        const node = c === 0n || !acc ? cn : c === 1n ? acc : mul(cn, acc);
        if (opCount(node) > opCount(n)) return null;      // 使い回していた部分式がばらばらになる場合はやめる
        return R('定数の畳み込み', '定数の因数 ' + ns.map(x => String(sval(x))).join('、') + ' は先に掛け合わせて ' + sval(cn) + ' にしておきます。' +
          (exact >= MOD ? '（積は ' + exact + ' ですが、2^32 以上の桁はあふれて捨てられます。）' : ''), node);
      }
      return null;
    }
    if (n.t === 'div') {
      if (isN(b, 1n)) return R('不要な演算の除去', '1 で割っても値は変わらないので、除算を取り除きます。', a);
      if (b.t === 'num' && a.t === 'div' && a.b.t === 'num' && a.b.v * b.v < MOD) {
        return R('除算をまとめる', a.b.v + ' で割ってからさらに ' + b.v + ' で割るのは、' + (a.b.v * b.v) +
          ' で 1 回割るのと同じです（余りを切り捨てる整数の除算の性質）。', div(a.a, num(a.b.v * b.v)));
      }
      return null;
    }
    // 加減算
    if (n.t === 'add') {
      if (isN(a, 0n)) return R('不要な演算の除去', '0 を足しても値は変わらないので、加算を取り除きます。', b);
      if (isN(b, 0n)) return R('不要な演算の除去', '0 を足しても値は変わらないので、加算を取り除きます。', a);
    } else {
      if (isN(b, 0n)) return R('不要な演算の除去', '0 を引いても値は変わらないので、減算を取り除きます。', a);
      if (isN(a, 0n) && P.S <= P.A) return R('不要な演算の除去', '0 から引くのは、符号を反転するのと同じです。', neg(b));
      if (key(a) === key(b)) return R('不要な演算の除去', '同じものどうしを引くと必ず 0 になるので、計算する必要がありません。', num(0));
    }
    const ts = [];
    (function fl(x, s) {
      if (x.t === 'add') { fl(x.a, s); fl(x.b, s); }
      else if (x.t === 'sub') { fl(x.a, s); fl(x.b, -s); }
      else ts.push({ sign: s, tree: x });
    })(n, 1);
    const ns = ts.filter(x => x.tree.t === 'num');
    if (ns.length >= 2) {
      let c = ns.reduce((s, x) => s + BigInt(x.sign) * sval(x.tree), 0n);
      if (c >= MOD || c <= -MOD) c = cen(u32(c));
      const node = sumTree(ts.filter(x => x.tree.t !== 'num'), c);
      if (opCount(node) > opCount(n)) return null;
      return R('定数の畳み込み', '定数の項は先に計算して、1 つにまとめておきます。', node);
    }
    if (n.t === 'add' && b.t === 'num' && b.sg) return R('符号の整理', '負の定数を足すのは、その絶対値を引くのと同じです。', sub(a, num(-b.v)));
    if (n.t === 'add' && a.t === 'num' && a.sg) return R('符号の整理', '負の定数を足すのは、その絶対値を引くのと同じです。', sub(b, num(-a.v)));
    if (n.t === 'sub' && b.t === 'num' && b.sg) return R('符号の整理', '負の定数を引くのは、その絶対値を足すのと同じです。', add(a, num(-b.v)));
    return null;
  }
  // べき乗をすべて乗算に直す。10*x^2 は 10*(x*x) ではなく 10*x*x の形にする
  function expandPows(root) {
    const memo = new Map();
    let any = false, big = null;
    function go(n) {
      if (memo.has(n)) return memo.get(n);
      const ks = kids(n);
      let r;
      if (!ks.length) r = n;
      else if (n.t === 'mul' && n.b.t === 'pow' && n.b.n >= 2 && n.b.n <= 3) {
        any = true;
        const base = go(n.b.a);
        r = go(n.a);
        for (let i = 0; i < n.b.n; i++) r = mul(r, base);
      } else if (n.t === 'pow') {
        any = true;
        const a = go(n.a);
        if (n.n >= 4 && (!big || n.n > big.n)) big = n;
        r = n.n === 0 ? num(1) : powTree(a, n.n);
      } else r = withKids(n, ks.map(go));
      memo.set(n, r);
      return r;
    }
    const nr = go(root);
    return any ? { root: nr, big: big } : null;
  }
  function simplifyPhase(st) {
    const pw = expandPows(st.root);
    if (pw) {
      let msg = 'べき乗の機械語命令はないので、乗算に直します。';
      if (pw.big) msg += pw.big.n + ' 乗は、途中の積を 1 回だけ計算して使い回すと、乗算が ' + (pw.big.n - 1) + ' 回ではなく ' + powMuls(pw.big.n) + ' 回で済みます。';
      emit(st, 'べき乗を乗算に直す', msg, pw.root);
    }
    for (let guard = 0; guard < 400; guard++) {
      let found = null;
      const go = function (n) {             // 内側・左側から探し、最初に当てはまった規則を 1 つ適用する
        if (found) return n;
        const ks = kids(n);
        if (ks.length) {
          const nk = ks.map(go);
          if (found) return withKids(n, nk);
        }
        const r = localRule(n, st.P);
        if (r) { found = r; return r.node; }
        return n;
      };
      const nr = go(st.root);
      if (!found) return;
      emit(st, found.rule, found.msg, nr);
    }
  }

  // ---- (2) 展開・ホーナー法・共通因数のくくり出し ----
  function divPaths(n, path, out) {      // この領域の中にある除算（入れ子の内側は含めない）
    if (n.t === 'div') { out.push(path); return out; }
    if (n.t === 'neg' || n.t === 'pow') divPaths(n.a, path.concat('a'), out);
    else if (n.t === 'add' || n.t === 'sub' || n.t === 'mul') {
      divPaths(n.a, path.concat('a'), out);
      divPaths(n.b, path.concat('b'), out);
    }
    return out;
  }
  function optimizeRegion(st, path) {
    divPaths(getAt(st.root, path), [], []).forEach(function (rel) {
      optimizeRegion(st, path.concat(rel, 'a'));
      optimizeRegion(st, path.concat(rel, 'b'));
    });
    const reg0 = getAt(st.root, path);
    if (!kids(reg0).length || reg0.t === 'div') return;
    const hc = { ctx: st.ctx, reg: { ids: new Map(), atoms: [] }, memo: new Map(), calls: 0 };
    let P;
    try { P = toPoly(reg0, hc.reg); } catch (e) { if (e === TOO_BIG) return; throw e; }
    const plan = H(P, hc);
    const fin = sumOf(render(plan, null, hc));
    const m0 = measure(lowerAll(reg0, st.ctx), st.ctx), m1 = measure(lowerAll(fin, st.ctx), st.ctx);
    if (!(m1.total < m0.total - EPS)) return;
    const name = v => quote(hc.reg.atoms[v]);
    const dc = decisions(plan);
    const put = function (rule, msg, t) {
      const cur = getAt(st.root, path);
      if (key(cur) === key(t)) return;           // 項や因数の順序が違うだけなら省く
      emit(st, rule, msg, setAt(st.root, path, t));
    };
    const hasParen = (function f(n) {
      return (n.t === 'mul' && (n.a.t === 'add' || n.a.t === 'sub' || n.b.t === 'add' || n.b.t === 'sub')) ||
        (n.t !== 'div' && kids(n).some(f));
    })(reg0);
    put(hasParen ? '展開して整理する' : '式を整理する',
      (hasParen ? '括弧を展開し、' : '') + '同じ種類の項をまとめ、定数を前に出して、次数の高い順に並べます。', sumOf(render(plan, { k: 0, idx: dc.idx }, hc)));
    dc.list.forEach(function (d, i) {
      const p = d.plan;
      let rule, msg;
      if (p.type === 'gcd') {
        rule = '定数の共通因数をくくり出す';
        msg = '係数がどれも ' + p.g + ' の倍数なので、' + p.g + ' をくくり出します。定数との乗算が 1 回で済みます。';
      } else if (d.stage === 2) {
        rule = '定数の共通因数をくくり出す';
        msg = '括弧の中の係数がどれも ' + p.g + ' の倍数なので、' + p.g + ' をくくり出して ' + name(p.vs[0]) + ' の側に掛けます。' +
          '定数との乗算は、このあとシフトと加減算に置き換えます。';
      } else if (p.vs.length > 1) {
        rule = '共通の因数でまとめる';
        msg = p.vs.map(name).join(' と ') + ' のどれでくくっても、相手が同じ ' + quote(sumOf(plainItems(p.qfull, hc))) + ' になるので、共通の因数としてまとめます。';
      } else {
        const v = p.vs[0];
        const cnt = pTerms(p.poly).filter(t => t.m.some(x => x[0] === v)).length;
        rule = 'ホーナー法（くくり出し）';
        msg = name(v) + ' を含む ' + cnt + ' つの項から ' + name(v) + ' をくくり出します。' + name(v) + ' を掛ける回数が減ります。';
      }
      put(rule, msg, sumOf(render(plan, { k: i + 1, idx: dc.idx }, hc)));
    });
    // 念のため、完成形に一致させる
    if (key(getAt(st.root, path)) !== key(fin)) put('展開して整理する', '式を整理します。', fin);
  }

  // ---- (3) 定数倍 → シフトと加減算、定数除算 → シフト／乗算 ----
  function lowerPhase(st) {
    const done = new Set();
    for (let guard = 0; guard < 400; guard++) {
      let target = null;
      (function find(n) {
        if (target) return;
        kids(n).forEach(find);
        if (target || done.has(key(n))) return;
        if (asCmul(n) || isConstDiv(n)) target = n;
      })(st.root);
      if (!target) return;
      const k = key(target);
      done.add(k);
      const M = st.P.M, D = st.P.D;
      const cm = asCmul(target);
      if (cm) {
        const p = planConst(cm.c, cm.E, st.ctx, target);
        const x = quote(cm.E);
        const cn = target.a.t === 'num' ? target.a : target.b;
        // 4294967293 のように書かれた定数は、2^32 を法として -3 と同じ
        const pre = cm.c < 0n && !cn.sg ? cn.v + ' は 2^32 − ' + (-cm.c) + ' なので、32 ビットの計算では ' + cm.c + ' 倍と同じ結果になります。' : '';
        if (p.keep) {
          const why = p.alt ? 'シフトと加減算に直すとコストが ' + fmtNum(p.alt.total) + ' になり、乗算（コスト ' + fmtNum(M) + '）より' +
            (p.alt.total > M + EPS ? '高くつく' : '速くならない') + 'ので、' : '';
          emit(st, '定数の乗算（そのまま）', pre + cm.c + ' 倍は、' + why + '乗算のままにします。', st.root,
            { kept: true, focusOld: target, focusNew: target, cands: p.cands });
        } else {
          let msg;
          if (cm.c > 0n && isPow2(cm.c)) msg = cm.c + ' = 2^' + tz(cm.c) + ' なので、' + cm.c + ' 倍は左に ' + tz(cm.c) + ' ビットのシフトで計算できます。';
          else if (cm.c === -1n) msg = pre + '-1 倍は、符号の反転と同じです（コスト ' + fmtNum(M) + ' → ' + fmtNum(p.alt.total) + '）。';
          else {
            msg = pre + cm.c + ' = ' + p.formula + ' なので、' + x + ' の ' + cm.c + ' 倍はシフトと加減算だけで計算できます';
            msg += Math.abs(M - p.alt.total) <= EPS ? '（コストは乗算と同じ ' + fmtNum(M) + ' ですが、乗算命令を使わずに済みます）。'
              : '（コスト ' + fmtNum(M) + ' → ' + fmtNum(p.alt.total) + '）。';
          }
          emit(st, cm.c > 0n && isPow2(cm.c) ? '乗算を左シフトに置き換える' : cm.c === -1n ? '乗算を符号反転に置き換える' : '乗算をシフトと加減算に置き換える', msg,
            replaceAll(st.root, k, p.tree), { cands: p.cands });
        }
      } else {
        const d = target.b.v;
        const p = planDiv(target.a, d, st.ctx);
        if (p.keep) {
          let why;
          if (!p.alt) why = '除数が 2^31 以上で、乗算とシフトに直す方法が使えないので、';
          else why = (isPow2(d) ? '右シフト' : '乗算と右シフト') + 'に直すとコストが ' + fmtNum(p.alt.total) + ' になり、除算（コスト ' + fmtNum(D) + '）より安くならないので、';
          emit(st, '定数の除算（そのまま）', d + ' での除算は、' + why + '除算のままにします。', st.root,
            { kept: true, focusOld: target, focusNew: target, cands: p.cands, magic: p.magic });
        } else if (isPow2(d)) {
          emit(st, '除算を右シフトに置き換える', d + ' = 2^' + tz(d) + ' なので、' + d + ' での除算は右に ' + tz(d) +
            ' ビットのシフトで計算できます（符号なし整数の場合）。', replaceAll(st.root, k, p.tree), { cands: p.cands });
        } else {
          const mg = p.magic;
          let msg = '1/' + d + ' ≒ ' + mg.c + ' / 2^' + mg.n + ' なので、' + mg.c + ' を掛けてから右に ' + mg.n +
            ' ビットシフトすると、' + d + ' で割った商になります。掛け算の結果は 32 ビットに収まらないので、64 ビットで計算します。';
          if (mg.c >= MOD) msg += 'この c は 33 ビットの数なので、実際の CPU では上位の桁の扱いに加算とシフトによる補正が加わります。';
          emit(st, '除算を乗算と右シフトに置き換える', msg, replaceAll(st.root, k, p.tree), { cands: p.cands, magic: mg });
        }
      }
    }
  }

  function fmtNum(v) {
    const r = Math.round(v * 100) / 100;
    return String(r);
  }

  function optimize(tree, P) {
    const st = { root: tree, steps: [], P: P, ctx: makeCtx(P) };
    st.steps.push({ rule: '', msg: '', tree: tree, prev: null, focusOld: null, focusNew: null, cost: analyze(tree, P) });
    simplifyPhase(st);
    optimizeRegion(st, []);
    lowerPhase(st);
    return { steps: st.steps, final: st.root };
  }

  // 元の式と各ステップの式が同じ値になることを、いくつもの値で確かめる
  function verify(orig, steps, vars, count, rnd) {
    rnd = rnd || Math.random;
    const r32 = () => BigInt(Math.floor(rnd() * 65536)) << 16n | BigInt(Math.floor(rnd() * 65536));
    const edge = [0n, 1n, 2n, 3n, 7n, 10n, 255n, 65535n, 65536n, HALF - 1n, HALF, HALF + 1n, MOD - 2n, MOD - 1n];
    let tested = 0;
    for (let i = 0; i < count; i++) {
      const env = {};
      vars.forEach(function (v) {
        const m = i < edge.length * 2 ? 0 : i % 3;
        env[v] = i < edge.length ? edge[i] : m === 0 ? edge[Math.floor(rnd() * edge.length)] : m === 1 ? BigInt(Math.floor(rnd() * 1000)) : r32();
      });
      let v0;
      try { v0 = evaluate(orig, env); } catch (e) { if (e && e.divzero) continue; throw e; }
      tested++;
      for (let s = 0; s < steps.length; s++) {
        let v;
        try { v = evaluate(steps[s].tree, env); } catch (e) { if (e && e.divzero) v = null; else throw e; }
        if (v !== v0) return { ok: false, tested: tested, step: s, env: env, expect: v0, got: v };
      }
    }
    return { ok: true, tested: tested };
  }

  global.SR = {
    parse: parse, analyze: analyze, optimize: optimize, evaluate: evaluate, verify: verify, magic: magic,
    print: print, toText: toText, key: key, kids: kids, fmtNum: fmtNum, cen: cen, letForm: letForm,
    CLASS: { logic: '論理演算・シフト', add: '加減算', mul: '乗算', div: '除算', fused: 'シフト付き加算' }
  };
})(typeof window !== 'undefined' ? window : globalThis);
