'use strict';
/* SVG plotting primitives: scales, axes, frames, markers. */

const POINT_LIMIT = 40000;
const Plot = (() => {
  function niceNum(x, round) {
    if (!(x > 0)) return 1;
    const e = Math.floor(Math.log10(x)); const f = x / 10 ** e; let nf;
    if (round) nf = f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10;
    else nf = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
    return nf * 10 ** e;
  }
  function ticks(lo, hi, n = 6, pad = true) {
    if (!(isFinite(lo) && isFinite(hi))) { lo = 0; hi = 1; }
    if (lo === hi) { const d = Math.abs(lo) * 0.1 || 1; lo -= d; hi += d; }
    if (pad) { const p = (hi - lo) * 0.02; lo -= p; hi += p; }
    const step = niceNum(niceNum(hi - lo, false) / (n - 1), true);
    const a = Math.floor(lo / step) * step, b = Math.ceil(hi / step) * step;
    const t = []; for (let v = a; v <= b + step * 0.5; v += step) t.push(+v.toPrecision(12));
    return { lo: a, hi: b, step, ticks: t };
  }
  const tickLabel = v => { const s = fmt(v, 6); return s.length > 9 ? Number(v).toPrecision(3) : s; };

  let clipN = 0;
  /** axis settings for the report being rendered (keyed by axis title / column name) */
  const axisCfg = key => { const r = Plot.cur; return (r && r.axes && key !== undefined && r.axes[key]) || {}; };
  const hasCfg = c => isNum(c.min) || isNum(c.max) || c.inc > 0 || c.log;
  /** ticks honouring axis settings: min/max, increment, log scale */
  function cfgTicks(lo, hi, n, pad, c) {
    if (isNum(c.min)) lo = c.min; if (isNum(c.max)) hi = c.max;
    const fixed = isNum(c.min) || isNum(c.max);
    if (c.log) {
      if (!(lo > 0)) lo = hi > 0 ? hi / 1000 : 1; if (!(hi > lo)) hi = lo * 10;
      const a = Math.floor(Math.log10(lo)), b = Math.ceil(Math.log10(hi));
      const L0 = isNum(c.min) && c.min > 0 ? c.min : 10 ** a, H0 = isNum(c.max) && c.max > lo ? c.max : 10 ** b;
      const t = []; const dec = b - a;
      for (let e = a; e <= b; e++) for (const m of dec <= 2 ? [1, 2, 5] : [1]) { const v = +(m * 10 ** e).toPrecision(12); if (v >= L0 * (1 - 1e-9) && v <= H0 * (1 + 1e-9)) t.push(v); }
      return { lo: L0, hi: H0, ticks: t, log: true, step: 0 };
    }
    if (c.inc > 0) {
      const inc = c.inc;
      if (!fixed && pad) { const p = (hi - lo) * 0.02; lo -= p; hi += p; }
      const a = isNum(c.min) ? c.min : Math.floor(lo / inc) * inc, b = isNum(c.max) ? c.max : Math.ceil(hi / inc) * inc;
      const t = []; const first = Math.ceil(a / inc - 1e-9) * inc;
      for (let v = first, k = 0; v <= b + inc * 1e-9 && k < 400; v += inc, k++) t.push(+v.toPrecision(12));
      return { lo: a, hi: b, step: inc, ticks: t };
    }
    const tk = ticks(lo, hi, n, pad && !fixed);
    if (!fixed) return tk;
    const L0 = isNum(c.min) ? c.min : tk.lo, H0 = isNum(c.max) ? c.max : tk.hi;
    return { lo: L0, hi: H0, step: tk.step, ticks: tk.ticks.filter(v => v >= L0 - 1e-12 && v <= H0 + 1e-12) };
  }
  const labelWith = c => (c && isNum(c.dec) && c.dec >= 0 ? v => Number(v).toFixed(Math.min(10, c.dec)) : tickLabel);
  const DASH = { solid: '', dashed: '6 4', dotted: '2 3', 'dash-dot': '6 3 2 3' };

  /**
   * Create a plot frame.
   * o.x / o.y: {min,max} for continuous or {levels:[...]} for categorical; optional ticks.
   * o.xKey / o.yKey name the axes for Axis Settings (default: the axis titles).
   */
  function frame(o) {
    const sc = o.noScale ? 1 : Plot.scale();
    const W = Math.round((o.w ?? 400) * sc), H = Math.round((o.h ?? 280) * sc);
    const xcat = !!o.x.levels, ycat = !!o.y.levels;
    const rot = xcat && o.x.levels.length > 6;
    const xk = o.xKey ?? o.xLabel ?? '', yk = o.yKey ?? o.yLabel ?? '';
    const cx = axisCfg(xk), cy = axisCfg(yk);
    const scopes = (o.scopes || []).filter(Boolean);
    const scopedRefs = key => scopes.flatMap(s => ((Plot.cur && Plot.cur.axes && Plot.cur.axes[`${key}@${s}`]) || {}).refs || []);
    const ml = o.ml ?? (o.noYAxis ? 10 : 58), mr = o.mr ?? 14, mt = o.mt ?? 10, mb = o.mb ?? (o.noXAxis ? 8 : rot ? 64 : 42);
    const L = ml, R = W - mr, T = mt, B = H - mb;
    const p = { W, H, L, R, T, B, parts: [], under: [], over: [], o, xk, yk };
    const lin = (tk, a, b, flip) => {
      if (tk.log) { const l0 = Math.log10(tk.lo), l1 = Math.log10(tk.hi); return [v => (v > 0 ? (flip ? b - (Math.log10(v) - l0) / (l1 - l0) * (b - a) : a + (Math.log10(v) - l0) / (l1 - l0) * (b - a)) : NaN), px => 10 ** (l0 + (flip ? b - px : px - a) / (b - a) * (l1 - l0))]; }
      return [v => (flip ? b - (v - tk.lo) / (tk.hi - tk.lo) * (b - a) : a + (v - tk.lo) / (tk.hi - tk.lo) * (b - a)), px => tk.lo + (flip ? b - px : px - a) / (b - a) * (tk.hi - tk.lo)];
    };
    if (xcat) { p.xlev = o.x.levels.map(String); p.xb = (R - L) / Math.max(1, p.xlev.length); p.X = v => L + p.xb * (levelIndex(p.xlev, v) + 0.5); }
    else {
      const n = o.x.n || Math.max(3, Math.round((R - L) / 70));
      let tk = o.x.ticks || ticks(o.x.min, o.x.max, n, o.x.pad !== false);
      if (hasCfg(cx)) tk = cfgTicks(o.x.ticks ? tk.lo : o.x.min, o.x.ticks ? tk.hi : o.x.max, n, !o.x.ticks && o.x.pad !== false, cx);
      p.xt = tk; [p.X, p.Xinv] = lin(tk, L, R, false);
    }
    if (ycat) { p.ylev = o.y.levels.map(String); p.yb = (B - T) / Math.max(1, p.ylev.length); p.Y = v => B - p.yb * (levelIndex(p.ylev, v) + 0.5); }
    else {
      const n = o.y.n || Math.max(3, Math.round((B - T) / 45));
      let tk = o.y.ticks || ticks(o.y.min, o.y.max, n, o.y.pad !== false);
      if (hasCfg(cy)) tk = cfgTicks(o.y.ticks ? tk.lo : o.y.min, o.y.ticks ? tk.hi : o.y.max, n, !o.y.ticks && o.y.pad !== false, cy);
      p.yt = tk; [p.Y, p.Yinv] = lin(tk, T, B, !o.y.reversed);
    }
    if (Plot.cur && Plot.cur._axKeys) { if (!xcat) Plot.cur._axKeys.add(xk); if (!ycat) Plot.cur._axKeys.add(yk); }
    p.add = s => { p.parts.push(s); return p; };
    p.clip = 'clp' + (++clipN);
    const minorOf = (tk, c) => {
      const m = Math.max(0, Math.min(9, Math.round(c.minor || 0))); if (!m || tk.ticks.length < 2) return [];
      const out = [];
      if (tk.log) { for (const t of tk.ticks) for (let k = 2; k <= 9; k++) { const v = t * k; if (v < tk.hi && !tk.ticks.includes(v)) out.push(v); } return out; }
      const st = tk.ticks[1] - tk.ticks[0];
      for (let v = tk.ticks[0] - st; v <= tk.hi; v += st) for (let k = 1; k <= m; k++) { const u = v + st * k / (m + 1); if (u > tk.lo && u < tk.hi) out.push(u); }
      return out;
    };
    p.svg = (attrs = '') => {
      let g = '';
      const xl = labelWith(cx), yl = labelWith(cy);
      if (o.grid !== false) {
        if (p.xt) {
          if (cx.minorGrid) for (const t of minorOf(p.xt, { minor: cx.minor || 1 })) { const x = p.X(t); g += `<line class="gline minor" x1="${x}" x2="${x}" y1="${T}" y2="${B}"/>`; }
          if (o.xgrid !== false && cx.grid !== false) for (const t of p.xt.ticks) { const x = p.X(t); if (x > L + 0.5 && x < R - 0.5) g += `<line class="gline" x1="${x}" x2="${x}" y1="${T}" y2="${B}"/>`; }
        }
        if (p.yt) {
          if (cy.minorGrid) for (const t of minorOf(p.yt, { minor: cy.minor || 1 })) { const y = p.Y(t); g += `<line class="gline minor" x1="${L}" x2="${R}" y1="${y}" y2="${y}"/>`; }
          if (cy.grid !== false) for (const t of p.yt.ticks) { const y = p.Y(t); if (y > T + 0.5 && y < B - 0.5) g += `<line class="gline" x1="${L}" x2="${R}" y1="${y}" y2="${y}"/>`; }
        }
      }
      // reference lines and reference points
      let refs = '';
      const refLine = (r, isX) => {
        const v = +r.v; if (!isNum(v)) return;
        const pos = isX ? p.X(v) : p.Y(v); if (!isFinite(pos) || (isX ? pos < L - 0.5 || pos > R + 0.5 : pos < T - 0.5 || pos > B + 0.5)) return;
        const col = r.color || '#d9412b', dash = DASH[r.style || 'solid'] || '', w = +r.width || 1.5;
        refs += isX ? `<line x1="${pos}" x2="${pos}" y1="${T}" y2="${B}" stroke="${esc(col)}" stroke-width="${w}" ${dash ? `stroke-dasharray="${dash}"` : ''}/>` : `<line x1="${L}" x2="${R}" y1="${pos}" y2="${pos}" stroke="${esc(col)}" stroke-width="${w}" ${dash ? `stroke-dasharray="${dash}"` : ''}/>`;
        if (r.label) refs += isX ? `<text class="reflab" x="${pos + 3}" y="${T + 11}" fill="${esc(col)}">${esc(r.label)}</text>` : `<text class="reflab" x="${R - 3}" y="${pos - 3}" text-anchor="end" fill="${esc(col)}">${esc(r.label)}</text>`;
      };
      if (p.xt) [...(cx.refs || []), ...scopedRefs(xk)].forEach(r => refLine(r, true));
      if (p.yt) [...(cy.refs || []), ...scopedRefs(yk)].forEach(r => refLine(r, false));
      const markLists = ['', ...scopes].map(s => { const k = `${xk}|${yk}` + (s ? '@' + s : ''); return { k, list: (Plot.cur && Plot.cur.marks && Plot.cur.marks[k]) || [] }; });
      if (p.xt && p.yt) for (const { k: mkey, list: marks } of markLists) for (const m of marks) {
        const x = p.X(+m.x), y = p.Y(+m.y); if (!isFinite(x) || !isFinite(y) || x < L || x > R || y < T || y > B) continue;
        const col = m.color || '#8e44ad', s = 6;
        const shape = m.shape === 'square' ? `<rect x="${x - s}" y="${y - s}" width="${2 * s}" height="${2 * s}"/>` : m.shape === 'triangle' ? `<path d="M${x},${y - s - 1}L${x + s},${y + s - 1}L${x - s},${y + s - 1}Z"/>` : m.shape === 'cross' ? `<path d="M${x - s},${y - s}L${x + s},${y + s}M${x + s},${y - s}L${x - s},${y + s}" stroke-width="2.4"/>` : m.shape === 'circle' ? `<circle cx="${x}" cy="${y}" r="${s}"/>` : `<path d="M${x},${y - s - 1}L${x + s + 1},${y}L${x},${y + s + 1}L${x - s - 1},${y}Z"/>`;
        refs += `<g class="refpt" fill="${esc(col)}" stroke="${esc(col)}" data-action="refpt" data-key="${esc(mkey)}" data-i="${marks.indexOf(m)}"><title>${esc(m.label || '')} (${fmt(+m.x, 6)}, ${fmt(+m.y, 6)})</title>${shape}</g>`;
        if (m.label) refs += `<text class="reflab" x="${x + 9}" y="${y - 7}" fill="${esc(col)}">${esc(m.label)}</text>`;
        if (m.guides) refs += `<line x1="${L}" x2="${x}" y1="${y}" y2="${y}" stroke="${esc(col)}" stroke-dasharray="3 3"/><line x1="${x}" x2="${x}" y1="${y}" y2="${B}" stroke="${esc(col)}" stroke-dasharray="3 3"/>`;
      }
      let ax = '';
      if (!o.noXAxis) {
        if (p.xt) {
          // thin out labels that would overlap (every tick mark is still drawn)
          const tk = p.xt.ticks, labs = tk.map(xl), gap = tk.length > 1 ? Math.abs(p.X(tk[1]) - p.X(tk[0])) : 999;
          const every = Math.max(1, Math.ceil((Math.max(...labs.map(l => String(l).length)) * 6.3 + 8) / Math.max(1, gap)));
          tk.forEach((t, i) => { const x = p.X(t); ax += `<line class="tick" x1="${x}" x2="${x}" y1="${B}" y2="${B + 4}"/>${i % every === 0 ? `<text class="tl" x="${x}" y="${B + 15}" text-anchor="middle">${labs[i]}</text>` : ''}`; });
        }
        else p.xlev.forEach((lv, i) => {
          // thousands of categories: label (and tick) only every k-th one so the axis stays readable and light
          const every = Math.max(1, Math.ceil(p.xlev.length / Math.max(1, (R - L) / (rot ? 24 : 40))));
          if (i % every) return;
          const x = L + p.xb * (i + 0.5);
          const lab = esc(lv.length > 14 ? lv.slice(0, 13) + '…' : lv);
          ax += rot ? `<text class="tl" transform="translate(${x + 3},${B + 10}) rotate(-40)" text-anchor="end">${lab}</text>` : `<text class="tl" x="${x}" y="${B + 15}" text-anchor="middle">${lab}</text>`;
          if (i && every === 1) ax += `<line class="tick" x1="${L + p.xb * i}" x2="${L + p.xb * i}" y1="${B}" y2="${B + 4}"/>`;
        });
        if (p.xt && cx.minor && !cx.minorGrid) for (const t of minorOf(p.xt, cx)) { const x = p.X(t); ax += `<line class="tick" x1="${x}" x2="${x}" y1="${B}" y2="${B + 2.5}"/>`; }
        if (o.xLabel) ax += `<text class="axl" x="${(L + R) / 2}" y="${H - 6}" text-anchor="middle">${esc(o.xLabel)}</text>`;
        if (p.xt) ax += `<rect class="axhit" data-axis="x" x="${L}" y="${B}" width="${R - L}" height="${H - B}"><title>Double-click for Axis Settings</title></rect>`;
      }
      if (!o.noYAxis) {
        if (p.yt) for (const t of p.yt.ticks) { const y = p.Y(t); ax += `<line class="tick" x1="${L - 4}" x2="${L}" y1="${y}" y2="${y}"/><text class="tl" x="${L - 6}" y="${y + 3.5}" text-anchor="end">${yl(t)}</text>`; }
        else p.ylev.forEach((lv, i) => { if (i % Math.max(1, Math.ceil(p.ylev.length / Math.max(1, (B - T) / 13)))) return; const y = B - p.yb * (i + 0.5); ax += `<text class="tl" x="${L - 6}" y="${y + 3.5}" text-anchor="end">${esc(lv.length > 10 ? lv.slice(0, 9) + '…' : lv)}</text>`; });
        if (p.yt && cy.minor && !cy.minorGrid) for (const t of minorOf(p.yt, cy)) { const y = p.Y(t); ax += `<line class="tick" x1="${L - 2.5}" x2="${L}" y1="${y}" y2="${y}"/>`; }
        if (o.yLabel) ax += `<text class="axl" transform="translate(13,${(T + B) / 2}) rotate(-90)" text-anchor="middle">${esc(o.yLabel)}</text>`;
        if (p.yt) ax += `<rect class="axhit" data-axis="y" x="0" y="${T}" width="${L}" height="${B - T}"><title>Double-click for Axis Settings</title></rect>`;
      }
      const geo = { L, R, T, B, xk, yk, scopes, x: p.xt ? { lo: p.xt.lo, hi: p.xt.hi, log: !!p.xt.log } : null, y: p.yt ? { lo: p.yt.lo, hi: p.yt.hi, log: !!p.yt.log } : null };
      return `<svg class="plot" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" data-geo="${esc(JSON.stringify(geo))}" ${attrs}>
        <defs><clipPath id="${p.clip}"><rect x="${L}" y="${T}" width="${R - L}" height="${B - T}"/></clipPath></defs>
        <rect class="plotbg" x="${L}" y="${T}" width="${R - L}" height="${B - T}"/>${g}${p.under.join('')}
        <g clip-path="url(#${p.clip})">${p.parts.join('')}</g>${p.over.join('')}${refs}
        <rect class="frame" x="${L}" y="${T}" width="${R - L}" height="${B - T}"/>${ax}</svg>`;
    };
    return p;
  }

  /** Marker for a data row; honours row states (hidden, selected, color, label) */
  function pt(t, r, x, y, opt = {}) {
    const st = t.rows[r];
    if (st.hid || !isFinite(x) || !isFinite(y)) return '';
    // very large tables: draw a fixed pseudo-random sample of points (statistics still use all rows); selected rows always show
    if (t.nrows > POINT_LIMIT && !st.sel && hash01(r) * t.nrows > POINT_LIMIT) return '';
    const color = opt.color || st.color || '#2b2b2b';
    const rad = (opt.r || 2.7) + (st.sel ? 1.1 : 0);
    const dim = t.selCount && !st.sel ? ' dim' : '';
    let s = `<circle class="pt${st.sel ? ' sel' : ''}${dim}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${rad}" fill="${color}" data-rows="${r}"/>`;
    if (st.lab) s += `<text class="ptlab" x="${(x + 5).toFixed(1)}" y="${(y - 4).toFixed(1)}">${esc(t.labelValue(r))}</text>`;
    return s;
  }
  /** very long lines (e.g. 1M categories): keep first/min/max/last per half-pixel column, which looks identical */
  function decimate(pts) {
    if (pts.length < 6000) return pts;
    const out = []; let col = null, first, lo, hi, last;
    const flush = () => { if (col === null) return; const seg = [first, lo, hi, last].filter((q, i, a) => a.indexOf(q) === i); seg.sort((a, b) => a[2] - b[2]); for (const q of seg) out.push([q[0], q[1]]); };
    pts.forEach((p, i) => { const c = Math.round(p[0] * 2); const q = [p[0], p[1], i]; if (c !== col) { flush(); col = c; first = lo = hi = last = q; } else { if (p[1] < lo[1]) lo = q; if (p[1] > hi[1]) hi = q; last = q; } });
    flush(); return out;
  }
  const line = (pts, cls = 'fit', style = '') => { if (pts.length < 2) return ''; pts = decimate(pts.filter(p => isFinite(p[0]) && isFinite(p[1]))); return `<polyline class="${cls}" style="${style}" points="${pts.map(p => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ')}"/>`; };
  const hline = (p, y, cls = 'ref', style = '') => `<line class="${cls}" style="${style}" x1="${p.L}" x2="${p.R}" y1="${p.Y(y)}" y2="${p.Y(y)}"/>`;
  const vline = (p, x, cls = 'ref', style = '') => `<line class="${cls}" style="${style}" x1="${p.X(x)}" x2="${p.X(x)}" y1="${p.T}" y2="${p.B}"/>`;

  /** Bar with selected-portion shading. rows: rows in this bar. */
  function bar(t, x0, y0, x1, y1, rows, opt = {}) {
    const x = Math.min(x0, x1), y = Math.min(y0, y1), w = Math.abs(x1 - x0), h = Math.abs(y1 - y0);
    let s = `<rect class="bar" x="${x}" y="${y}" width="${w}" height="${h}" fill="${opt.fill || '#7ea3d4'}" data-rows="${rows.join(',')}"/>`;
    const nsel = rows.filter(r => t.rows[r].sel).length;
    if (nsel && rows.length) {
      const f = nsel / rows.length;
      if (opt.horizontal) s += `<rect class="barsel" x="${x}" y="${y}" width="${w * f}" height="${h}" data-rows="${rows.join(',')}"/>`;
      else s += `<rect class="barsel" x="${x}" y="${y + h * (1 - f)}" width="${w}" height="${h * f}" data-rows="${rows.join(',')}"/>`;
    }
    return s;
  }

  /** Outlier box plot along x axis (horizontal) or y axis (vertical) */
  function boxStats(vals) {
    const s = S.sorted(vals); const q1 = S.quantile(s, 0.25), q3 = S.quantile(s, 0.75), med = S.quantile(s, 0.5);
    const iqr = q3 - q1; const lo = s.find(v => v >= q1 - 1.5 * iqr), hi = [...s].reverse().find(v => v <= q3 + 1.5 * iqr);
    return { q1, q3, med, lo, hi, iqr, mean: S.mean(s), min: s[0], max: s[s.length - 1], n: s.length, sd: S.sd(s) };
  }
  function boxPlot(p, t, rows, vals, { vertical = false, center, width = 18, color = '#333', outliers = true, meanDiamond = true } = {}) {
    if (!vals.length) return '';
    const b = boxStats(vals); let s = '';
    const hw = width / 2;
    if (!vertical) {
      const X = p.X, c = center;
      s += `<line class="whisk" x1="${X(b.lo)}" x2="${X(b.q1)}" y1="${c}" y2="${c}" stroke="${color}"/><line class="whisk" x1="${X(b.q3)}" x2="${X(b.hi)}" y1="${c}" y2="${c}" stroke="${color}"/>`;
      s += `<rect class="box" x="${X(b.q1)}" y="${c - hw}" width="${Math.max(0.5, X(b.q3) - X(b.q1))}" height="${width}" stroke="${color}" data-rows="${rows.filter((r, i) => vals[i] >= b.q1 && vals[i] <= b.q3).join(',')}"/>`;
      s += `<line x1="${X(b.med)}" x2="${X(b.med)}" y1="${c - hw}" y2="${c + hw}" stroke="${color}" stroke-width="1.6"/>`;
      if (meanDiamond && b.n > 1) {
        const ci = S.tInv(0.975, b.n - 1) * b.sd / Math.sqrt(b.n);
        s += `<polygon class="diamond" points="${X(b.mean - ci)},${c} ${X(b.mean)},${c - hw * 0.7} ${X(b.mean + ci)},${c} ${X(b.mean)},${c + hw * 0.7}"/>`;
      }
      if (outliers) rows.forEach((r, i) => { if (vals[i] < b.lo || vals[i] > b.hi) s += pt(t, r, X(vals[i]), c); });
    } else {
      const Y = p.Y, c = center;
      s += `<line class="whisk" y1="${Y(b.lo)}" y2="${Y(b.q1)}" x1="${c}" x2="${c}" stroke="${color}"/><line class="whisk" y1="${Y(b.q3)}" y2="${Y(b.hi)}" x1="${c}" x2="${c}" stroke="${color}"/>`;
      s += `<line class="whisk" x1="${c - hw * 0.4}" x2="${c + hw * 0.4}" y1="${Y(b.lo)}" y2="${Y(b.lo)}" stroke="${color}"/><line class="whisk" x1="${c - hw * 0.4}" x2="${c + hw * 0.4}" y1="${Y(b.hi)}" y2="${Y(b.hi)}" stroke="${color}"/>`;
      s += `<rect class="box" y="${Y(b.q3)}" x="${c - hw}" height="${Math.max(0.5, Y(b.q1) - Y(b.q3))}" width="${width}" stroke="${color}" data-rows="${rows.filter((r, i) => vals[i] >= b.q1 && vals[i] <= b.q3).join(',')}"/>`;
      s += `<line y1="${Y(b.med)}" y2="${Y(b.med)}" x1="${c - hw}" x2="${c + hw}" stroke="${color}" stroke-width="1.6"/>`;
      if (outliers) rows.forEach((r, i) => { if (vals[i] < b.lo || vals[i] > b.hi) s += pt(t, r, c, Y(vals[i])); });
    }
    return s;
  }

  function legend(items, x = 0, y = 0) {
    return `<div class="legend">${items.map(([lab, col]) => `<span class="lgi"><i style="background:${col}"></i>${esc(lab)}</span>`).join('')}</div>`;
  }

  /** Histogram bin edges */
  function bins(vals, bw) {
    const mn = S.min(vals), mx = S.max(vals);
    if (!bw || !(bw > 0)) bw = niceNum((mx - mn || 1) / Math.max(5, Math.min(30, Math.ceil(Math.log2(vals.length) + 1))), true);
    let start = Math.floor(mn / bw) * bw;
    const edges = []; for (let v = start; v <= mx + bw * 1e-9; v += bw) edges.push(+v.toPrecision(12));
    edges.push(+(edges[edges.length - 1] + bw).toPrecision(12));
    return { edges, bw };
  }

  const scale = () => { const v = +Prefs.get('plotScale'); return v > 0 ? v : 1.3; };
  return { scale, cur: null, niceNum, ticks, frame, pt, line, hline, vline, bar, boxStats, boxPlot, legend, bins };
})();
