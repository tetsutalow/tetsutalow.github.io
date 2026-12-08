// exprtree.js
// 式の木を SVG に描く
//   ExprTree.draw(svg, 式の木, SR.analyze の結果, { focus: 強調する部分式 })
//   ・演算の節は種類ごとに色分けし、計算結果を入れる一時変数の名前を小さく添える
//   ・すでに計算した部分式をもう一度使うところは、点線の箱に一時変数の名前だけを書く
(function (global) {
  'use strict';
  const SR = global.SR;
  const NS = 'http://www.w3.org/2000/svg';
  const CW = 8.5;        // 等幅フォント 1 文字の幅の目安
  const TW = 6.8;        // 一時変数名（小さい字）の 1 文字の幅の目安
  const NH = 28;         // 節の高さ
  const LH = 54;         // 段の間隔
  const GAP = 12;        // 隣り合う部分木の間隔
  const PAD = 12;

  function el(tag, attrs, text) {
    const e = document.createElementNS(NS, tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    if (text !== undefined) e.textContent = text;
    return e;
  }

  // 描画用の木を作る
  function build(root, cost, focus) {
    const seen = new Set();
    const leaf = function (text, cls) { return { kind: 'leaf', cls: cls, sym: text, tmp: '', kids: [] }; };
    function mk(n, uns) {
      let v;
      if (n.t === 'num') v = leaf(String(uns ? n.v : (n.sg ? SR.cen(n.v) : n.v)), 'num');
      else if (n.t === 'var') v = leaf(n.name, 'var');
      else {
        const k = SR.key(n);
        const e = cost.info.get(k);
        const name = e && e.name && !e.absorbed && !e.merged ? e.name : '';
        if (seen.has(k) && name) v = { kind: 'reuse', cls: 'reuse', sym: name, tmp: '', kids: [] };   // 計算済みの値を使い回す
        else {
          seen.add(k);
          const cls = e && e.cls ? e.cls : 'add';
          const op = function (sym, c, kids, tmp) { return { kind: 'op', cls: c, sym: sym, tmp: tmp, kids: kids }; };
          switch (n.t) {
            case 'neg': v = op('−', cls, [mk(n.a, false)], name); break;
            case 'add': v = op('+', cls, [mk(n.a, false), mk(n.b, false)], name); break;
            case 'sub': v = op('−', cls, [mk(n.a, false), mk(n.b, false)], name); break;
            case 'mul': v = op('×', cls, [mk(n.a, false), mk(n.b, false)], name); break;
            case 'div': v = op('÷', cls, [mk(n.a, true), mk(n.b, true)], name); break;
            case 'pow': v = op('^', 'mul', [mk(n.a, false), leaf(String(n.n), 'num')], name); break;
            case 'shl': v = op('<< ' + n.n, cls, [mk(n.a, true)], name); break;
            case 'shr': v = op('>> ' + n.n, 'logic', [mk(n.a, true)], name); break;
            case 'mulshr':
              // 64 ビットの乗算と右シフトの 2 命令。乗算の結果を入れる一時変数は命令列から探す
              v = op('>> ' + n.n, 'logic', [op('×', 'mul', [mk(n.a, true), leaf(String(n.c), 'num')],
                (cost.instrs.find(function (x) { return x.key === k && x.wide; }) || { dst: '' }).dst)], name);
              break;
            default: v = leaf('?', 'var');
          }
        }
      }
      if (n === focus) v.focus = true;
      return v;
    }
    return mk(root, true);
  }

  function measure(v, depth) {
    const symW = v.sym.length * CW;
    v.symW = symW;
    v.w0 = Math.max(v.kind === 'leaf' ? 30 : 32, 16 + symW + (v.tmp ? 5 + v.tmp.length * TW : 0));
    v.depth = depth;
    v.maxDepth = depth;
    let kw = 0;
    v.kids.forEach(function (c, i) {
      measure(c, depth + 1);
      kw += c.W + (i ? GAP : 0);
      v.maxDepth = Math.max(v.maxDepth, c.maxDepth);
    });
    v.kw = kw;
    v.W = Math.max(v.w0, kw);
  }
  function place(v, left) {
    v.left = left;
    v.y = PAD + v.depth * LH + NH / 2;
    if (!v.kids.length) { v.x = left + v.W / 2; return; }
    let x = left + (v.W - v.kw) / 2;
    v.kids.forEach(function (c) { place(c, x); x += c.W + GAP; });
    v.x = (v.kids[0].x + v.kids[v.kids.length - 1].x) / 2;
  }

  function draw(svg, root, cost, opt) {
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    const v = build(root, cost, opt && opt.focus);
    measure(v, 0);
    place(v, PAD);
    const w = Math.ceil(v.W + PAD * 2), h = Math.ceil(PAD * 2 + v.maxDepth * LH + NH);
    svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    svg.setAttribute('width', w);
    svg.setAttribute('height', h);
    const gF = el('g'), gE = el('g'), gN = el('g');
    svg.appendChild(gF); svg.appendChild(gE); svg.appendChild(gN);
    (function paint(n) {
      if (n.focus) {
        gF.appendChild(el('rect', {
          'class': 'focus', x: n.left - 5, y: n.y - NH / 2 - 6, width: n.W + 10,
          height: (n.maxDepth - n.depth) * LH + NH + 12, rx: 8
        }));
      }
      n.kids.forEach(function (c) {
        gE.appendChild(el('line', { 'class': 'edge', x1: n.x, y1: n.y + NH / 2, x2: c.x, y2: c.y - NH / 2 }));
        paint(c);
      });
      const g = el('g', { 'class': n.kind + ' ' + n.cls });
      g.appendChild(el('rect', { x: n.x - n.w0 / 2, y: n.y - NH / 2, width: n.w0, height: NH, rx: n.kind === 'leaf' ? 5 : NH / 2 }));
      if (n.tmp) {
        const x0 = n.x - n.w0 / 2 + 8;
        g.appendChild(el('text', { x: x0 + n.symW / 2, y: n.y }, n.sym));
        g.appendChild(el('text', { 'class': 'tmp', x: x0 + n.symW + 5, y: n.y + 1 }, n.tmp));
      } else {
        g.appendChild(el('text', { x: n.x, y: n.y }, n.sym));
      }
      gN.appendChild(g);
    })(v);
  }

  global.ExprTree = { draw: draw };
})(window);
