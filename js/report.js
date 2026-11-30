'use strict';
/* Report windows: outline nodes with disclosure triangles, hotspot (red triangle) menus,
   report tables, linked row selection and brushing. */

const Platforms = {};

class Ctx {
  constructor(report) {
    this.rep = report; this.t = report.t; this.spec = report.spec; this.opts = report.opts;
    this.menus = {}; this.rows = report.t.analysisRows(); this._n = 0;
    const by = report.spec.by;
    if (by) { const v = report.t.columns[by.ci].values; this.rows = this.rows.filter(r => String(v[r]) === by.level); }
    this.baseRows = this.rows;
    if (report.ldf && report.ldf.conds.length) this.rows = LDF.apply(report.t, report.ldf, this.rows);
  }
  opt(k, d) { return k in this.opts ? this.opts[k] : d; }
  set(k, v) { this.opts[k] = v; }
  /** Menu item that toggles a boolean option */
  check(label, k, d = false, extra = {}) {
    return { label, checked: this.opt(k, d), action: () => { this.rep.opts[k] = !this.opt(k, d); this.rep.render(); }, ...extra };
  }
  act(label, fn, extra = {}) { return { label, action: () => { const r = fn(); if (r !== false) this.rep.render(); }, ...extra }; }
  hot(items) { const id = 'm' + (++this._n); this.menus[id] = items; return `<span class="hot" data-menu="${id}" title="Options"></span>`; }
  outline(title, content, { menu, key, closed = false, cls = '' } = {}) {
    key = key || title;
    const isClosed = this.rep.closed.has(key) ? true : this.rep.open.has(key) ? false : closed;
    return `<div class="ol ${isClosed ? 'closed' : ''} ${cls}" data-key="${esc(key)}"><div class="ol-h"><span class="tri"></span>${menu ? this.hot(menu) : ''}<span class="ol-t">${title}</span></div><div class="ol-b">${content}</div></div>`;
  }
  /** Report table. cols: [{h, a}] or strings; rows: arrays of cells */
  table(cols, rows, { cls = '', title } = {}) {
    cols = cols.map(c => typeof c === 'string' ? { h: c } : c);
    const cell = (v, i) => {
      const c = cols[i] || {};
      if (v && typeof v === 'object') {
        if ('p' in v) return `<td class="n">${fmtP(v.p)}</td>`;
        if ('h' in v) return `<td class="${v.c || ''}">${v.h}</td>`;
      }
      if (typeof v === 'number') return `<td class="n">${c.d !== undefined && isNum(v) ? v.toFixed(c.d) : fmt(v)}</td>`;
      return `<td class="${c.a === 'r' ? 'n' : ''}">${esc(v ?? '')}</td>`;
    };
    return `<table class="rt ${cls}">${title ? `<caption>${title}</caption>` : ''}<thead><tr>${cols.map(c => `<th class="${c.a === 'l' ? 'l' : ''}">${c.h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr class="${r.cls || ''}">${r.map(cell).join('')}</tr>`).join('')}</tbody></table>`;
  }
  /** 2-column key/value table */
  kv(pairs, cls = '') { return `<table class="rt kv ${cls}"><tbody>${pairs.map(([k, v]) => `<tr><td>${esc(k)}</td><td class="n">${typeof v === 'number' ? fmt(v) : v}</td></tr>`).join('')}</tbody></table>`; }
  cn(i) { return this.t.columns[i].name; }
  note(s) { return `<div class="note">${s}</div>`; }
}

class Report {
  constructor(table, platform, spec, opts = {}) {
    this.t = table; this.pname = platform; this.platform = Platforms[platform]; this.spec = spec;
    this.opts = { ...(this.platform.defaults || {}), ...opts }; this.axes = {}; this.marks = {}; this.closed = new Set(); this.open = new Set(); this.menus = {};
    const title = `${table.name} - ${this.platform.title(spec, table)}${spec.by ? ` (${spec.by.label})` : ''}`;
    const sc = Math.max(1, Math.min(1.6, Plot.scale()));
    this.win = WM.create({ title, kind: 'report', table, w: Math.round((this.platform.w || 720) * sc), h: Math.round((this.platform.h || 560) * sc), icon: ICONS.report, onFocus: () => App.setActive(table), onClose: () => this.dispose() });
    this.win.report = this;
    if (platform === 'graphbuilder' && Prefs.get('gbMax') !== false) this.win.el.classList.add('maximized');
    this.body = this.win.body; this.body.classList.add('report');
    this.unsub = table.on(kind => {
      // big tables: a selection change updates the markers in place at once; the full redraw follows when the user pauses
      if (kind === 'select' && table.nrows > 50000) { this.quickSelect(); clearTimeout(this._st); this._st = setTimeout(() => { this._st = null; this.schedule(); }, 400); return; }
      clearTimeout(this._st); this._st = null; this.schedule();
    });
    this.bind();
    this.render();
    App.reports.push(this);
  }
  /** Column order changed: translate every stored column index (spec, options, profiler settings) */
  remapColumns(perm) {
    const m = i => (typeof i === 'number' && perm[i] !== undefined ? perm[i] : i);
    const deep = v => Array.isArray(v) ? v.map(deep) : m(v);
    const sp = this.spec;
    for (const k of ['y', 'x', 'rows', 'cols', 'effects']) if (k in sp) sp[k] = Array.isArray(sp[k]) ? deep(sp[k]) : m(sp[k]);
    for (const k of ['sub', 'phase', 'freq', 'lab']) if (typeof sp[k] === 'number') sp[k] = m(sp[k]);
    if (sp.by) sp.by.ci = m(sp.by.ci);
    const o = {};
    for (const [k, v] of Object.entries(this.opts)) {
      let nk = k, mt;
      if ((mt = /^(\d+)_(\d+):(.*)$/.exec(k))) nk = `${m(+mt[1])}_${m(+mt[2])}:${mt[3]}`;
      else if ((mt = /^(\d+):(.*)$/.exec(k))) nk = `${m(+mt[1])}:${mt[2]}`;
      o[nk] = v;
    }
    if (this.pname === 'graphbuilder') for (const z of ['x', 'y', 'gx', 'gy', 'wrap', 'ov', 'color', 'size', 'interval', 'freq', 'page']) if (typeof o[z] === 'number') o[z] = m(o[z]);
    if (o.profSet) o.profSet = Object.fromEntries(Object.entries(o.profSet).map(([k, v]) => [m(+k), v]));
    this.opts = o;
  }
  schedule() { if (this._rt) return; this._rt = requestAnimationFrame(() => { this._rt = null; this.render(); }); }
  /** fast selection feedback: toggle the selected/dimmed state of drawn markers without rebuilding the report */
  quickSelect() {
    const rows = this.t.rows, any = this.t.selCount > 0;
    for (const el of this.body.querySelectorAll('circle.pt[data-rows]')) {
      const d = el.getAttribute('data-rows'); if (d === '') continue;
      let sel;
      if (d.indexOf(',') < 0) { sel = !!(rows[+d] && rows[+d].sel); el.classList.toggle('dim', any && !sel); }
      else { sel = false; for (const r of d.split(',')) if (rows[+r] && rows[+r].sel) { sel = true; break; } }
      el.classList.toggle('sel', sel);
    }
  }
  dispose() { clearTimeout(this._st); if (this._gbRO) this._gbRO.disconnect(); this.unsub(); App.reports = App.reports.filter(r => r !== this); }
  render() {
    const st = this.body.scrollTop, sl = this.body.scrollLeft;
    const ctx = new Ctx(this);
    let html;
    this._axKeys = new Set(); Plot.cur = this;
    try { html = this.platform.render(ctx); }
    catch (e) { console.error(e); html = `<div class="err">Error in analysis: ${esc(e.message)}</div>`; }
    finally { Plot.cur = null; }
    if (this.t.nrows > POINT_LIMIT && /class="pt/.test(html)) html = `<div class="note small">Large table: graphs show a sample of about ${POINT_LIMIT.toLocaleString()} of ${this.t.nrows.toLocaleString()} points (selected rows always shown). All statistics use every row.</div>` + html;
    if (this.ldf) html = `<div class="ldf-wrap">${LDF.html(this, ctx)}<div class="ldf-main">${html}</div></div>`;
    this.menus = ctx.menus;
    this.body.innerHTML = html;
    // common items appended to the report's first (top-level) red triangle
    const top = this.body.querySelector('.ldf-main .hot, .hot:not(.ldf .hot)');
    if (top && this.menus[top.dataset.menu]) this.menus[top.dataset.menu] = [...this.menus[top.dataset.menu], '-', ...this.commonMenu()];
    this.body.scrollTop = st; this.body.scrollLeft = sl;
    if (this.platform.after) this.platform.after(this);
  }
  commonMenu() {
    const pf = this.platform;
    const keys = [...(this._axKeys || [])].filter(k => k !== undefined && k !== '\u0000');
    return [
      { label: 'Axis Settings', disabled: !keys.length, submenu: keys.map(k => ({ label: k || '(unnamed axis)', action: () => AxisUI.open(this, k) })) },
      { label: 'Remove All Reference Lines and Points', disabled: !Object.values(this.axes).some(a => a.refs && a.refs.length) && !Object.values(this.marks).some(m => m.length), action: () => { Object.values(this.axes).forEach(a => { a.refs = []; }); this.marks = {}; this.render(); } },
      { label: 'Local Data Filter', checked: !!this.ldf, action: () => { if (this.ldf) this.ldf = null; else { this.ldf = { conds: [] }; LDF.addDialog(this); } this.render(); } },
      { label: 'Redo', submenu: [{ label: 'Redo Analysis', action: () => this.render() }, { label: 'Relaunch Analysis', disabled: !pf.launch, action: () => pf.launch(this.t) }] },
      { label: 'Save Script', submenu: [
        { label: 'To Script Window', disabled: !pf.toJSL, action: () => ScriptWin.open(this.win.title + '.jsl', pf.toJSL(this)) },
        { label: 'To Clipboard', disabled: !pf.toJSL, action: () => { try { navigator.clipboard.writeText(pf.toJSL(this)).then(() => status('Script copied'), () => ScriptWin.open('script.jsl', pf.toJSL(this))); } catch (e) { ScriptWin.open('script.jsl', pf.toJSL(this)); } } },
      ] },
    ];
  }
  bind() {
    const b = this.body;
    // axis settings, reference lines and points
    b.addEventListener('dblclick', e => {
      const svg = e.target.closest('svg.plot'); if (!svg || !svg.dataset.geo) return;
      const hit = e.target.closest('.axhit');
      const geo = JSON.parse(svg.dataset.geo);
      if (hit) { e.preventDefault(); AxisUI.open(this, hit.dataset.axis === 'x' ? geo.xk : geo.yk, (geo.scopes || []).filter(Boolean)); return; }
      if (e.target.closest('[data-rows]') || e.target.closest('[data-action]')) return;
      const pt = AxisUI.dataAt(svg, geo, e); if (!pt) return;
      AxisUI.markDialog(this, `${geo.xk}|${geo.yk}`, -1, pt.x, pt.y);
    });
    b.addEventListener('contextmenu', e => {
      const svg = e.target.closest('svg.plot'); if (!svg || !svg.dataset.geo) return;
      const geo = JSON.parse(svg.dataset.geo); const pt = AxisUI.dataAt(svg, geo, e, true);
      e.preventDefault();
      const items = [];
      const sc = (geo.scopes || []).filter(Boolean);
      const where = s => (s ? ` — only ${s}` : sc.length ? ' — all pages/panels' : '');
      for (const s of ['', ...sc]) {
        if (pt && geo.x && geo.y) items.push({ label: `Add Reference Point at (${fmt(pt.x, 5)}, ${fmt(pt.y, 5)})${where(s)}...`, action: () => AxisUI.markDialog(this, `${geo.xk}|${geo.yk}` + (s ? '@' + s : ''), -1, pt.x, pt.y) });
        if (pt && geo.y) items.push({ label: `Add Horizontal Line at ${geo.yk || 'Y'} = ${fmt(pt.y, 5)}${where(s)}`, action: () => AxisUI.addRef(this, geo.yk, pt.y, s) });
        if (pt && geo.x) items.push({ label: `Add Vertical Line at ${geo.xk || 'X'} = ${fmt(pt.x, 5)}${where(s)}`, action: () => AxisUI.addRef(this, geo.xk, pt.x, s) });
        if (sc.length && s !== sc[sc.length - 1]) items.push('-');
      }
      if (items.length) items.push('-');
      if (geo.x) items.push({ label: `X Axis Settings (${geo.xk || 'X'})...`, action: () => AxisUI.open(this, geo.xk, sc) });
      if (geo.y) items.push({ label: `Y Axis Settings (${geo.yk || 'Y'})...`, action: () => AxisUI.open(this, geo.yk, sc) });
      const mkeys = ['', ...sc].map(s => `${geo.xk}|${geo.yk}` + (s ? '@' + s : '')).filter(k => this.marks[k] && this.marks[k].length);
      if (mkeys.length) items.push({ label: 'Remove Reference Points in This Graph', action: () => { mkeys.forEach(k => delete this.marks[k]); this.render(); } });
      UI.menu(items, e.clientX, e.clientY);
    });
    b.addEventListener('change', e => { const x = e.target.closest('[data-ldf]'); if (x && this.ldf) LDF.onChange(this, x); });
    b.addEventListener('input', e => { const x = e.target.closest('[data-ldf="q"]'); if (x && this.ldf) { clearTimeout(this._ldfq); this._ldfq = setTimeout(() => LDF.onChange(this, x), 300); } });
    b.addEventListener('click', e => {
      const hot = e.target.closest('.hot');
      if (hot) { const items = this.menus[hot.dataset.menu]; if (items) { const r = hot.getBoundingClientRect(); UI.menu(items, r.left, r.bottom + 1); } return; }
      const lx = e.target.closest('[data-ldf]');
      if (lx && this.ldf && e.type === 'click' && !lx.matches('input,select')) { LDF.onClick(this, lx, e); return; }
      const h = e.target.closest('.ol-h');
      if (h) {
        const ol = h.parentElement, key = ol.dataset.key;
        ol.classList.toggle('closed');
        if (ol.classList.contains('closed')) { this.closed.add(key); this.open.delete(key); } else { this.closed.delete(key); this.open.add(key); }
        return;
      }
      const rp = e.target.closest('[data-action="refpt"]');
      if (rp) { AxisUI.markDialog(this, rp.dataset.key, +rp.dataset.i); return; }
      const act = e.target.closest('[data-action]');
      if (act && this.platform.actions && this.platform.actions[act.dataset.action]) { this.platform.actions[act.dataset.action](this, act, e); return; }
      if (this._brushed) { this._brushed = false; return; }
      const dr = e.target.closest('[data-rows]');
      if (dr) {
        const rows = dr.dataset.rows.split(',').filter(x => x !== '').map(Number);
        this.t.select(rows, e.shiftKey ? 'extend' : (e.ctrlKey || e.metaKey) ? 'toggle' : 'replace');
        return;
      }
      if (e.target.closest('svg.plot') && this.t.selCount) this.t.select([], 'replace');
    });
    // brushing: drag a rectangle on a plot to select points
    b.addEventListener('pointerdown', e => {
      const svg = e.target.closest('svg.plot');
      if (!svg || e.button !== 0 || e.target.closest('[data-rows]') || e.target.closest('[data-action]')) return;
      const ctm = svg.getScreenCTM(); if (!ctm) return;
      const inv = ctm.inverse();
      const toSvg = ev => { const p = svg.createSVGPoint(); p.x = ev.clientX; p.y = ev.clientY; return p.matrixTransform(inv); };
      const p0 = toSvg(e); let rect = null, moved = false;
      const move = ev => {
        const p = toSvg(ev);
        if (!moved && Math.hypot(p.x - p0.x, p.y - p0.y) < 4) return;
        moved = true;
        if (!rect) { rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect'); rect.setAttribute('class', 'brush'); svg.appendChild(rect); }
        rect.setAttribute('x', Math.min(p.x, p0.x)); rect.setAttribute('y', Math.min(p.y, p0.y));
        rect.setAttribute('width', Math.abs(p.x - p0.x)); rect.setAttribute('height', Math.abs(p.y - p0.y));
      };
      const up = ev => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
        if (!moved) return;
        const p = toSvg(ev);
        const x0 = Math.min(p.x, p0.x), x1 = Math.max(p.x, p0.x), y0 = Math.min(p.y, p0.y), y1 = Math.max(p.y, p0.y);
        const rows = [];
        svg.querySelectorAll('circle[data-rows]').forEach(c => {
          const cx = +c.getAttribute('cx'), cy = +c.getAttribute('cy');
          if (cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1) for (const x of c.dataset.rows.split(',')) rows.push(Number(x));
        });
        this._brushed = true;
        setTimeout(() => { this._brushed = false; }, 50);
        this.t.select(rows, ev.shiftKey ? 'extend' : 'replace');
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    });
  }
}

/** Helper used by report-to-table "Save" actions */
function saveColumn(t, name, values, formula = null, dataType = 'numeric') {
  const col = t.addColumn({ name, dataType, values, formula });
  t.emit('structure');
  status(`Saved new column "${col.name}"`);
  return col;
}

/* ---------------- Local Data Filter (per report) ---------------- */
const LDF = {
  apply(t, f, rows) {
    const conds = f.conds.map(c => ({ c, v: t.columns[t.colIndex(c.name)]?.values })).filter(x => x.v);
    return rows.filter(r => conds.every(({ c, v }) => {
      const x = v[r];
      if (c.type === 'range') return isNum(x) && x >= c.lo && x <= c.hi;
      return !c.sel.length || c.sel.includes(String(x));
    }));
  },
  newCond(t, ci, rows) {
    const col = t.columns[ci];
    if (t.isCat(ci) || col.dataType !== 'numeric') return { name: col.name, type: 'levels', sel: [], q: '' };
    let lo = Infinity, hi = -Infinity; for (const r of rows) { const v = col.values[r]; if (isNum(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } }
    if (!isFinite(lo)) { lo = 0; hi = 0; }
    return { name: col.name, type: 'range', lo, hi, min: lo, max: hi };
  },
  addDialog(rep) {
    const t = rep.t;
    const content = el(`<div><div class="small mut">Choose columns to filter on, then click Add.</div><div class="rp-cols" style="max-height:300px">${t.columns.map((c, i) => `<label class="fchk"><input type="checkbox" value="${i}"> ${typeIcon(c.modelingType)} ${esc(c.name)}</label>`).join('')}</div></div>`);
    UI.dialog({ title: 'Local Data Filter', width: 380, content, buttons: [{ label: 'Add', primary: true, onClick: b => $$('input:checked', b).map(i => +i.value) }, { label: 'Cancel', value: null }] }).then(cis => {
      if (!cis || !cis.length) { if (rep.ldf && !rep.ldf.conds.length) { /* keep empty panel */ } return; }
      const base = new Ctx(rep).baseRows;
      for (const ci of cis) if (!rep.ldf.conds.some(c => c.name === t.columns[ci].name)) rep.ldf.conds.push(LDF.newCond(t, ci, base));
      rep.render();
    });
  },
  html(rep, ctx) {
    const t = rep.t, f = rep.ldf;
    const conds = f.conds.map((c, i) => {
      const ci = t.colIndex(c.name); if (ci < 0) return '';
      const col = t.columns[ci];
      let body = '';
      if (c.type === 'range') {
        const step = (c.max - c.min) / 1000 || 1;
        body = `<div class="ldf-rng"><input type="number" step="any" data-ldf="lo" data-i="${i}" value="${+c.lo.toPrecision(8)}"><span>≤ x ≤</span><input type="number" step="any" data-ldf="hi" data-i="${i}" value="${+c.hi.toPrecision(8)}"></div>
          <input type="range" class="ldf-sl" data-ldf="slo" data-i="${i}" min="${c.min}" max="${c.max}" step="${step}" value="${c.lo}"><input type="range" class="ldf-sl" data-ldf="shi" data-i="${i}" min="${c.min}" max="${c.max}" step="${step}" value="${c.hi}">`;
      } else {
        const cnt = new Map(); for (const r of ctx.baseRows) { const k = String(col.values[r]); if (k !== '' && k !== 'NaN') cnt.set(k, (cnt.get(k) || 0) + 1); }
        let lv = t.levels(ci, ctx.baseRows).map(String);
        const q = (c.q || '').toLowerCase(); if (q) lv = lv.filter(l => l.toLowerCase().includes(q));
        const shown = lv.slice(0, 300);
        body = `${t.levels(ci, ctx.baseRows).length > 12 ? `<input class="ldf-q" placeholder="Search levels" data-ldf="q" data-i="${i}" value="${esc(c.q || '')}">` : ''}
          <div class="ldf-lv">${shown.map(l => `<div class="ldf-l ${c.sel.includes(l) ? 'on' : ''}" data-ldf="lv" data-i="${i}" data-v="${esc(l)}"><span>${esc(l)}</span><span class="mut">${(cnt.get(l) || 0).toLocaleString()}</span></div>`).join('')}${lv.length > shown.length ? `<div class="mut small">${(lv.length - shown.length).toLocaleString()} more — type to search</div>` : ''}</div>
          ${c.sel.length ? `<div class="small"><a href="#" data-ldf="none" data-i="${i}">Clear selection (${c.sel.length})</a></div>` : '<div class="small mut">Click levels to include (none = all)</div>'}`;
      }
      return `<div class="ldf-c"><div class="ldf-ch">${typeIcon(col.modelingType)}<b>${esc(c.name)}</b><button class="ldf-x" data-ldf="rm" data-i="${i}" title="Remove">✕</button></div>${body}</div>`;
    }).join('');
    const menu = ctx.hot([{ label: 'Clear', action: () => { f.conds.forEach(c => { if (c.type === 'range') { c.lo = c.min; c.hi = c.max; } else { c.sel = []; c.q = ''; } }); rep.render(); } },
      { label: 'Add Filter Columns...', action: () => LDF.addDialog(rep) }, '-', { label: 'Remove Local Data Filter', action: () => { rep.ldf = null; rep.render(); } },
      { label: 'Select Matching Rows in Table', action: () => rep.t.select(ctx.rows) }]);
    return `<div class="ldf"><div class="splitter" data-split="ldf" title="Drag to resize · double-click to reset"></div><div class="ldf-h">${menu}<span>Local Data Filter</span></div>
      <div class="ldf-n small"><b>${ctx.rows.length.toLocaleString()}</b> of ${ctx.baseRows.length.toLocaleString()} rows match</div>
      ${conds || '<div class="small mut" style="padding:6px">No filter columns yet.</div>'}
      <button class="btn sm" data-ldf="add">+ Add Filter Columns</button></div>`;
  },
  onClick(rep, x, e) {
    const f = rep.ldf, i = +x.dataset.i, c = f.conds[i], a = x.dataset.ldf;
    if (a === 'add') return LDF.addDialog(rep);
    if (a === 'rm') { f.conds.splice(i, 1); return rep.render(); }
    if (a === 'none') { e.preventDefault(); c.sel = []; return rep.render(); }
    if (a === 'lv') {
      const v = x.dataset.v, k = c.sel.indexOf(v);
      if (e.ctrlKey || e.metaKey || e.shiftKey) { if (k >= 0) c.sel.splice(k, 1); else c.sel.push(v); }
      else c.sel = k >= 0 && c.sel.length === 1 ? [] : [v];
      return rep.render();
    }
  },
  onChange(rep, x) {
    const f = rep.ldf, i = +x.dataset.i, c = f.conds[i], a = x.dataset.ldf, v = x.value;
    if (!c) return;
    if (a === 'lo' || a === 'slo') c.lo = Math.min(Number(v), c.hi);
    else if (a === 'hi' || a === 'shi') c.hi = Math.max(Number(v), c.lo);
    else if (a === 'q') c.q = v;
    rep.render();
    if (a === 'q') { const inp = rep.body.querySelector(`[data-ldf="q"][data-i="${i}"]`); if (inp) { inp.focus(); inp.setSelectionRange(v.length, v.length); } }
  },
};

/* ---------------- axis settings, reference lines, reference points ---------------- */
const AxisUI = {
  COLORS: [['#d9412b', 'Red'], ['#2f6bc6', 'Blue'], ['#2e9a3a', 'Green'], ['#f39c12', 'Orange'], ['#8e44ad', 'Purple'], ['#111111', 'Black'], ['#7f8c8d', 'Gray']],
  STYLES: ['solid', 'dashed', 'dotted', 'dash-dot'],
  dataAt(svg, geo, e, loose) {
    const ctm = svg.getScreenCTM(); if (!ctm) return null;
    const q = svg.createSVGPoint(); q.x = e.clientX; q.y = e.clientY; const s = q.matrixTransform(ctm.inverse());
    if (!loose && (s.x < geo.L || s.x > geo.R || s.y < geo.T || s.y > geo.B)) return null;
    const inv = (ax, frac) => (ax.log ? 10 ** (Math.log10(ax.lo) + frac * (Math.log10(ax.hi) - Math.log10(ax.lo))) : ax.lo + frac * (ax.hi - ax.lo));
    const r = v => +Number(v).toPrecision(5);
    return { x: geo.x ? r(inv(geo.x, (s.x - geo.L) / (geo.R - geo.L))) : NaN, y: geo.y ? r(inv(geo.y, (geo.B - s.y) / (geo.B - geo.T))) : NaN };
  },
  addRef(rep, key, v, scope) {
    const k = scope ? `${key}@${scope}` : key;
    const c = rep.axes[k] = rep.axes[k] || {};
    c.refs = [...(c.refs || []), { v, label: fmt(v, 5), color: '#d9412b', style: 'dashed', width: 1.5 }];
    rep.render();
  },
  colorSel(name, val) { const opts = this.COLORS.some(c => c[0] === val) || !val ? this.COLORS : [[val, val], ...this.COLORS]; return `<select data-f="${name}">${opts.map(([c, l]) => `<option value="${c}" ${c === val ? 'selected' : ''}>${l}</option>`).join('')}</select>`; },
  open(rep, key, scopes = []) {
    const c = rep.axes[key] || {};
    const v = x => (isNum(x) ? x : '');
    const refRow = r => `<tr class="ax-ref"><td><input data-f="v" type="number" step="any" value="${v(+r.v)}"></td><td><input data-f="label" value="${esc(r.label || '')}" placeholder="label"></td><td>${this.colorSel('color', r.color || '#d9412b')}</td><td><select data-f="style">${this.STYLES.map(s => `<option ${s === (r.style || 'solid') ? 'selected' : ''}>${s}</option>`).join('')}</select></td><td><input data-f="width" type="number" min="0.5" max="6" step="0.5" value="${r.width || 1.5}"></td><td><button class="btn sm ax-del" title="Remove">✕</button></td></tr>`;
    const content = el(`<div class="axdlg">
      <div class="small mut">Axis: <b>${esc(key || '(unnamed)')}</b> — applies to every graph in this report that uses this axis. Leave a box empty for automatic.</div>
      <div class="ax-grid">
        <label>Minimum<input id="ax-min" type="number" step="any" value="${v(c.min)}"></label>
        <label>Maximum<input id="ax-max" type="number" step="any" value="${v(c.max)}"></label>
        <label>Increment (tick interval)<input id="ax-inc" type="number" step="any" min="0" value="${v(c.inc)}"></label>
        <label>Minor ticks between majors<input id="ax-minor" type="number" min="0" max="9" step="1" value="${v(c.minor)}"></label>
        <label>Decimal places<input id="ax-dec" type="number" min="0" max="10" step="1" value="${v(c.dec)}"></label>
        <label class="fchk"><input id="ax-log" type="checkbox" ${c.log ? 'checked' : ''}> Log scale</label>
        <label class="fchk"><input id="ax-grid" type="checkbox" ${c.grid !== false ? 'checked' : ''}> Major grid lines</label>
        <label class="fchk"><input id="ax-mgrid" type="checkbox" ${c.minorGrid ? 'checked' : ''}> Minor grid lines</label>
      </div>
      <div class="lh" style="margin-top:10px">Reference lines</div>
      ${['', ...scopes].map(s => `<div class="ax-scope" data-scope="${esc(s)}">${s ? `<div class="lh" style="margin-top:10px">Reference lines only for <b>${esc(s)}</b></div>` : scopes.length ? '<div class="small mut">All pages and panels:</div>' : ''}
      <table class="rt ax-refs"><thead><tr><th class="l">Value</th><th class="l">Label</th><th class="l">Color</th><th class="l">Style</th><th class="l">Width</th><th></th></tr></thead><tbody>${(((s ? rep.axes[`${key}@${s}`] : c) || {}).refs || []).map(refRow).join('')}</tbody></table>
      <button class="btn sm ax-add">+ Add reference line${s ? ' for this page/panel' : ''}</button></div>`).join('')}
    </div>`);
    content.addEventListener('click', e => {
      const add = e.target.closest('.ax-add');
      if (add) { const box = add.closest('.ax-scope'); $('.ax-refs tbody', box).insertAdjacentHTML('beforeend', refRow({ label: '', color: '#d9412b', style: 'dashed', width: 1.5 })); const ins = $$('.ax-ref input[data-f="v"]', box); ins[ins.length - 1].focus(); }
      const d = e.target.closest('.ax-del'); if (d) d.closest('tr').remove();
    });
    const num = (b, id) => { const x = $(id, b).value; return x === '' ? undefined : Number(x); };
    UI.dialog({
      title: `Axis Settings — ${key || 'axis'}`, width: 620, content, buttons: [
        { label: 'OK', primary: true, onClick: b => {
          const mn = num(b, '#ax-min'), mx = num(b, '#ax-max');
          if (isNum(mn) && isNum(mx) && mn >= mx) { UI.alert('Minimum must be smaller than Maximum.'); return false; }
          const readRefs = box => $$('.ax-ref', box).map(tr => { const o = {}; $$('[data-f]', tr).forEach(i => { o[i.dataset.f] = i.value; }); o.v = Number(o.v); o.width = Number(o.width) || 1.5; return o; }).filter(r => isNum(r.v));
          let refs = [];
          $$('.ax-scope', b).forEach(box => { const s = box.dataset.scope; const r = readRefs(box); if (!s) refs = r; else if (r.length) rep.axes[`${key}@${s}`] = { refs: r }; else delete rep.axes[`${key}@${s}`]; });
          rep.axes[key] = { min: mn, max: mx, inc: num(b, '#ax-inc'), minor: num(b, '#ax-minor'), dec: num(b, '#ax-dec'), log: $('#ax-log', b).checked, grid: $('#ax-grid', b).checked, minorGrid: $('#ax-mgrid', b).checked, refs };
          rep.render(); return true;
        } },
        { label: 'Reset', onClick: () => { delete rep.axes[key]; rep.render(); return true; } },
        { label: 'Cancel', value: null },
      ],
    });
  },
  markDialog(rep, key, idx, x, y) {
    const list = rep.marks[key] = rep.marks[key] || [];
    const m = idx >= 0 ? list[idx] : { x, y, label: '', color: '#8e44ad', shape: 'diamond', guides: false };
    const [xk, yk] = key.split('@')[0].split('|'); const scope = key.split('@')[1];
    const content = el(`<div class="form">
      <div class="ax-grid">
        <label>${esc(xk || 'X')}<input id="mk-x" type="number" step="any" value="${isNum(+m.x) ? +m.x : ''}"></label>
        <label>${esc(yk || 'Y')}<input id="mk-y" type="number" step="any" value="${isNum(+m.y) ? +m.y : ''}"></label>
        <label>Label<input id="mk-l" value="${esc(m.label || '')}" placeholder="e.g. Spec point"></label>
        <label>Color${this.colorSel('mkc', m.color)}</label>
        <label>Shape<select id="mk-s">${['diamond', 'circle', 'square', 'triangle', 'cross'].map(s => `<option ${s === m.shape ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
        <label class="fchk"><input id="mk-g" type="checkbox" ${m.guides ? 'checked' : ''}> Guide lines to the axes</label>
      </div></div>`);
    UI.dialog({
      title: (idx >= 0 ? 'Edit Reference Point' : 'Add Reference Point') + (scope ? ` — only ${scope}` : ''), width: 460, content, buttons: [
        { label: 'OK', primary: true, onClick: b => {
          const nx = Number($('#mk-x', b).value), ny = Number($('#mk-y', b).value);
          if (!isNum(nx) || !isNum(ny)) { UI.alert('Enter both coordinates.'); return false; }
          const nm = { x: nx, y: ny, label: $('#mk-l', b).value, color: $('[data-f="mkc"]', b).value, shape: $('#mk-s', b).value, guides: $('#mk-g', b).checked };
          if (idx >= 0) list[idx] = nm; else list.push(nm);
          rep.render(); return true;
        } },
        ...(idx >= 0 ? [{ label: 'Delete', onClick: () => { list.splice(idx, 1); rep.render(); return true; } }] : []),
        { label: 'Cancel', value: null },
      ],
    });
  },
  /** JSL: Dispatch( {}, "Weight", ScaleBox, {Min(..), Max(..), Inc(..), Minor Ticks(..), Add Ref Line(v, "Dashed", "Red", "Label", 1), Scale("Log"), Format("Fixed Dec", 10, 2)} ) */
  fromDispatch(interp, rep, call) {
    const args = call.args; if (args.length < 4) return;
    const key = interp.str(interp.ev(args[1]));
    const box = String(args[2].name || '').toLowerCase().replace(/\s+/g, '');
    if (box !== 'scalebox') return;
    const c = rep.axes[key] = rep.axes[key] || {};
    const items = args[3].k === 'list' ? args[3].items : [args[3]];
    const nm = n => String(n.name || '').toLowerCase().replace(/\s+/g, '');
    const num = n => interp.num(interp.ev(n));
    for (const it of items) {
      if (it.k !== 'call') continue;
      const k = nm(it), a = it.args;
      if (k === 'min') c.min = num(a[0]); else if (k === 'max') c.max = num(a[0]); else if (k === 'inc') c.inc = num(a[0]);
      else if (k === 'minorticks') c.minor = num(a[0]);
      else if (k === 'scale') c.log = /log/i.test(interp.str(interp.ev(a[0])));
      else if (k === 'format') { const d = a.length >= 3 ? num(a[2]) : NaN; if (isNum(d)) c.dec = d; }
      else if (k === 'addrefline') {
        const v = a[0] && a[0].k === 'list' ? null : num(a[0]); if (!isNum(v)) continue;
        const style = a[1] ? interp.str(interp.ev(a[1])).toLowerCase() : 'solid';
        const col = a[2] ? interp.str(interp.ev(a[2])) : 'Red';
        const named = { red: '#d9412b', blue: '#2f6bc6', green: '#2e9a3a', orange: '#f39c12', purple: '#8e44ad', black: '#111111', gray: '#7f8c8d', grey: '#7f8c8d' };
        c.refs = [...(c.refs || []), { v, style: /dot/.test(style) ? 'dotted' : /dash/.test(style) ? 'dashed' : 'solid', color: named[col.toLowerCase()] || (/^#/.test(col) ? col : '#d9412b'), label: a[3] ? interp.str(interp.ev(a[3])) : '', width: a[4] ? num(a[4]) : 1.5 }];
      }
      else if (k === 'labelrow') { for (const sub of it.args) if (sub.k === 'call') { if (nm(sub) === 'showmajorgrid') c.grid = !!num(sub.args[0]); if (nm(sub) === 'showminorgrid') c.minorGrid = !!num(sub.args[0]); } }
    }
  },
};
