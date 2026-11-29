// flowgraph.js
// フローグラフの配置と描画（SVG）
//   layout : 基本ブロックと辺の座標を決める
//   render : SVG に描く（計算中のブロックの強調、使用定義連鎖の矢印を重ねられる）
//
// goto のないプログラムの配置は教科書 図 7.3 の描き方に合わせている。
//   ・文の並びは上から下へ
//   ・if は真の側を左、偽の側を右に並べ、下で合流させる
//   ・while は条件のブロックを上に置き、本体の最後から左側を回って条件へ戻り、
//     ループを抜ける辺は右側を回って下へ出る
// goto のあるプログラムは構造が決まらないので、基本ブロックを上から下へ 1 列に並べ、
//   ・すぐ下のブロックへ進む辺はまっすぐ下へ
//   ・前へ戻る辺は左側、先へ跳ぶ辺は右側を通す
(function (global) {
  'use strict';

  const FONT = 'Consolas, Menlo, "BIZ UDGothic", "MS Gothic", monospace';
  const FONT_SIZE = 14;
  const C = {
    ROW: 22,        // 文 1 行の高さ
    PADY: 5,        // ブロック上下の余白
    NAMEW: 26,      // ブロック名（A, B, …）の欄の幅
    PADX: 9,        // 文の左右の余白
    NUMGAP: 14,     // 文と丸数字の間
    NUMW: 18,       // 丸数字の幅
    MINW: 96,       // ブロックの最小幅
    GAP: 28,        // 上下に並ぶ要素の間隔
    IF_TOP: 8,      // if の分岐先の上の余白
    IF_BOT: 16,     // if の分岐先の下（合流点まで）の余白
    HGAP: 26,       // if の左右の分岐の間隔
    LANE: 22,       // while の戻り辺・出口辺を通す余白
    WH_TOP: 16,     // while の条件ブロックの上（戻り辺が合流する場所）
    BACK: 14,       // 本体の下から戻り辺までの高さ
    EXIT: 14,       // 戻り辺から出口辺までの高さ
    EMPTY: 14,      // 空の分岐の半幅
    MARGIN: 22,     // 図の周囲の余白
    ENTRY: 26,      // 入口・出口の矢印の長さ
    COL_GAP: 32,    // 1 列に並べるときのブロックの間隔
    COL_LANE: 24,   // 1 列に並べるとき、ブロックの端から最初の通り道までの距離
    COL_STEP: 15    // 通り道どうしの間隔
  };

  // 文字幅の見積もり（ブラウザでは canvas で実測したものを渡す）
  function estimate(text) {
    let w = 0;
    for (const ch of text) w += ch.charCodeAt(0) < 0x2000 ? FONT_SIZE * 0.6 : FONT_SIZE;
    return w;
  }

  function dedupe(pts) {
    return pts.filter((p, i) => i === 0 || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1]);
  }

  // 文ごとの行の位置（使用定義連鎖の矢印に使う）
  function rowsOf(model, B) {
    const rows = [];
    B.forEach(function (b) {
      model.blocks[b.id].stmts.forEach(function (no, i) {
        rows[no] = { b: b.id, i: i, y: b.y + C.PADY + i * C.ROW + C.ROW / 2, xl: b.x, xr: b.x + b.w };
      });
    });
    return rows;
  }

  // goto のあるプログラム：基本ブロックを 1 列に並べる
  function layoutColumn(model, B) {
    const nb = B.length;
    const maxW = Math.max.apply(null, B.map(b => b.w));

    // --- 辺の通し方を決める ---
    //   entry : 入口から最初のブロックへ      exit : 最後のブロックから出口へ（まっすぐ下）
    //   down  : すぐ下のブロックへ（まっすぐ下） left : 前へ戻る（左側）   right : 先へ跳ぶ（右側）
    // lo〜hi は、通り道が上下に占めるブロックの範囲（出口は nb とする）
    const downUsed = new Set();
    let exitUsed = false;
    const routes = model.edges.map(function (e) {
      if (e.from === -1) return { e: e, kind: 'entry' };
      if (e.to === -2) {
        if (e.from === nb - 1 && !exitUsed) { exitUsed = true; return { e: e, kind: 'exit' }; }
        return { e: e, kind: 'right', lo: e.from, hi: nb };
      }
      if (e.to === e.from + 1 && !downUsed.has(e.from)) { downUsed.add(e.from); return { e: e, kind: 'down' }; }
      if (e.to > e.from) return { e: e, kind: 'right', lo: e.from, hi: e.to };
      return { e: e, kind: 'left', lo: e.to, hi: e.from };
    });

    // --- 通り道（縦線を通す位置）の割り当て。短い辺ほど内側、重ならない辺は同じ通り道を使う ---
    function assignLanes(list) {
      const lanes = [];
      const single = r => r.lo === r.hi;                 // 自分自身へ戻る辺
      const clash = (q, r) => (q.lo < r.hi && r.lo < q.hi) || ((single(q) || single(r)) && q.lo <= r.hi && r.lo <= q.hi);
      list.slice().sort((a, b) => (a.hi - a.lo) - (b.hi - b.lo) || a.lo - b.lo).forEach(function (r) {
        let k = 0;
        while (lanes[k] && lanes[k].some(q => clash(q, r))) k++;
        (lanes[k] = lanes[k] || []).push(r);
        r.lane = k;
      });
      return lanes.length;
    }
    const lefts = routes.filter(r => r.kind === 'left'), rights = routes.filter(r => r.kind === 'right');
    const nL = assignLanes(lefts), nR = assignLanes(rights);
    const extent = n => n ? C.COL_LANE + (n - 1) * C.COL_STEP + 12 : 0;

    // --- ブロックの位置 ---
    const cx = C.MARGIN + extent(nL) + maxW / 2;
    let y = C.MARGIN + C.ENTRY;
    B.forEach(function (b) {
      b.x = cx - b.w / 2;
      b.y = y;
      b.tag = model.blocks[b.id].labels.map(l => l + ':').join(' ');
      y += b.h + C.COL_GAP;
    });
    const lastBottom = y - C.COL_GAP;
    const hasExit = model.edges.some(e => e.to === -2);
    const yEnd = lastBottom + C.ENTRY + 6;
    const yExitJoin = yEnd - 18;                         // 右側から出口へ向かう辺が合流する高さ
    const xl = k => cx - maxW / 2 - C.COL_LANE - k * C.COL_STEP;
    const xr = k => cx + maxW / 2 + C.COL_LANE + k * C.COL_STEP;

    // --- ブロックの側面のどこから出入りするか ---
    // 入ってくる辺は 1 か所にまとめ（合流させる）、出ていく辺と線が交わらない順に上から並べる。
    //   左側（上へ戻る辺）  ：出ていく辺（内側の通り道から順）→ 入ってくる辺
    //   右側（下へ跳ぶ辺）  ：入ってくる辺 → 出ていく辺（外側の通り道から順）
    const portY = new Map();                             // 辺 → {out: 出る高さ, in: 入る高さ}
    const setPort = function (r, key, y) { portY.set(r.e, Object.assign(portY.get(r.e) || {}, { [key]: y })); };
    B.forEach(function (b) {
      const side = function (ins, outs, outsFirst) {
        outs.sort((p, q) => (outsFirst ? 1 : -1) * (p.lane - q.lane));
        const n = outs.length + (ins.length ? 1 : 0);
        const y = j => b.y + b.h * (j + 1) / (n + 1);
        outs.forEach((r, j) => setPort(r, 'out', y(outsFirst ? j : j + (ins.length ? 1 : 0))));
        ins.forEach(r => setPort(r, 'in', y(outsFirst ? outs.length : 0)));
      };
      side(lefts.filter(r => r.e.to === b.id), lefts.filter(r => r.e.from === b.id), true);
      side(rights.filter(r => r.e.to === b.id), rights.filter(r => r.e.from === b.id), false);
    });

    // --- 経路 ---
    const LABEL = { T: '真', F: '偽' };
    const edges = routes.map(function (r) {
      const e = r.e, s = B[e.from], t = B[e.to];
      const out = { from: e.from, to: e.to, label: LABEL[e.label] || '', la: 'start', back: !!e.back };
      if (r.kind === 'entry') {
        out.pts = [[cx, C.MARGIN], [cx, t.y]];
      } else if (r.kind === 'down') {
        out.pts = [[cx, s.y + s.h], [cx, t.y]];
        out.lx = cx + 6; out.ly = s.y + s.h + 13;
      } else if (r.kind === 'exit') {
        out.pts = [[cx, s.y + s.h], [cx, yEnd]];
        out.lx = cx - 6; out.ly = s.y + s.h + 13; out.la = 'end';
      } else if (r.kind === 'left') {
        const py = portY.get(e), x = xl(r.lane);
        out.pts = [[s.x, py.out], [x, py.out], [x, py.in], [t.x, py.in]];
        out.lx = s.x - 5; out.ly = py.out - 4; out.la = 'end';
      } else {
        const py = portY.get(e), x = xr(r.lane);
        out.pts = t ? [[s.x + s.w, py.out], [x, py.out], [x, py.in], [t.x + t.w, py.in]]
                    : [[s.x + s.w, py.out], [x, py.out], [x, yExitJoin], [cx, yExitJoin], [cx, yEnd]];
        out.lx = s.x + s.w + 5; out.ly = py.out - 4;
      }
      return out;
    });

    return {
      blocks: B, edges: edges, rows: rowsOf(model, B), cx: cx,
      width: C.MARGIN * 2 + extent(nL) + maxW + extent(nR),
      height: (hasExit ? yEnd : lastBottom) + C.MARGIN
    };
  }

  function layout(model, measure) {
    measure = measure || estimate;
    const B = model.blocks.map(function (b) {
      const tw = Math.max.apply(null, b.stmts.map(no => measure(model.stmts[no].label)));
      const w = Math.max(C.MINW, Math.ceil(C.NAMEW + C.PADX + tw + C.NUMGAP + C.NUMW + C.PADX));
      return { id: b.id, w: w, h: b.stmts.length * C.ROW + 2 * C.PADY, x: 0, y: 0, tag: '' };
    });
    if (!model.region) return layoutColumn(model, B);

    // --- 大きさ（l, r は中心軸から左右への広がり、h は高さ） ---
    function size(node) {
      if (node.type === 'block') {
        node.l = node.r = B[node.block].w / 2;
        node.h = B[node.block].h;
      } else if (node.type === 'seq') {
        node.items.forEach(size);
        if (!node.items.length) {
          node.l = node.r = C.EMPTY;
          node.h = 0;
        } else {
          node.l = Math.max.apply(null, node.items.map(it => it.l));
          node.r = Math.max.apply(null, node.items.map(it => it.r));
          node.h = node.items.reduce((sum, it) => sum + it.h, 0) + C.GAP * (node.items.length - 1);
        }
      } else if (node.type === 'if') {
        size(node.then);
        size(node.else);
        node.tx = -(C.HGAP / 2 + node.then.r);           // 真の側の中心軸
        node.ex = C.HGAP / 2 + node.else.l;              // 偽の側の中心軸
        node.l = C.HGAP / 2 + node.then.r + node.then.l;
        node.r = C.HGAP / 2 + node.else.l + node.else.r;
        node.h = C.IF_TOP + Math.max(node.then.h, node.else.h) + C.IF_BOT;
      } else {
        const hb = B[node.header];
        size(node.body);
        node.bodyGap = node.body.h > 0 ? C.GAP : 6;
        node.l = Math.max(hb.w / 2, node.body.l) + C.LANE;
        node.r = Math.max(hb.w / 2, node.body.r) + C.LANE;
        node.h = C.WH_TOP + hb.h + node.bodyGap + node.body.h + C.BACK + C.EXIT;
      }
      return node;
    }

    // --- 位置と辺の経路 ---
    // pend は「まだ行き先に届いていない辺」の並び。{from, pts, label, lx, ly, la}
    // pts の点 [x, y, true] は if の合流点（3 番目が印）
    const edges = [];
    const last = p => p.pts[p.pts.length - 1];
    function finish(p, to, x, y, back) {
      p.pts.push([x, y]);
      edges.push({ from: p.from, to: to, pts: dedupe(p.pts).map(q => [q[0], q[1]]), label: p.label || '', lx: p.lx, ly: p.ly, la: p.la || 'start', back: !!back });
    }
    // if の合流点を経由せず、分岐先の下から次のブロックへ直接矢印を引く（図 7.3 の描き方）
    function dropJunction(p) {
      while (p.pts.length > 1 && last(p)[2]) p.pts.pop();
    }

    function place(node, cx, y, pend) {
      if (node.type === 'seq') {
        let yy = y;
        node.items.forEach(function (it) {
          pend = place(it, cx, yy, pend);
          yy += it.h + C.GAP;
        });
        return pend;
      }
      if (node.type === 'block') {
        const b = B[node.block];
        b.x = cx - b.w / 2;
        b.y = y;
        pend.forEach(function (p) { dropJunction(p); finish(p, b.id, cx, y); });
        return [{ from: b.id, pts: [[cx, y + b.h]], label: '' }];
      }
      if (node.type === 'if') {
        const top = y + C.IF_TOP;
        const bot = top + Math.max(node.then.h, node.else.h);
        const end = y + node.h;
        const branch = function (seq, ax, label, side) {
          const inc = pend.map(function (p) {
            const q = { from: p.from, pts: p.pts.slice() };
            const s = last(q);
            q.pts.push([ax, top]);
            q.label = label;
            q.lx = (s[0] + ax) / 2 + side * 7;
            q.ly = (s[1] + top) / 2 - 3;
            q.la = side < 0 ? 'end' : 'start';
            return q;
          });
          const out = place(seq, ax, top, inc);
          out.forEach(function (p) {
            p.pts.push([ax, bot]);
            p.pts.push([cx, end, true]);
            p.pts = dedupe(p.pts);
          });
          return out;
        };
        return branch(node.then, cx + node.tx, '真', -1).concat(branch(node.else, cx + node.ex, '偽', 1));
      }
      // while
      const hb = B[node.header];
      hb.x = cx - hb.w / 2;
      hb.y = y + C.WH_TOP;
      const hTop = hb.y, hBot = hb.y + hb.h, hMid = hb.y + hb.h / 2;
      const bodyTop = hBot + node.bodyGap;
      const yBack = bodyTop + node.body.h + C.BACK;
      const yExit = yBack + C.EXIT;
      const xl = cx - node.l + 8, xr = cx + node.r - 8;
      const yJoin = y + 2;
      pend.forEach(p => finish(p, hb.id, cx, hTop));
      const out = place(node.body, cx, bodyTop, [{ from: hb.id, pts: [[cx, hBot]], label: '真', lx: cx + 6, ly: hBot + 13, la: 'start' }]);
      out.forEach(function (p) {
        p.pts.push([cx, yBack], [xl, yBack], [xl, yJoin], [cx, yJoin]);
        finish(p, hb.id, cx, hTop, true);
      });
      return [{
        from: hb.id, pts: [[cx + hb.w / 2, hMid], [xr, hMid], [xr, yExit], [cx, yExit]],
        label: '偽', lx: cx + hb.w / 2 + 5, ly: hMid - 5, la: 'start'
      }];
    }

    const root = size(model.region);
    const cx = C.MARGIN + root.l;
    const y0 = C.MARGIN + C.ENTRY;
    const yEnd = y0 + root.h + C.ENTRY;
    place(root, cx, y0, [{ from: -1, pts: [[cx, C.MARGIN]], label: '' }])
      .forEach(p => finish(p, -2, cx, yEnd));

    return { blocks: B, edges: edges, rows: rowsOf(model, B), cx: cx, width: C.MARGIN * 2 + root.l + root.r, height: yEnd + C.MARGIN };
  }

  // 折れ線を、角を丸めたパスにする
  function pathD(pts, r) {
    const f = v => Math.round(v * 10) / 10;
    let d = 'M' + f(pts[0][0]) + ',' + f(pts[0][1]);
    for (let i = 1; i < pts.length - 1; i++) {
      const a = pts[i - 1], b = pts[i], c = pts[i + 1];
      const d1 = Math.hypot(b[0] - a[0], b[1] - a[1]), d2 = Math.hypot(c[0] - b[0], c[1] - b[1]);
      const rr = Math.min(r, d1 / 2, d2 / 2);
      d += ' L' + f(b[0] - (b[0] - a[0]) / d1 * rr) + ',' + f(b[1] - (b[1] - a[1]) / d1 * rr) +
           ' Q' + f(b[0]) + ',' + f(b[1]) + ' ' + f(b[0] + (c[0] - b[0]) / d2 * rr) + ',' + f(b[1] + (c[1] - b[1]) / d2 * rr);
    }
    const e = pts[pts.length - 1];
    return d + ' L' + f(e[0]) + ',' + f(e[1]);
  }

  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  // 使用定義連鎖の矢印の色（変数ごと）
  const PALETTE = ['#1565c0', '#d4202a', '#1b7f4b', '#8e24aa', '#b26a00', '#00838f', '#6d4c41', '#c2185b'];

  // 定義点 d から使用点 u への曲線
  function chainCurve(lay, c) {
    const a = lay.rows[c.d], z = lay.rows[c.u];
    const side = c.side < 0 ? -1 : 1;
    if (c.local) {                                       // 同じブロックの中：右側に小さな弧
      const k = 16 + 6 * Math.abs(z.i - a.i);
      return { d: 'M' + a.xr + ',' + a.y + ' C' + (a.xr + k) + ',' + a.y + ' ' + (z.xr + k) + ',' + z.y + ' ' + (z.xr + 1) + ',' + z.y, x: a.xr + k };
    }
    const xa = side < 0 ? a.xl : a.xr, xz = side < 0 ? z.xl : z.xr;
    if (c.d === c.u) {                                   // 自分自身（ループを回って戻ってくる定義）
      const k = side * 44;
      return { d: 'M' + xa + ',' + (a.y - 5) + ' C' + (xa + k) + ',' + (a.y - 28) + ' ' + (xa + k) + ',' + (a.y + 28) + ' ' + xa + ',' + (a.y + 5), x: xa + k };
    }
    const k = side * (Math.min(120, 30 + 0.22 * Math.abs(z.y - a.y)) + (c.lane || 0) * 9);
    return { d: 'M' + xa + ',' + a.y + ' C' + (xa + k) + ',' + a.y + ' ' + (xz + k) + ',' + z.y + ' ' + xz + ',' + z.y, x: side < 0 ? Math.min(xa, xz) + k : Math.max(xa, xz) + k };
  }

  // o.cur      : 強調する基本ブロック（計算中）
  // o.preds    : その先行ブロックの集合（Set）
  // o.rowMark  : 文番号 → 'def' | 'use' | 'cur'（行の背景色）
  // o.chains   : [{d, u, color, side, lane, local, hi, dim}]  使用定義連鎖の矢印
  function render(svg, lay, model, o) {
    o = o || {};
    const id = svg.id;
    const cur = o.cur === undefined ? -9 : o.cur;
    const preds = o.preds || new Set();
    const rowMark = o.rowMark || {};
    const marker = (name, color, size) =>
      '<marker id="' + id + '-' + name + '" viewBox="0 0 10 10" refX="9" refY="5" markerUnits="userSpaceOnUse" markerWidth="' + size +
      '" markerHeight="' + size + '" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="' + color + '"/></marker>';
    let defs = marker('ar', '#333', 10) + marker('arh', '#e08e00', 14);
    PALETTE.forEach((col, i) => { defs += marker('c' + i, col, 9); });

    let edges = '', top = '', labels = '';
    lay.edges.forEach(function (e) {
      const hi = e.to === cur && preds.has(e.from);
      const p = '<path d="' + pathD(e.pts, 7) + '" fill="none" stroke="' + (hi ? '#f0a400' : '#333') + '" stroke-width="' + (hi ? 3.6 : 1.5) +
        '" marker-end="url(#' + id + '-' + (hi ? 'arh' : 'ar') + ')"/>';
      if (hi) top += p; else edges += p;
      if (e.label) labels += '<text class="elab" x="' + e.lx + '" y="' + e.ly + '" text-anchor="' + e.la + '">' + e.label + '</text>';
    });
    const first = lay.edges.find(e => e.from === -1), exits = lay.edges.filter(e => e.to === -2);
    if (first) labels += '<text class="elab" x="' + (first.pts[0][0] + 7) + '" y="' + (first.pts[0][1] + 9) + '">入口</text>';
    if (exits.length) {
      const q = exits[0].pts[exits[0].pts.length - 1];
      labels += '<text class="elab" x="' + (q[0] + 7) + '" y="' + (q[1] - 3) + '">出口</text>';
    }

    let nodes = '';
    lay.blocks.forEach(function (b) {
      const mb = model.blocks[b.id];
      const st = b.id === cur ? 'cur' : preds.has(b.id) ? 'pred' : '';
      const stroke = st === 'cur' ? '#c86a00' : st === 'pred' ? '#e08e00' : '#444';
      const tab = st === 'cur' ? '#ff9a1f' : st === 'pred' ? '#ffe2a0' : '#fbd9dc';
      const x = b.x, y = b.y, w = b.w, h = b.h, r = 4;
      nodes += '<g class="blk">';
      nodes += '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + r + '" fill="' + (st === 'cur' ? '#fff6da' : '#fff') + '"/>';
      nodes += '<path d="M' + (x + C.NAMEW) + ',' + y + ' V' + (y + h) + ' H' + (x + r) + ' a' + r + ',' + r + ' 0 0 1 ' + (-r) + ',' + (-r) +
        ' V' + (y + r) + ' a' + r + ',' + r + ' 0 0 1 ' + r + ',' + (-r) + ' z" fill="' + tab + '"/>';
      mb.stmts.forEach(function (no, i) {
        const ry = y + C.PADY + i * C.ROW;
        const m = rowMark[no];
        if (m) nodes += '<rect class="rowmark ' + m + '" x="' + (x + C.NAMEW + 1) + '" y="' + (ry + 1) + '" width="' + (w - C.NAMEW - 2) + '" height="' + (C.ROW - 2) + '" rx="2"/>';
      });
      nodes += '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + r + '" fill="none" stroke="' + stroke + '" stroke-width="' + (st ? 2.6 : 1.3) + '"/>';
      nodes += '<path d="M' + (x + C.NAMEW) + ',' + y + ' V' + (y + h) + '" stroke="' + stroke + '" stroke-width="1"/>';
      nodes += '<text class="bname" x="' + (x + C.NAMEW / 2) + '" y="' + (y + h / 2) + '" dy=".35em" text-anchor="middle">' + esc(mb.name) + '</text>';
      mb.stmts.forEach(function (no, i) {
        const ry = y + C.PADY + i * C.ROW + C.ROW / 2;
        nodes += '<text class="stext" x="' + (x + C.NAMEW + C.PADX) + '" y="' + ry + '" dy=".35em">' + esc(model.stmts[no].label) + '</text>';
        nodes += '<text class="snum" x="' + (x + w - C.PADX + 2) + '" y="' + ry + '" dy=".35em" text-anchor="end">' + esc(global.DF.circled(no)) + '</text>';
      });
      if (b.tag) nodes += '<text class="ltag" x="' + (x + 1) + '" y="' + (y - 6) + '">' + esc(b.tag) + '</text>';
      nodes += '</g>';
    });

    // 使用定義連鎖
    let chains = '', chainsTop = '', minX = 0, maxX = lay.width;
    (o.chains || []).forEach(function (c) {
      const g = chainCurve(lay, c);
      minX = Math.min(minX, g.x - 8);
      maxX = Math.max(maxX, g.x + 8);
      const col = PALETTE[c.color % PALETTE.length];
      const p = '<path d="' + g.d + '" fill="none" stroke="' + col + '" stroke-width="' + (c.hi ? 3.2 : 1.7) + '" stroke-dasharray="' + (c.hi ? '7 3' : '5 3') +
        '" opacity="' + (c.dim ? 0.13 : 1) + '" marker-end="url(#' + id + '-c' + (c.color % PALETTE.length) + ')"/>';
      if (c.hi) chainsTop += p; else chains += p;
    });

    const vb = [Math.floor(minX), 0, Math.ceil(maxX - minX), Math.ceil(lay.height)];
    svg.setAttribute('viewBox', vb.join(' '));
    svg.style.maxWidth = vb[2] + 'px';
    svg.style.fontFamily = FONT;
    svg.innerHTML = '<defs>' + defs + '</defs>' + edges + top + labels + nodes + chains + chainsTop;
  }

  global.FG = { layout: layout, render: render, pathD: pathD, estimate: estimate, FONT: FONT, FONT_SIZE: FONT_SIZE, PALETTE: PALETTE, C: C };
})(typeof window !== 'undefined' ? window : globalThis);
