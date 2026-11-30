'use strict';
/* JavaScript scripting: run user JavaScript with a small data-table API.
   Every name listed in JSAPI.globals() is available directly inside a script. */

const JSAPI = (() => {
  const isMiss = DataTable.isMissing;
  const touched = new Set();
  const touch = (t, kind = 'data') => { touched.add(t); t._jsKind = t._jsKind === 'structure' || kind === 'structure' ? 'structure' : kind; };
  const fail = m => { throw new Error(m); };
  const findCol = (t, name) => {
    if (typeof name === 'number') { if (!t.columns[name]) fail(`Column index ${name} does not exist in "${t.name}"`); return name; }
    if (name instanceof ColumnAPI) name = name.name;
    let ci = t.colIndex(name);
    if (ci < 0) ci = t.columns.findIndex(c => c.name.toLowerCase().replace(/\s+/g, '') === String(name).toLowerCase().replace(/\s+/g, ''));
    if (ci < 0) fail(`Column "${name}" not found in "${t.name}". Columns: ${t.columns.map(c => c.name).join(', ')}`);
    return ci;
  };
  const unwrap = x => (x instanceof TableAPI ? x.t : x instanceof DataTable ? x : fail('Expected a table (e.g. currentTable())'));
  const colsOf = (t, list) => (Array.isArray(list) ? list : list === undefined ? [] : [list]).map(n => findCol(t, n));

  /** Row accessor: row.height, row["Sepal length"], row.$index */
  function rowProxy(t) {
    let r = 0;
    const p = new Proxy({}, {
      get(_, k) {
        if (k === '$index' || k === 'index') return r;
        if (k === 'toJSON') return () => Object.fromEntries(t.columns.map(c => [c.name, c.values[r]]));
        if (typeof k !== 'string') return undefined;
        const ci = t.colIndex(k); if (ci < 0) return undefined;
        const v = t.columns[ci].values[r]; return v === '' && t.columns[ci].dataType === 'numeric' ? NaN : v;
      },
      has(_, k) { return t.colIndex(k) >= 0; },
      set(_, k, v) { const ci = findCol(t, k); t.setCell(r, ci, v); touch(t); return true; },
      ownKeys() { return t.columns.map(c => c.name); },
      getOwnPropertyDescriptor(_, k) { return t.colIndex(k) >= 0 ? { enumerable: true, configurable: true } : undefined; },
    });
    return { p, at(i) { r = i; return p; } };
  }

  class ColumnAPI {
    constructor(t, ci) { this.t = t; this._name = t.columns[ci].name; }
    get ci() { return findCol(this.t, this._name); }
    get c() { return this.t.columns[this.ci]; }
    get name() { return this._name; }
    get type() { return this.c.dataType; }
    get modelingType() { return this.c.modelingType; }
    get formula() { return this.c.formula; }
    /** a copy of all values (missing numbers are NaN) */
    get values() { return this.c.values.slice(); }
    get length() { return this.c.values.length; }
    get(i) { return this.c.values[i]; }
    set(i, v) { this.t.setCell(i, this.ci, v); touch(this.t); return this; }
    setValues(arr) { const ci = this.ci; if (arr.length > this.t.nrows) this.t.addRows(arr.length - this.t.nrows); arr.forEach((v, i) => this.t.setCell(i, ci, v)); touch(this.t); return this; }
    nums() { return this.c.values.filter(v => typeof v === 'number' && isFinite(v)); }
    mean() { return S.mean(this.nums()); } sd() { return S.sd(this.nums()); } sum() { return S.sum(this.nums()); }
    min() { return S.min(this.nums()); } max() { return S.max(this.nums()); } median() { return S.median(this.nums()); }
    quantile(p) { return S.quantile(S.sorted(this.nums()), p); }
    count() { return this.c.values.filter(v => !isMiss(v)).length; }
    missing() { return this.c.values.filter(isMiss).length; }
    levels() { return this.t.levels(this.ci); }
    counts() { const m = {}; for (const v of this.c.values) if (!isMiss(v)) m[v] = (m[v] || 0) + 1; return m; }
    rename(n) { const ci = this.ci; App.renameRefs(this.t, this.c.name, n); this.t.columns[ci].name = n; this._name = n; touch(this.t, 'structure'); return this; }
    setModelingType(mt) { const m = String(mt).toLowerCase(); if (!['continuous', 'nominal', 'ordinal'].includes(m)) fail('Modeling type must be Continuous, Nominal or Ordinal'); this.c.modelingType = m === 'continuous' && this.c.dataType !== 'numeric' ? 'nominal' : m; touch(this.t, 'structure'); return this; }
    setType(dt) { this.t.setDataType(this.ci, /char|text|str/i.test(dt) ? 'character' : 'numeric'); touch(this.t, 'structure'); return this; }
    setFormula(f) { this.c.formula = f || null; touch(this.t, 'structure'); return this; }
    toString() { return `Column("${this.name}")`; }
  }

  class TableAPI {
    constructor(t) { this.t = t; }
    get name() { return this.t.name; } set name(v) { this.t.name = String(v); touch(this.t, 'structure'); }
    get nrows() { return this.t.nrows; }
    get ncols() { return this.t.columns.length; }
    get columnNames() { return this.t.columns.map(c => c.name); }
    col(name) { return new ColumnAPI(this.t, findCol(this.t, name)); }
    column(name) { return this.col(name); }
    get(r, name) { return this.t.columns[findCol(this.t, name)].values[r]; }
    set(r, name, v) { if (r >= this.t.nrows) this.t.addRows(r - this.t.nrows + 1); this.t.setCell(r, findCol(this.t, name), v); touch(this.t); return this; }
    /** rows as plain objects (use filter/forEachRow for big tables) */
    rows(limit = Infinity) { const n = Math.min(this.t.nrows, limit); const out = new Array(n); for (let r = 0; r < n; r++) { const o = {}; for (const c of this.t.columns) o[c.name] = c.values[r]; out[r] = o; } return out; }
    row(i) { return rowProxy(this.t).at(i); }
    forEachRow(fn) { const rp = rowProxy(this.t); for (let r = 0; r < this.t.nrows; r++) fn(rp.at(r), r); return this; }
    /** indices of rows where fn(row) is true */
    filter(fn) { const rp = rowProxy(this.t), out = []; for (let r = 0; r < this.t.nrows; r++) if (fn(rp.at(r), r)) out.push(r); return out; }
    map(fn) { const rp = rowProxy(this.t), out = new Array(this.t.nrows); for (let r = 0; r < this.t.nrows; r++) out[r] = fn(rp.at(r), r); return out; }
    /**
     * addColumn(name, values | (row, i) => value, { type: 'numeric'|'character', modeling, formula })
     * Pass { formula: ':a / :b' } for a live formula column.
     */
    addColumn(name, src, o = {}) {
      let values = null;
      if (typeof src === 'function') values = this.map(src);
      else if (Array.isArray(src)) values = src.slice();
      else if (src !== undefined && src !== null && typeof src === 'object' && !o.formula) o = src;
      else if (src !== undefined && src !== null) values = Array.from({ length: this.t.nrows }, () => src);
      let dt = o.type ? (/char|text|str/i.test(o.type) ? 'character' : 'numeric') : values && values.some(v => typeof v === 'string' && v !== '' && isNaN(Number(v))) ? 'character' : 'numeric';
      if (values) values = values.map(v => (typeof v === 'boolean' ? +v : v === undefined || v === null ? DataTable.missing(dt) : dt === 'numeric' ? (typeof v === 'number' ? v : Number(v)) : String(v)));
      if (values && values.length > this.t.nrows) this.t.addRows(values.length - this.t.nrows);
      const mt = o.modeling ? String(o.modeling).toLowerCase() : undefined;
      const c = this.t.addColumn({ name, dataType: dt, modelingType: mt, values, formula: o.formula || null });
      touch(this.t, 'structure');
      return new ColumnAPI(this.t, this.t.columns.indexOf(c));
    }
    deleteColumns(...names) { const cis = names.flat().map(n => findCol(this.t, n)); this.t.deleteColumns(cis); touch(this.t, 'structure'); return this; }
    addRows(n) { this.t.addRows(n); touch(this.t); return this; }
    deleteRows(rows) { this.t.deleteRows(rows); touch(this.t); return this; }
    select(x, mode = 'replace') { const rows = typeof x === 'function' ? this.filter(x) : x; this.t.select(rows, mode); return rows.length; }
    selectedRows() { return this.t.selectedRows(); }
    clearSelect() { this.t.select([], 'replace'); return this; }
    exclude(x, on = true) { const rows = typeof x === 'function' ? this.filter(x) : x; rows.forEach(r => { this.t.rows[r].exc = on; }); touch(this.t, 'rows'); return rows.length; }
    hide(x, on = true) { const rows = typeof x === 'function' ? this.filter(x) : x; rows.forEach(r => { this.t.rows[r].hid = on; }); touch(this.t, 'rows'); return rows.length; }
    colorBy(name) { App.colorBy(this.t, findCol(this.t, name)); return this; }
    sort(by, desc = false) {
      const cis = colsOf(this.t, by), ord = [...this.t.rows.keys()].sort((a, b) => {
        for (const ci of cis) { const x = this.t.columns[ci].values[a], y = this.t.columns[ci].values[b]; if (isMiss(x) || isMiss(y)) { if (isMiss(x) && isMiss(y)) continue; return isMiss(x) ? -1 : 1; } const d = typeof x === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true }); if (d) return desc ? -d : d; }
        return a - b;
      });
      this.t.reorderRows(ord); touch(this.t); return this;
    }
    /** new table from row indices (and optional column names) */
    subset(rows, name, cols) { const t = this.t.clone(name || `Subset of ${this.t.name}`, rows || this.t.selectedRows(), cols ? colsOf(this.t, cols) : null); App.openTable(t); return new TableAPI(t); }
    /** summary({ group: ['sex'], stats: { height: ['Mean', 'Std Dev'], weight: 'Max' }, name }) */
    summary({ group = [], stats = {}, name } = {}) {
      const g = colsOf(this.t, group), rows = this.t.complete(g, this.t.analysisRows());
      const m = new Map(); for (const r of rows) { const k = g.map(ci => String(this.t.columns[ci].values[r])).join('\u0001'); if (!m.has(k)) m.set(k, { vals: g.map(ci => this.t.columns[ci].values[r]), rows: [] }); m.get(k).rows.push(r); }
      const gs = g.length ? [...m.values()] : [{ vals: [], rows }];
      const nt = new DataTable(name || `${this.t.name} Summary`); nt.addRows(gs.length);
      g.forEach((ci, i) => { const c = this.t.columns[ci]; nt.addColumn({ name: c.name, dataType: c.dataType, modelingType: c.modelingType, values: gs.map(x => x.vals[i]) }); });
      nt.addColumn({ name: 'N Rows', values: gs.map(x => x.rows.length) });
      for (const [cn, st] of Object.entries(stats)) { const ci = findCol(this.t, cn); for (const s of [].concat(st)) { const f = STATS[s] || fail(`Unknown statistic "${s}". Use one of: ${Object.keys(STATS).join(', ')}`); nt.addColumn({ name: `${s}(${this.t.columns[ci].name})`, values: gs.map(x => { const v = x.rows.map(r => this.t.columns[ci].values[r]).filter(isNum); return v.length ? f(v) : NaN; }) }); } }
      App.openTable(nt); return new TableAPI(nt);
    }
    /** stack(['A','B'], { label: 'Label', data: 'Data', name }) */
    stack(cols, { label = 'Label', data = 'Data', name } = {}) {
      return new TableAPI(JSL.TABLE_MSGS.stack.call(new JSL.Interp(() => {}), this.t, [{ k: 'call', name: 'Columns', args: colsOf(this.t, cols).map(ci => ({ k: 'str', v: this.t.columns[ci].name })) }, { k: 'call', name: 'Source Label Column', args: [{ k: 'str', v: label }] }, { k: 'call', name: 'Stacked Data Column', args: [{ k: 'str', v: data }] }, ...(name ? [{ k: 'call', name: 'Output Table', args: [{ k: 'str', v: name }] }] : [])]));
    }
    /** run a JSL message on this table, e.g. dt.send('Split( Split By( :sex ), Split( :height ), Group( :age ) )') */
    send(jslMessage) { const it = new JSL.Interp(m => {}); it.vars.set('__dt', this.t); const v = it.run(`__dt << ${jslMessage}`); return wrap(v); }
    toCSV() { return this.t.toCSV(); }
    save(filename) { const f = filename || this.t.name + '.xlsx'; if (/\.csv$/i.test(f)) download(f, this.t.toCSV(), 'text/csv'); else Excel.save([this.t], f.replace(/(\.xlsx)?$/i, '.xlsx')); return this; }
    show() { const w = WM.wins.find(x => x.kind === 'table' && x.table === this.t); if (w) w.focus(); App.setActive(this.t); return this; }
    toString() { return `Table("${this.t.name}", ${this.t.nrows} rows × ${this.t.columns.length} cols)`; }
  }
  const wrap = v => (v instanceof DataTable ? new TableAPI(v) : Array.isArray(v) ? v.map(wrap) : v && v.constructor && v.constructor.name === 'ColRef' ? new ColumnAPI(v.dt, v.ci) : v);

  // analyses: platform launchers that accept column names
  let pendingAxes = null;
  const report = (platform, tbl, spec, opts) => {
    const t = unwrap(tbl); const r = new Report(t, platform, spec, opts || {});
    if (pendingAxes) { if (pendingAxes.axes) Object.assign(r.axes, pendingAxes.axes); if (pendingAxes.marks) Object.assign(r.marks, pendingAxes.marks); pendingAxes = null; r.render(); }
    return r;
  };
  /** every launcher accepts { axes: { Weight: { min, max, inc, refs: [{ v, label, color, style }] } }, marks: { "Weight|MPG": [{ x, y, label }] } } */
  const withAxes = fn => (...a) => { const o = a.find(x => x && typeof x === 'object' && !Array.isArray(x) && (x.axes || x.marks) && !(x instanceof TableAPI)); pendingAxes = o ? { axes: o.axes, marks: o.marks } : null; try { return fn(...a); } finally { pendingAxes = null; } };
  const analyses = {
    distribution: (tbl, cols, o = {}) => { const t = unwrap(tbl); const y = colsOf(t, cols); const opts = {}; y.forEach(ci => { if (o.normalQuantile) opts[ci + ':nq'] = true; if (o.fitNormal) opts[ci + ':fitn'] = true; if (o.cdf) opts[ci + ':cdf'] = true; if (isNum(o.testMean)) opts[ci + ':mu0'] = o.testMean; }); return report('distribution', t, { y }, opts); },
    fitYbyX: (tbl, y, x, o = {}) => {
      const t = unwrap(tbl), Y = colsOf(t, y), X = colsOf(t, x), opts = {};
      for (const yi of Y) for (const xi of X) {
        const K = k => `${yi}_${xi}:${k}`;
        if (o.fitLine) opts[K('fits')] = [{ deg: 1 }]; if (o.polynomial) opts[K('fits')] = [...(opts[K('fits')] || []), { deg: o.polynomial }];
        if (o.anova || o.meansAnova) { opts[K('anova')] = true; opts[K('diam')] = true; } if (o.boxPlots) opts[K('box')] = true; if (o.pairs) opts[K('pairs')] = true;
        if (o.densityEllipse) opts[K('ell')] = [o.densityEllipse === true ? 0.95 : o.densityEllipse];
      }
      return report('fitxy', t, { y: Y, x: X }, opts);
    },
    fitModel: (tbl, y, effects) => { const t = unwrap(tbl); const eff = effects.map(e => (Array.isArray(e) ? colsOf(t, e) : String(e).includes('*') ? colsOf(t, String(e).split('*').map(s => s.trim())) : colsOf(t, e))); return report('fitmodel', t, { y: colsOf(t, y).slice(0, 1), effects: eff }); },
    graphBuilder: (tbl, o = {}) => {
      const t = unwrap(tbl), g = { els: [] };
      const zones = { x: 'x', y: 'y', overlay: 'ov', color: 'color', size: 'size', groupX: 'gx', groupY: 'gy', wrap: 'wrap', page: 'page', freq: 'freq', interval: 'interval' };
      for (const [k, z] of Object.entries(zones)) if (o[k] !== undefined) g[z] = findCol(t, o[k]);
      const map = { points: 'points', smoother: 'smoother', lineoffit: 'linefit', linefit: 'linefit', line: 'line', bar: 'bar', box: 'box', boxplot: 'box', histogram: 'histogram', heatmap: 'heatmap', area: 'area', pie: 'pie', ellipse: 'ellipse', caption: 'caption' };
      for (const e of o.elements || []) { const spec = typeof e === 'string' ? { type: e } : e; const type = map[String(spec.type).toLowerCase().replace(/\s+/g, '')]; if (!type) fail(`Unknown element "${spec.type}"`); g.els.push({ ...Platforms.graphbuilder.elDefaults(type, g, t), ...spec, type }); }
      return report('graphbuilder', t, {}, g);
    },
    multivariate: (tbl, cols) => { const t = unwrap(tbl); return report('multivariate', t, { y: colsOf(t, cols) }); },
    controlChart: (tbl, col, o = {}) => { const t = unwrap(tbl); return report('control', t, { y: findCol(t, col), sub: o.subgroup !== undefined ? findCol(t, o.subgroup) : undefined, chart: o.chart || (o.subgroup !== undefined ? 'XBar & R' : 'IR'), n: o.n || 5 }, o.lsl !== undefined || o.usl !== undefined ? { cap: { lsl: o.lsl, usl: o.usl, target: o.target } } : {}); },
    pareto: (tbl, col) => { const t = unwrap(tbl); return report('pareto', t, { y: findCol(t, col) }); },
    tabulate: (tbl, o = {}) => { const t = unwrap(tbl); return report('tabulate', t, { rows: colsOf(t, o.rows || []), cols: colsOf(t, o.cols || []).slice(0, 1), y: colsOf(t, o.analysis || []), stats: o.stats || ['N', 'Mean'], pct: true, all: true }); },
  };

  function fmtVal(v, depth = 0) {
    if (v instanceof TableAPI || v instanceof ColumnAPI) return v.toString();
    if (v instanceof Report) return `Report("${v.win.title}")`;
    if (typeof v === 'number') return isNaN(v) ? 'NaN' : fmt(v, 10);
    if (typeof v === 'string') return depth ? JSON.stringify(v) : v;
    if (v === undefined) return 'undefined';
    if (v === null) return 'null';
    if (typeof v === 'function') return `[function ${v.name || ''}]`;
    if (Array.isArray(v)) return '[' + (v.length > 50 ? v.slice(0, 50).map(x => fmtVal(x, depth + 1)).join(', ') + `, … (${v.length} items)` : v.map(x => fmtVal(x, depth + 1)).join(', ')) + ']';
    if (typeof v === 'object') { try { return JSON.stringify(v, (k, x) => (typeof x === 'number' && isNaN(x) ? 'NaN' : x), depth ? 0 : 2); } catch (e) { return String(v); } }
    return String(v);
  }

  function globals(log) {
    const print = (...a) => log('out', a.map(x => fmtVal(x)).join(' '));
    return {
      print, log: print,
      table: n => { const t = App.tables.find(x => x.name === n) || App.tables.find(x => x.name.toLowerCase() === String(n).toLowerCase()); if (!t) fail(`Table "${n}" is not open. Open tables: ${App.tables.map(x => x.name).join(', ') || '(none)'}`); return new TableAPI(t); },
      currentTable: () => { if (!App.active) fail('No data table is open. Open your data first (File ▸ Open, or File ▸ Sample Data).'); return new TableAPI(App.active); },
      tables: () => App.tables.map(t => new TableAPI(t)),
      openSample: n => { if (!Samples.names.includes(n)) fail(`Sample "${n}" not found. Samples: ${Samples.names.join(', ')}`); const t = Samples.get(n); App.openTable(t); return new TableAPI(t); },
      /** newTable('name', { colA: [..], colB: [..] }) */
      newTable: (name = 'Untitled', data = {}) => { const t = new DataTable(name); const n = Math.max(0, ...Object.values(data).map(v => v.length)); t.addRows(n); const api = new TableAPI(t); for (const [k, v] of Object.entries(data)) api.addColumn(k, v); App.openTable(t); return api; },
      jsl: code => { const r = JSL.run(code, log); return wrap(r.value); },
      stats: S, ...Object.fromEntries(Object.entries(analyses).map(([k, f]) => [k, withAxes(f)])),
      sleep: ms => new Promise(r => setTimeout(r, ms)),
    };
  }

  async function run(code, log) {
    touched.clear();
    const G = globals(log);
    const names = Object.keys(G);
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    let fn;
    try { fn = new AsyncFunction(...names, '"use strict";\n' + code); }
    catch (e) { throw new Error(`Syntax error: ${e.message}`); }
    const t0 = performance.now();
    try {
      const v = await fn(...names.map(n => G[n]));
      return { value: v, ms: performance.now() - t0 };
    } catch (e) {
      const m = /<anonymous>:(\d+):(\d+)/.exec(e.stack || '') || /anonymous[^\n]*?:(\d+):(\d+)/.exec(e.stack || '');
      const line = m ? +m[1] - 3 : null;
      throw new Error(`${e.message}${line && line > 0 ? ` (line ${line})` : ''}`);
    } finally {
      for (const t of touched) { if (App.tables.includes(t)) { t.emit(t._jsKind === 'structure' ? 'structure' : t._jsKind === 'rows' ? 'rows' : 'data'); } t._jsKind = undefined; }
    }
  }
  return { run, fmtVal, TableAPI, ColumnAPI, globals };
})();

const JS_EXAMPLES = {
  'Basics: read a table': `// Tables, columns and statistics
const dt = currentTable();             // the data table you used last
print(dt.name, dt.nrows, 'rows');
print('Columns:', dt.columnNames);

const h = dt.col('height');
print('mean', h.mean(), 'sd', h.sd(), 'min', h.min(), 'max', h.max());
print('sex counts', dt.col('sex').counts());
print('first 3 rows', dt.rows(3));`,
  'New column from a function': `const dt = currentTable();
// computed once from each row:
dt.addColumn('BMI', row => row.weight / row.height ** 2 * 703);
// or a live formula column (recalculates when data changes):
dt.addColumn('Teen', { type: 'character', formula: 'If(:age > 14, "Teen", "Child")' });
print('BMI mean', dt.col('BMI').mean());`,
  'Filter, select, exclude': `const dt = currentTable();
const tall = dt.filter(row => row.height > 60 && row.sex === 'M');
print(tall.length, 'tall boys at rows', tall.map(i => i + 1));
dt.select(tall);                        // highlight them everywhere
dt.exclude(row => row.weight > 150);    // leave outliers out of analyses
dt.subset(tall, 'Tall boys');           // copy them to a new table`,
  'Summary, sort, stack': `const dt = currentTable();
const s = dt.summary({ group: ['sex', 'age'], stats: { height: ['Mean', 'Std Dev'], weight: 'Max' }, name: 'Height by sex and age' });
print(s.toString());
dt.sort('height', true);                // tallest first
const st = dt.stack(['height', 'weight'], { label: 'Measure', data: 'Value' });
print(st.toString());`,
  'Run analyses': `const dt = currentTable();
distribution(dt, ['height', 'sex'], { normalQuantile: true, fitNormal: true });
fitYbyX(dt, 'weight', 'height', { fitLine: true, densityEllipse: 0.95 });
fitYbyX(dt, 'height', 'sex', { anova: true, boxPlots: true });
fitModel(dt, 'weight', ['height', 'sex', 'height*sex']);
graphBuilder(dt, { x: 'height', y: 'weight', overlay: 'sex',
  elements: ['points', { type: 'linefit', deg: 'Quadratic' }] });`,
  'Loop over many columns': `// Example for wide data: stats for every numeric column whose name matches a pattern
const dt = currentTable();
const out = [];
for (const name of dt.columnNames) {
  const c = dt.col(name);
  if (c.type !== 'numeric') continue;
  out.push({ column: name, n: c.count(), mean: c.mean(), sd: c.sd(), p95: c.quantile(0.95) });
}
newTable('Column stats', {
  Column: out.map(o => o.column), N: out.map(o => o.n), Mean: out.map(o => o.mean),
  'Std Dev': out.map(o => o.sd), P95: out.map(o => o.p95),
});`,
  'Mix with JSL': `// any JSL command works through jsl(...)
const dt = currentTable();
jsl('Current Data Table() << Select Where( :age > 15 )');
const st = dt.send('Stack( Columns( :height, :weight ), Source Label Column( "Label" ), Stacked Data Column( "Data" ) )');
print(st.toString());`,
};
