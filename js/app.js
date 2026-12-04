'use strict';
/* Application shell: menus, toolbar, dialogs for columns/rows, file I/O, home window. */

const App = {
  tables: [], reports: [], active: null,
  setActive(t) { this.active = t; status(t ? `Current data table: ${t.name}  (${t.nrows} rows, ${t.columns.length} columns)` : 'Ready'); },
  openTable(t) {
    this.tables.push(t);
    const v = new TableView(t);
    this.setActive(t);
    WM.refreshList();
    return v;
  },
  closeTable(t) {
    WM.wins.filter(w => w.table === t && w.kind !== 'table').forEach(w => w.close());
    const v = WM.wins.find(w => w.kind === 'table' && w.table === t); if (v && v.view) v.view.close();
    this.tables = this.tables.filter(x => x !== t);
    if (this.active === t) this.setActive(this.tables[this.tables.length - 1] || null);
    setTimeout(() => WM.refreshList(), 0);
  },
  scratch() { return this.active || this.tables[0] || new DataTable('Untitled'); },
  need(fn) {
    return () => {
      const t = this.active;
      if (!t) { UI.alert('Open a data table first (File ▸ Open, or File ▸ Sample Data).', 'No data table'); return; }
      fn(t);
    };
  },
  byLaunch(t, platform, spec, by) {
    if (!by || !by.length) return new Report(t, platform, spec);
    const ci = by[0];
    for (const l of t.levels(ci, t.analysisRows())) new Report(t, platform, { ...spec, by: { ci, level: String(l), label: `${t.columns[ci].name}=${l}` } });
  },
  launch(name, extra) { return this.need(t => Platforms[name].launch(t, extra)); },

  // ---------------- column dialogs ----------------
  modelingTypeMenu(t, ci) {
    const col = t.columns[ci];
    return ['continuous', 'ordinal', 'nominal'].map(mt => ({
      label: MT_LABEL[mt], checked: col.modelingType === mt, disabled: mt === 'continuous' && col.dataType !== 'numeric',
      action: () => { (t.selCols.has(ci) ? [...t.selCols] : [ci]).forEach(i => { if (mt !== 'continuous' || t.columns[i].dataType === 'numeric') t.columns[i].modelingType = mt; }); t.emit('structure'); },
    }));
  },
  columnMenu(t, ci) {
    return [
      { label: 'Column Info...', action: () => this.columnInfo(t, ci) },
      { label: 'Formula...', action: () => this.formulaEditor(t, ci) },
      { label: 'Recode...', action: () => this.recode(t, ci) },
      { label: 'Replace / Fill', submenu: this.fillMenu(t, ci) },
      { label: 'Modeling Type', submenu: this.modelingTypeMenu(t, ci) },
      '-',
      { label: 'Sort Ascending', action: () => this.sortBy(t, ci, 1) }, { label: 'Sort Descending', action: () => this.sortBy(t, ci, -1) },
      { label: 'Label / Unlabel (use as point labels)', checked: t.labelCol === ci, action: () => { t.labelCol = t.labelCol === ci ? null : ci; t.emit('rows'); } },
      { label: 'Color or Mark by Column', action: () => this.colorBy(t, ci) },
      '-',
      { label: 'Distribution', action: () => new Report(t, 'distribution', { y: t.selCols.size ? [...t.selCols] : [ci] }) },
      { label: 'Copy Columns', key: 'Ctrl+C', action: () => this.copyColumns(t, t.selCols.size ? [...t.selCols].sort((a, b) => a - b) : [ci]) },
      { label: 'Paste Into Columns', key: 'Ctrl+V', disabled: () => !this.colClip, action: () => this.pasteIntoColumns(t, t.selCols.size ? [...t.selCols].sort((a, b) => a - b) : [ci], '') },
      { label: 'Paste as New Columns', disabled: () => !this.colClip, action: () => this.pasteAsNewColumns(t, '', (t.selCols.size ? Math.max(...t.selCols) : ci) + 1) },
      { label: 'Duplicate Columns', action: () => this.duplicateColumns(t, t.selCols.size ? [...t.selCols].sort((a, b) => a - b) : [ci]) },
      '-',
      { label: 'Insert Columns', action: () => { t.addColumn({ name: 'Column', at: ci }); t.selCols.clear(); t.emit('structure'); } },
      { label: 'Delete Columns', action: () => this.deleteColumns(t, t.selCols.size ? [...t.selCols] : [ci]) },
    ];
  },
  // ---------------- undo ----------------
  undoStack: [],
  /** Remember the current values of cells (columns cis × rows) before changing them */
  pushUndo(t, label, cis, rows) {
    const cols = cis.map(ci => { const c = t.columns[ci]; return { name: c.name, ci, dataType: c.dataType, modelingType: c.modelingType, old: rows ? rows.map(r => c.values[r]) : c.values.slice() }; });
    this.undoStack.push({ t, label, rows, cols });
    if (this.undoStack.length > 20) this.undoStack.shift();
  },
  undo() {
    const u = this.undoStack.pop();
    if (!u) { status('Nothing to undo'); return; }
    const t = u.t;
    if (u.addCols) {
      const idx = u.addCols.map(nm => t.colIndex(nm)).filter(i => i >= 0);
      const del = new Set(idx), perm = t.columns.map((_, i) => (del.has(i) ? undefined : i - idx.filter(d => d < i).length));
      t.deleteColumns(idx);
      for (const r of this.reports) if (r.t === t) r.remapColumns(perm);
      if (u.trunc !== undefined && t.nrows > u.trunc) t.deleteRows(Array.from({ length: t.nrows - u.trunc }, (_, i) => u.trunc + i));
      t.emit('structure'); status(`Undid: ${u.label}`); return;
    }
    if (u.order) {
      // undo a row move: put rows back in their previous order
      t.reorderRows(u.order); t.emit('data'); status(`Undid: ${u.label}`); return;
    }
    for (const c of u.cols) {
      const ci = t.columns[c.ci] && t.columns[c.ci].name === c.name ? c.ci : t.colIndex(c.name);
      if (ci < 0) continue;
      const col = t.columns[ci];
      col.dataType = c.dataType; col.modelingType = c.modelingType;
      if (u.rows) u.rows.forEach((r, i) => { if (r < t.nrows) col.values[r] = c.old[i]; }); else col.values = c.old;
    }
    if (u.trunc !== undefined && t.nrows > u.trunc) t.deleteRows(Array.from({ length: t.nrows - u.trunc }, (_, i) => u.trunc + i));
    t.emit('data');
    status(`Undid: ${u.label}`);
  },
  // ---------------- replace / fill ----------------
  fillMenu(t, ci) {
    return [
      { label: 'Replace Values...', action: () => this.replaceDialog(t, ci) },
      { label: 'Fill Selected Cells with Value...', action: () => this.replaceDialog(t, ci, 'set') },
      { label: 'Fill to End of Table (from last selected row)', action: () => this.fillToEnd(t, ci) },
      { label: 'Fill Selected Rows with Sequence...', action: () => this.fillSequence(t, ci) },
    ];
  },
  targetRows(t) { return t.selCount ? t.selectedRows() : [...t.rows.keys()]; },
  replaceDialog(t, ci0, mode = 'set') {
    const sel = t.selCount;
    const cols0 = t.selCols.size ? [...t.selCols] : ci0 !== undefined && ci0 !== null ? [ci0] : [];
    const content = el(`<div class="form">
      <div class="frow"><span class="flabel">Columns</span>
        <div class="rp-cols">${t.columns.map((c, i) => `<label class="fchk"><input type="checkbox" value="${i}" ${cols0.includes(i) ? 'checked' : ''} ${c.formula ? 'disabled title="Formula column"' : ''}> ${typeIcon(c.modelingType)} ${esc(c.name)}${c.formula ? ' <span class="mut small">(formula)</span>' : ''}</label>`).join('')}</div></div>
      <label class="frow"><span class="flabel">Rows</span><select id="rp-rows"><option value="sel" ${sel ? 'selected' : ''} ${sel ? '' : 'disabled'}>Selected rows (${sel.toLocaleString()})</option><option value="all" ${sel ? '' : 'selected'}>All rows (${t.nrows.toLocaleString()})</option><option value="excl">Rows that are not excluded</option></select></label>
      <label class="frow"><span class="flabel">Action</span><select id="rp-mode">
        <option value="set" ${mode === 'set' ? 'selected' : ''}>Set every cell to a value</option>
        <option value="find" ${mode === 'find' ? 'selected' : ''}>Find and replace</option>
        <option value="calc" ${mode === 'calc' ? 'selected' : ''}>Calculate from current value (x)</option></select></label>
      <div class="rp-set"><label class="frow"><span class="flabel">New value (leave empty for missing)</span><input id="rp-val"></label></div>
      <div class="rp-find"><label class="frow"><span class="flabel">Find</span><input id="rp-find"></label><label class="frow"><span class="flabel">Replace with</span><input id="rp-with"></label>
        <label class="fchk"><input type="checkbox" id="rp-whole"> Match whole cell only</label><label class="fchk"><input type="checkbox" id="rp-case"> Match case</label>
        <label class="fchk"><input type="checkbox" id="rp-re"> Regular expression</label><div class="small mut rp-count"></div></div>
      <div class="rp-calc"><label class="frow"><span class="flabel">Expression using x (the current value), e.g. x / 1000, Round(x, 2), If(x &lt; 0, 0, x), x + :Offset</span><input id="rp-expr" value="x"></label></div>
    </div>`);
    const show = () => { const m = $('#rp-mode', content).value; $('.rp-set', content).hidden = m !== 'set'; $('.rp-find', content).hidden = m !== 'find'; $('.rp-calc', content).hidden = m !== 'calc'; };
    $('#rp-mode', content).addEventListener('change', show); show();
    return UI.dialog({
      title: 'Replace Values', width: 500, content,
      buttons: [{ label: 'Select Matching Rows', onClick: b => { const o = this.readReplace(b); if (!o) return false; const rows = this.matchRows(t, o); t.select(rows); $('.rp-count', b).textContent = `${rows.length.toLocaleString()} matching row(s) selected.`; return false; } },
        { label: 'Replace', primary: true, onClick: b => { const o = this.readReplace(b); if (!o) return false; return this.applyReplace(t, o) ? true : false; } },
        { label: 'Cancel', value: null }],
    });
  },
  readReplace(b) {
    const cols = $$('.rp-cols input:checked', b).map(i => +i.value);
    if (!cols.length) { UI.alert('Tick at least one column.'); return null; }
    return { cols, rows: $('#rp-rows', b).value, mode: $('#rp-mode', b).value, val: $('#rp-val', b).value, find: $('#rp-find', b).value, rep: $('#rp-with', b).value,
      whole: $('#rp-whole', b).checked, matchCase: $('#rp-case', b).checked, re: $('#rp-re', b).checked, expr: $('#rp-expr', b).value };
  },
  rowSet(t, which) { return which === 'sel' ? t.selectedRows() : which === 'excl' ? t.analysisRows() : [...t.rows.keys()]; },
  finder(o) {
    if (o.re) { const rx = new RegExp(o.whole ? `^(?:${o.find})$` : o.find, o.matchCase ? 'g' : 'gi'); return { test: s => { rx.lastIndex = 0; return rx.test(s); }, replace: s => s.replace(rx, o.rep) }; }
    const f = o.matchCase ? o.find : o.find.toLowerCase();
    if (o.whole) return { test: s => (o.matchCase ? s : s.toLowerCase()) === f, replace: () => o.rep };
    const rx = new RegExp(o.find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), o.matchCase ? 'g' : 'gi');
    return { test: s => (o.matchCase ? s : s.toLowerCase()).includes(f), replace: s => s.replace(rx, () => o.rep) };
  },
  matchRows(t, o) {
    const rows = this.rowSet(t, o.rows);
    if (o.mode !== 'find' || o.find === '') return rows;
    let F; try { F = this.finder(o); } catch (e) { UI.alert('Invalid regular expression: ' + esc(e.message)); return []; }
    return rows.filter(r => o.cols.some(ci => { const v = t.columns[ci].values[r]; return !DataTable.isMissing(v) && F.test(String(v)); }));
  },
  applyReplace(t, o) {
    const rows = this.rowSet(t, o.rows);
    if (!rows.length) { UI.alert('No rows to change.'); return false; }
    let F, X;
    try {
      if (o.mode === 'find') { if (o.find === '') { UI.alert('Enter the text to find.'); return false; } F = this.finder(o); }
      if (o.mode === 'calc') { X = Formula.compileX(t, o.expr); X(t.columns[o.cols[0]].values[rows[0]], rows[0]); }
    } catch (e) { UI.alert(`Problem with ${o.mode === 'calc' ? 'the expression' : 'the search text'}: ${esc(e.message)}`); return false; }
    let n = 0;
    const plan = [];
    for (const ci of o.cols) {
      const col = t.columns[ci];
      const newVals = new Array(rows.length);
      let changed = false, needText = false;
      rows.forEach((r, i) => {
        const v = col.values[r]; let nv = v;
        if (o.mode === 'set') nv = o.val;
        else if (o.mode === 'find') { if (!DataTable.isMissing(v) && F.test(String(v))) nv = F.replace(String(v)); }
        else { let x = X(v, r); if (typeof x === 'boolean') x = +x; nv = x === undefined || x === null || (typeof x === 'number' && !isFinite(x)) ? '' : x; }
        if (nv !== v) { changed = true; n++; }
        if (col.dataType === 'numeric' && typeof nv === 'string' && nv.trim() !== '' && isNaN(Number(nv.replace(/,/g, '')))) needText = true;
        newVals[i] = nv;
      });
      if (changed) plan.push({ ci, newVals, needText });
    }
    if (n) this.pushUndo(t, 'Replace values', plan.map(x => x.ci), plan.some(x => x.needText) || rows.length === t.nrows ? null : rows);
    for (const { ci, newVals, needText } of plan) {
      const col = t.columns[ci];
      if (needText) t.setDataType(ci, 'character');
      rows.forEach((r, i) => { col.values[r] = t.parseValue(col, newVals[i]); });
    }
    if (!n) { status('No cells matched; nothing changed.'); UI.alert('No cells matched, so nothing was changed.'); return false; }
    t.emit('data');
    status(`Replaced ${n.toLocaleString()} cell(s) in ${o.cols.length} column(s). Edit ▸ Undo (Ctrl+Z) reverts it.`);
    return true;
  },
  fillToEnd(t, ci) {
    const sel = t.selectedRows(); const col = t.columns[ci];
    if (col.formula) return UI.alert('This is a formula column.');
    const from = sel.length ? sel[sel.length - 1] : 0;
    const v = col.values[from];
    const rows = []; for (let r = from + 1; r < t.nrows; r++) rows.push(r);
    if (!rows.length) return;
    this.pushUndo(t, 'Fill to end', [ci], rows);
    rows.forEach(r => { col.values[r] = v; });
    t.emit('data'); status(`Filled ${rows.length.toLocaleString()} cell(s) of ${col.name} with ${fmt(v)}`);
  },
  fillSequence(t, ci) {
    const col = t.columns[ci];
    if (col.formula) return UI.alert('This is a formula column.');
    return UI.prompt('Fill with Sequence', [{ key: 'start', label: 'Start', type: 'number', value: 1 }, { key: 'step', label: 'Step', type: 'number', value: 1 }, { key: 'rep', label: 'Repeat each value (times)', type: 'number', value: 1 }]).then(v => {
      if (!v) return; const rows = this.targetRows(t);
      this.pushUndo(t, 'Fill sequence', [ci], rows);
      if (col.dataType !== 'numeric') t.setDataType(ci, 'numeric');
      const rep = Math.max(1, Math.round(v.rep || 1));
      rows.forEach((r, i) => { col.values[r] = (v.start || 0) + Math.floor(i / rep) * (v.step || 0); });
      t.emit('data');
    });
  },
  sortBy(t, ci, dir) {
    const col = t.columns[ci];
    const order = [...t.rows.keys()].sort((a, b) => {
      const x = col.values[a], y = col.values[b];
      if (DataTable.isMissing(x) || DataTable.isMissing(y)) return DataTable.isMissing(x) - DataTable.isMissing(y);
      return (typeof x === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * dir || a - b;
    });
    t.rows = order.map(i => t.rows[i]); for (const c of t.columns) c.values = order.map(i => c.values[i]);
    t.emit('data');
  },
  deleteColumns(t, cis) {
    if (!cis.length) return;
    UI.confirm(`Delete ${cis.length} column(s): <b>${cis.map(i => esc(t.columns[i].name)).join(', ')}</b>?`).then(ok => {
      if (!ok) return;
      WM.wins.filter(w => w.report && w.table === t).forEach(w => w.close());
      t.deleteColumns(cis); t.emit('structure');
    });
  },
  columnInfo(t, ci) {
    const c = t.columns[ci];
    const fields = [
      { key: 'name', label: 'Column Name', type: 'text', value: c.name },
      { key: 'dataType', label: 'Data Type', type: 'select', options: [['numeric', 'Numeric'], ['character', 'Character']], value: c.dataType },
      { key: 'modelingType', label: 'Modeling Type', type: 'select', options: [['continuous', 'Continuous'], ['ordinal', 'Ordinal'], ['nominal', 'Nominal']], value: c.modelingType },
      { key: 'formula', label: 'Formula (optional)', type: 'textarea', rows: 2, value: c.formula || '' },
      { key: 'order', label: 'Value Ordering (comma separated, optional)', type: 'text', value: (c.levelOrder || []).join(', ') },
      { key: 'width', label: 'Display width (px)', type: 'number', value: c.width || 96 },
    ];
    UI.prompt(`${c.name} — Column Info`, fields, { width: 460 }).then(v => {
      if (!v) return;
      const nm = v.name.trim();
      if (nm && nm !== c.name) { if (t.columns.some((x, i) => i !== ci && x.name === nm)) return UI.alert('A column with that name already exists.'); this.renameRefs(t, c.name, nm); c.name = nm; }
      t.setDataType(ci, v.dataType);
      c.modelingType = v.dataType === 'character' && v.modelingType === 'continuous' ? 'nominal' : v.modelingType;
      c.formula = v.formula.trim() || null;
      c.levelOrder = v.order.trim() ? v.order.split(',').map(s => s.trim()).filter(Boolean) : undefined;
      if (v.width > 20) c.width = v.width;
      t.emit('structure');
    });
  },
  renameRefs(t, oldN, newN) {
    for (const col of t.columns) if (col.formula) col.formula = col.formula.split(`:"${oldN}"`).join(`:"${newN}"`).replace(new RegExp(`:${oldN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w])`, 'g'), `:"${newN}"`);
  },
  newColumn(t, preset = {}) {
    const fields = [
      { key: 'name', label: 'Column Name', type: 'text', value: preset.name || t.uniqueName('Column ' + (t.columns.length + 1)) },
      { key: 'dataType', label: 'Data Type', type: 'select', options: [['numeric', 'Numeric'], ['character', 'Character']], value: 'numeric' },
      { key: 'modelingType', label: 'Modeling Type', type: 'select', options: [['continuous', 'Continuous'], ['ordinal', 'Ordinal'], ['nominal', 'Nominal']], value: 'continuous' },
      { key: 'init', label: 'Initialize Data', type: 'select', options: [['missing', 'Missing / Empty'], ['seq', 'Sequence Data (1, 2, 3 …)'], ['normal', 'Random: Normal(0,1)'], ['uniform', 'Random: Uniform(0,1)'], ['const', 'Constant (value below)'], ['formula', 'Formula (below)']], value: preset.formula ? 'formula' : 'missing' },
      { key: 'val', label: 'Constant value', type: 'text', value: '' },
      { key: 'formula', label: 'Formula, e.g.  :weight / (:height * :height) * 703', type: 'textarea', rows: 2, value: preset.formula || '' },
      { key: 'count', label: 'Number of columns to add', type: 'number', value: 1 },
    ];
    return UI.prompt('New Column', fields, { width: 480 }).then(v => {
      if (!v) return;
      const k = Math.max(1, Math.min(50, Math.round(v.count || 1)));
      for (let q = 0; q < k; q++) {
        const n = t.nrows; let values;
        if (v.init === 'seq') values = Array.from({ length: n }, (_, i) => v.dataType === 'numeric' ? i + 1 : String(i + 1));
        else if (v.init === 'normal') { const R = rng(Date.now() + q); values = Array.from({ length: n }, () => R.normal()); }
        else if (v.init === 'uniform') values = Array.from({ length: n }, () => Math.random());
        else if (v.init === 'const') values = Array.from({ length: n }, () => v.dataType === 'numeric' ? Number(v.val) : v.val);
        const formula = v.init === 'formula' && v.formula.trim() ? v.formula.trim() : null;
        const dt = (v.init === 'normal' || v.init === 'uniform') ? 'numeric' : v.dataType;
        t.addColumn({ name: k > 1 ? `${v.name} ${q + 1}` : v.name, dataType: dt, modelingType: dt === 'character' && v.modelingType === 'continuous' ? 'nominal' : v.modelingType, values, formula });
      }
      if (!t.nrows) t.addRows(20);
      t.emit('structure');
      const last = t.columns[t.columns.length - 1];
      if (last.formulaError) UI.alert(`Formula error: ${esc(last.formulaError)}`);
    });
  },
  formulaEditor(t, ci) {
    const c = t.columns[ci];
    const fnList = ['If( cond, then, else )', 'Log( x )', 'Log10( x )', 'Exp( x )', 'Sqrt( x )', 'Abs( x )', 'Round( x, d )', 'Floor( x )', 'Ceiling( x )', 'Power( x, p )', 'Modulo( a, b )', 'Row()', 'NRow()', 'Mean( a, b, … )', 'Sum( a, b, … )', 'Min( a, b, … )', 'Max( a, b, … )', 'IsMissing( x )', 'RandomNormal( mean, sd )', 'RandomUniform( a, b )', 'RandomInteger( a, b )', 'ColMean( :col )', 'ColStdDev( :col )', 'ColSum( :col )', 'ColMin( :col )', 'ColMax( :col )', 'ColMedian( :col )', 'Lag( :col, k )', 'Concat( a, b )', 'Uppercase( s )', 'Lowercase( s )', 'Length( s )', 'Substr( s, start, n )', 'Contains( s, x )', 'Num( s )', 'Char( x )'];
    const content = el(`<div class="fed">
      <div class="fed-top"><div class="fed-cols"><div class="lh">Columns</div><ul>${t.columns.map(x => `<li data-n="${esc(x.name)}">${typeIcon(x.modelingType)}${esc(x.name)}</li>`).join('')}</ul></div>
      <div class="fed-fns"><div class="lh">Functions</div><ul>${fnList.map(f => `<li data-f="${esc(f.replace(/\s*\(.*$/, '('))}">${esc(f)}</li>`).join('')}</ul></div></div>
      <div class="lh">Formula for <b>${esc(c.name)}</b></div>
      <textarea class="fed-text" rows="3" spellcheck="false">${esc(c.formula || '')}</textarea>
      <div class="fed-ops">${['+', '-', '*', '/', '^', '(', ')', '==', '!=', '<', '>', '&', '|'].map(o => `<button class="btn sm" data-op="${esc(o)}">${esc(o)}</button>`).join('')}</div>
      <div class="fed-prev small"></div></div>`);
    const ta = $('.fed-text', content), prev = $('.fed-prev', content);
    const ins = s => { const a = ta.selectionStart, b = ta.selectionEnd; ta.value = ta.value.slice(0, a) + s + ta.value.slice(b); ta.focus(); ta.selectionStart = ta.selectionEnd = a + s.length; upd(); };
    const upd = () => {
      if (!ta.value.trim()) { prev.innerHTML = '<span class="mut">Enter a formula. Reference columns as :name or :"name with spaces".</span>'; return; }
      try { const f = Formula.compile(t, ta.value); const v = []; for (let r = 0; r < Math.min(5, t.nrows); r++) v.push(fmt(f(r))); prev.innerHTML = `Preview (first rows): <b>${v.map(esc).join(', ')}</b>`; }
      catch (e) { prev.innerHTML = `<span class="psig">${esc(e.message)}</span>`; }
    };
    content.addEventListener('click', e => {
      const li = e.target.closest('li');
      if (li && li.dataset.n) ins(/^[A-Za-z_]\w*$/.test(li.dataset.n) ? `:${li.dataset.n}` : `:"${li.dataset.n}"`);
      else if (li && li.dataset.f) ins(li.dataset.f);
      const op = e.target.closest('[data-op]'); if (op) ins(` ${op.dataset.op} `);
    });
    ta.addEventListener('input', upd); upd();
    UI.dialog({ title: 'Formula Editor', content, width: 620, buttons: [{ label: 'OK', primary: true, onClick: () => ta.value }, { label: 'Clear Formula', value: '' }, { label: 'Cancel', value: null }] }).then(v => {
      if (v === null) return;
      c.formula = v.trim() || null;
      if (c.formula && c.dataType === 'character') {
        try { const f = Formula.compile(t, c.formula); if (typeof f(0) === 'number') { c.dataType = 'numeric'; c.modelingType = 'continuous'; } } catch (e) { /* ignore */ }
      }
      t.emit('structure');
      if (c.formulaError) UI.alert(`Formula error: ${esc(c.formulaError)}`);
    });
  },
  recode(t, ci) {
    const c = t.columns[ci]; const lv = t.levels(ci).slice(0, 80);
    const content = el(`<div><div class="small mut">Edit the New Value for each level. Values left unchanged are kept.</div><table class="rt recode"><thead><tr><th class="l">Old Value</th><th class="l">New Value</th></tr></thead><tbody>${lv.map((l, i) => `<tr><td>${esc(String(l))}</td><td><input data-i="${i}" value="${esc(String(l))}"></td></tr>`).join('')}</tbody></table>
      <label class="fchk"><input type="checkbox" class="rc-new" checked> Create new column (otherwise replace in place)</label></div>`);
    UI.dialog({ title: `Recode ${c.name}`, content, width: 440, buttons: [{ label: 'Recode', primary: true, onClick: b => ({ map: new Map(lv.map((l, i) => [String(l), $(`input[data-i="${i}"]`, b).value])), newCol: $('.rc-new', b).checked }) }, { label: 'Cancel', value: null }] }).then(v => {
      if (!v) return;
      const outVals = c.values.map(x => DataTable.isMissing(x) ? x : (v.map.has(String(x)) ? v.map.get(String(x)) : x));
      const allNum = outVals.every(x => DataTable.isMissing(x) || (String(x).trim() !== '' && !isNaN(Number(x))));
      const dt = allNum && c.dataType === 'numeric' ? 'numeric' : 'character';
      const vals = outVals.map(x => dt === 'numeric' ? (DataTable.isMissing(x) ? NaN : Number(x)) : (DataTable.isMissing(x) ? '' : String(x)));
      if (v.newCol) t.addColumn({ name: c.name + ' 2', dataType: dt, modelingType: dt === 'character' ? (c.modelingType === 'continuous' ? 'nominal' : c.modelingType) : c.modelingType, values: vals });
      else { c.dataType = dt; c.values = vals; if (dt === 'character' && c.modelingType === 'continuous') c.modelingType = 'nominal'; }
      t.emit('structure');
    });
  },
  colorBy(t, ci) {
    const c = t.columns[ci];
    if (t.isCat(ci)) { const lv = t.levels(ci).map(String); t.rows.forEach((r, i) => { const k = lv.indexOf(String(c.values[i])); r.color = k >= 0 ? PALETTE[k % PALETTE.length] : null; }); }
    else {
      const v = c.values.filter(isNum), lo = S.min(v), hi = S.max(v);
      t.rows.forEach((r, i) => { const x = c.values[i]; if (!isNum(x)) { r.color = null; return; } const f = (x - lo) / (hi - lo || 1); r.color = `hsl(${220 - f * 220},75%,45%)`; });
    }
    t.emit('rows'); status(`Rows colored by ${c.name}`);
  },

  // ---------------- rows ----------------
  rowsMenu(t) {
    const sel = () => t.selectedRows();
    const flag = (k, val) => () => { const s = sel(); if (!s.length) return UI.alert('Select rows first.'); const on = val !== undefined ? val : !s.every(r => t.rows[r][k]); s.forEach(r => t.rows[r][k] = on); t.emit('rows'); };
    return [
      { label: 'Exclude/Unexclude', key: 'Ctrl+E', action: flag('exc') },
      { label: 'Hide/Unhide', key: 'Ctrl+H', action: flag('hid') },
      { label: 'Label/Unlabel', action: flag('lab') },
      { label: 'Colors', submenu: [...PALETTE.slice(0, 10).map((c, i) => ({ label: ['Blue', 'Red', 'Green', 'Orange', 'Purple', 'Teal', 'Pink', 'Olive', 'Brown', 'Slate'][i], action: () => { sel().forEach(r => t.rows[r].color = c); t.emit('rows'); } })), '-', { label: 'No Color', action: () => { sel().forEach(r => t.rows[r].color = null); t.emit('rows'); } }] },
      '-',
      { label: 'Select All Rows', key: 'Ctrl+A', action: () => t.select([...t.rows.keys()]) },
      { label: 'Invert Row Selection', action: () => t.select([...t.rows.keys()], 'toggle') },
      { label: 'Clear Row Selection', action: () => t.select([], 'replace') },
      { label: 'Row Selection', submenu: [
        { label: 'Select Where...', action: () => this.selectWhere(t) },
        { label: 'Select Excluded', action: () => t.select([...t.rows.keys()].filter(r => t.rows[r].exc)) },
        { label: 'Select Hidden', action: () => t.select([...t.rows.keys()].filter(r => t.rows[r].hid)) },
        { label: 'Select Matching Cells (selected columns)', action: () => { const cs = [...t.selCols]; const s = sel(); if (!cs.length || !s.length) return UI.alert('Select a column and some rows first.'); const keys = new Set(s.map(r => cs.map(c => String(t.columns[c].values[r])).join('|'))); t.select([...t.rows.keys()].filter(r => keys.has(cs.map(c => String(t.columns[c].values[r])).join('|')))); } },
        { label: 'Select Duplicate Rows', action: () => { const seen = new Set(), d = []; t.rows.forEach((_, r) => { const k = t.columns.map(c => String(c.values[r])).join('|'); if (seen.has(k)) d.push(r); else seen.add(k); }); t.select(d); } },
        { label: 'Select Randomly...', action: () => UI.prompt('Select Randomly', [{ key: 'p', label: 'Sampling rate (0-1) or count', type: 'number', value: 0.1 }]).then(v => { if (!v) return; const n = t.nrows, k = v.p < 1 ? Math.round(n * v.p) : Math.round(v.p); const idx = [...t.rows.keys()].sort(() => Math.random() - 0.5).slice(0, k); t.select(idx); }) },
      ] },
      '-',
      { label: 'Clear Row States', action: () => { t.rows.forEach(r => Object.assign(r, { sel: false, exc: false, hid: false, lab: false, color: null })); t.emit('rows'); } },
      { label: 'Color or Mark by Column...', action: () => UI.prompt('Color or Mark by Column', [{ key: 'c', label: 'Column', type: 'select', options: t.columns.map((c, i) => [i, c.name]) }]).then(v => v && this.colorBy(t, +v.c)) },
      '-',
      { label: 'Move Rows', submenu: [
        { label: 'Move Selected Rows to Top', action: () => { const s = sel(); if (!s.length) return UI.alert('Select rows first.'); this.moveRows(t, s, 0); } },
        { label: 'Move Selected Rows to Bottom', action: () => { const s = sel(); if (!s.length) return UI.alert('Select rows first.'); this.moveRows(t, s, t.nrows); } },
        { label: 'Reverse Row Order', action: () => this.applyRowOrder(t, [...t.rows.keys()].reverse(), 'Reverse row order') },
      ] },
      { label: 'Add Rows...', action: () => UI.prompt('Add Rows', [{ key: 'n', label: 'How many rows to add', type: 'number', value: 10 }, { key: 'where', label: 'Where', type: 'select', options: [['end', 'At end'], ['start', 'At start'], ['after', 'After first selected row']], value: 'end' }]).then(v => { if (!v || !(v.n > 0)) return; const s = sel(); const at = v.where === 'start' ? 0 : v.where === 'after' && s.length ? s[0] + 1 : undefined; t.addRows(Math.round(v.n), at); t.emit('data'); }) },
      { label: 'Delete Rows', action: () => { const s = sel(); if (!s.length) return UI.alert('Select rows to delete.'); UI.confirm(`Delete ${s.length} selected row(s)?`).then(ok => { if (ok) { t.deleteRows(s); t.emit('data'); } }); } },
    ];
  },
  selectWhere(t) {
    return UI.prompt('Select Where', [
      { key: 'c', label: 'Column', type: 'select', options: t.columns.map((c, i) => [i, c.name]) },
      { key: 'op', label: 'Condition', type: 'select', options: ['equals', 'does not equal', 'is greater than', 'is greater than or equal to', 'is less than', 'is less than or equal to', 'contains', 'does not contain', 'starts with', 'is missing', 'is not missing'], value: 'equals' },
      { key: 'v', label: 'Value', type: 'text', value: '' },
      { key: 'mode', label: 'Action', type: 'select', options: [['replace', 'Select rows (replace)'], ['extend', 'Extend current selection'], ['restrict', 'Restrict current selection']], value: 'replace' },
    ]).then(o => {
      if (!o) return;
      const col = t.columns[+o.c], num = col.dataType === 'numeric', target = num ? Number(o.v) : String(o.v);
      const test = x => {
        const miss = DataTable.isMissing(x);
        switch (o.op) {
          case 'is missing': return miss; case 'is not missing': return !miss;
          case 'contains': return String(x).toLowerCase().includes(String(o.v).toLowerCase());
          case 'does not contain': return !String(x).toLowerCase().includes(String(o.v).toLowerCase());
          case 'starts with': return String(x).toLowerCase().startsWith(String(o.v).toLowerCase());
        }
        if (miss) return false;
        const a = num ? x : String(x), b = target;
        const cmp = num ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true });
        return { equals: cmp === 0, 'does not equal': cmp !== 0, 'is greater than': cmp > 0, 'is greater than or equal to': cmp >= 0, 'is less than': cmp < 0, 'is less than or equal to': cmp <= 0 }[o.op];
      };
      let rows = [...t.rows.keys()].filter(r => test(col.values[r]));
      if (o.mode === 'restrict') rows = rows.filter(r => t.rows[r].sel);
      t.select(rows, o.mode === 'extend' ? 'extend' : 'replace');
      status(`${rows.length} rows matched`);
    });
  },

  // ---------------- files ----------------
  openFiles(files) {
    for (const f of files) {
      const rd = new FileReader();
      if (/\.(xlsx|xlsm)$/i.test(f.name) && f.size > 8 * 1024 * 1024) { this.openExcelStream(f); continue; }
      if (/\.jmp$/i.test(f.name)) { UI.alert(`<b>${esc(f.name)}</b> is a JMP binary data file, which a web browser cannot read.<br><br>In JMP, open it and choose <b>File ▸ Save As</b> (or <b>File ▸ Export</b>) and save as <b>CSV</b>. Then open the CSV here. Scripts that use <code>Current Data Table()</code> or <code>Data Table("${esc(f.name.replace(/\.jmp$/i, ''))}")</code> will work on it.`, 'Cannot open .jmp file'); continue; }
      rd.onload = () => {
        try {
          if (/\.(jsl|js|mjs)$/i.test(f.name)) { ScriptWin.open(f.name, rd.result); return; }
          if (/\.(xlsx|xlsm|xls|xlsb|ods)$/i.test(f.name)) {
            try { this.openExcel(f.name, rd.result); }
            catch (e) { if (/\.(xlsx|xlsm)$/i.test(f.name) && typeof fflate !== 'undefined') { console.warn(e); this.openExcelStream(f); } else throw e; }
            return;
          }
          const name = f.name.replace(/\.(csv|tsv|txt|json)$/i, '');
          if (/\.json$/i.test(f.name)) {
            const o = JSON.parse(rd.result);
            const list = o.tables ? o.tables : [o];
            list.forEach(x => this.openTable(DataTable.fromJSON(x)));
          } else this.openTable(DataTable.fromCSV(rd.result, name));
        } catch (e) { UI.alert(`Could not open ${esc(f.name)}: ${esc(e.message)}`); }
      };
      if (/\.(xlsx|xlsm|xls|xlsb|ods)$/i.test(f.name)) rd.readAsArrayBuffer(f); else rd.readAsText(f);
    }
  },
  /** Excel workbook: every non-empty sheet opens as a data table */
  openExcel(fileName, buf) {
    if (!Excel.ready()) return UI.alert('The Excel reader could not be loaded (it needs an internet connection the first time). Save the sheet as CSV and open that instead.', 'Excel reader unavailable');
    const tables = Excel.readWorkbook(buf, fileName);
    if (!tables.length) return UI.alert(`${esc(fileName)} has no data.`);
    tables.forEach(t => this.openTable(t));
    const nf = tables.reduce((a, t) => a + (t.formulaCount || 0), 0);
    status(`Opened ${fileName}: ${tables.length} sheet(s)${nf ? `, ${nf} formula column(s)` : ''}`);
    const notes = tables.map(t => t.notes).filter(Boolean);
    if (notes.length) UI.alert(`Some Excel formulas could not be translated, so those columns contain values only:<br><br><span class="small">${esc(notes.join(' '))}</span>`, 'Excel formulas');
  },
  /** Large .xlsx: stream-parse with a progress indicator */
  async openExcelStream(f) {
    const prog = el(`<div class="progress"><div class="pg-t">Reading <b>${esc(f.name)}</b> (${(f.size / 1048576).toFixed(0)} MB)…</div><div class="pg-bar"><i></i></div><div class="pg-s small mut">Unzipping and reading cells</div></div>`);
    document.body.appendChild(prog);
    const bar = $('.pg-bar i', prog), sub = $('.pg-s', prog);
    const t0 = performance.now();
    try {
      const sheets = await XlsxStream.read(f, x => { bar.style.width = (x * 100).toFixed(1) + '%'; status(`Reading ${f.name}: ${(x * 100).toFixed(0)}%`); });
      sub.textContent = 'Building data table…'; await new Promise(r => setTimeout(r, 0));
      const base = f.name.replace(/\.[^.]+$/, '');
      const nonEmpty = sheets.filter(s => s.store.maxCol >= 0);
      if (!nonEmpty.length) throw new Error('The workbook has no data.');
      const tables = nonEmpty.map(s => { const t = XlsxStream.toTable(s, nonEmpty.length === 1 ? base : `${base} - ${s.name}`); t.sourceFile = base; t.sheetName = s.name; return t; });
      prog.remove();
      tables.forEach(t => this.openTable(t));
      status(`Opened ${f.name}: ${tables.map(t => `${t.nrows.toLocaleString()} rows × ${t.columns.length} cols`).join('; ')} in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
      const notes = tables.map(t => t.notes).filter(Boolean);
      if (notes.length) UI.alert(`Some Excel formulas could not be translated, so those columns contain values only:<br><br><span class="small">${esc(notes.join(' '))}</span>`, 'Excel formulas');
    } catch (e) {
      prog.remove(); console.error(e);
      UI.alert(`Could not open ${esc(f.name)}: ${esc(e.message)}<br><br><span class="small mut">If this keeps happening, save the sheet as CSV in Excel and open the CSV.</span>`);
    }
  },
  saveExcel(t) {
    const cells = t.nrows * t.columns.length;
    if (cells > 40e6 || t.nrows > 1048575) {
      return UI.dialog({ title: 'Large table', content: `<div class="msg">This table has ${t.nrows.toLocaleString()} rows × ${t.columns.length} columns. ${t.nrows > 1048575 ? 'That is more rows than an Excel sheet can hold (1,048,576).' : 'Writing it as .xlsx in the browser may run out of memory.'}<br><br>Save as CSV instead? CSV opens in Excel and JMP and is much faster for large data.</div>`,
        buttons: [{ label: 'Save as CSV', primary: true, value: 'csv' }, ...(t.nrows <= 1048575 ? [{ label: 'Try .xlsx anyway', value: 'xlsx' }] : []), { label: 'Cancel', value: null }] })
        .then(v => { if (v === 'csv') this.saveCSV(t); else if (v === 'xlsx') this.trySaveExcel([t], `${t.name}.xlsx`); });
    }
    this.trySaveExcel([t], `${t.name}.xlsx`);
  },
  trySaveExcel(tables, name) {
    try { Excel.save(tables, name); }
    catch (e) { console.error(e); UI.alert(`Could not write ${esc(name)} (${esc(e.message)}). The table is probably too large for an .xlsx written in the browser; use Save As CSV instead.`); }
  },
  saveCSV(t) { download(`${t.name}.csv`, t.nrows > 100000 ? t.toCSVBlob() : t.toCSV(), 'text/csv'); },
  saveProject() {
    if (!this.tables.length) return UI.alert('Nothing to save.');
    download('project.statlab.json', JSON.stringify({ app: 'StatLab Explorer', version: 1, tables: this.tables.map(t => t.toJSON()) }), 'application/json');
  },
  async exportReport() {
    const w = WM.active; if (!w || !w.report) return UI.alert('Activate a report window first.');
    let css = '';
    try { css = await (await fetch('css/app.css')).text(); } catch (e) { css = ''; }
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(w.title)}</title><style>${css}\nbody{overflow:auto;height:auto;background:#fff}.report{padding:12px}</style></head><body><div class="report">${w.body.innerHTML}</div></body></html>`;
    download(`${w.title.replace(/[^\w\- ]+/g, '_')}.html`, html, 'text/html');
  },
  async pasteTable() {
    try {
      const txt = await navigator.clipboard.readText();
      if (!txt.trim()) return UI.alert('Clipboard is empty.');
      this.openTable(DataTable.fromCSV(txt, 'Pasted Data'));
    } catch (e) {
      UI.prompt('New Table from Text', [{ key: 'txt', label: 'Paste tab/comma separated data with a header row', type: 'textarea', rows: 10, value: '' }], { width: 560 }).then(v => v && v.txt.trim() && this.openTable(DataTable.fromCSV(v.txt, 'Pasted Data')));
    }
  },
  copyRows(t) {
    const rows = t.selCount ? t.selectedRows() : [...t.rows.keys()];
    const cols = t.selCols.size ? [...t.selCols].sort((a, b) => a - b) : [...t.columns.keys()];
    const txt = [cols.map(c => t.columns[c].name).join('\t'), ...rows.map(r => cols.map(c => { const v = t.columns[c].values[r]; return DataTable.isMissing(v) ? '' : v; }).join('\t'))].join('\n');
    navigator.clipboard?.writeText(txt).then(() => status(`Copied ${rows.length} rows × ${cols.length} columns`), () => UI.alert('Clipboard not available.'));
  },
  newTable() {
    const t = new DataTable(`Untitled ${DataTable._n + 1}`);
    t.addColumn({ name: 'Column 1' }); t.addRows(20);
    this.openTable(t);
  },
  openSample(name) { this.openTable(Samples.get(name)); },

  // ---------------- menus ----------------
  tableMenu(t) {
    return [
      { label: 'Row Height...', action: () => UI.prompt('Row Height', [{ key: 'h', label: 'Row height in pixels (16–240; default 22). Taller rows wrap long text.', type: 'number', value: t.rowHeight || 22 }]).then(v => { if (v && v.h > 0) { const w = WM.wins.find(x => x.kind === 'table' && x.table === t); if (w && w.view) w.view.setRowHeight(v.h); } }) },
      { label: 'Rename Table...', action: () => UI.prompt('Rename Table', [{ key: 'n', label: 'Name', type: 'text', value: t.name }]).then(v => { if (v && v.n.trim()) { t.name = v.n.trim(); t.emit('structure'); WM.refreshList(); } }) },
      { label: 'Copy Table', action: () => this.openTable(t.clone(t.name + ' Copy')) },
      { label: 'Save As Excel (.xlsx)', action: () => this.saveExcel(t) },
      { label: 'Save As CSV', action: () => this.saveCSV(t) },
      '-', { label: 'Distribution of All Columns', action: () => new Report(t, 'distribution', { y: [...t.columns.keys()] }) },
      { label: 'Columns Viewer', action: () => new Report(t, 'colviewer', { y: [...t.columns.keys()] }) },
    ];
  },
  menus() {
    const N = fn => this.need(fn);
    return [
      { label: 'File', items: [
        { label: 'New Data Table', key: 'Ctrl+N', action: () => this.newTable() },
        { label: 'Open...', key: 'Ctrl+O', action: () => $('#fileinput').click() },
        { label: 'New Script (JSL)', key: 'Ctrl+T', action: () => ScriptWin.open() },
        { label: 'New JavaScript Script', action: () => ScriptWin.open('Untitled.js', '', 'js') },
        { label: 'Sample Data', submenu: Samples.names.map(n => ({ label: n, action: () => this.openSample(n) })) },
        { label: 'New Table from Clipboard', action: () => this.pasteTable() },
        '-',
        { label: 'Save As Excel (.xlsx)...', key: 'Ctrl+S', action: N(t => this.saveExcel(t)) },
        { label: 'Save As CSV...', action: N(t => this.saveCSV(t)) },
        { label: 'Save All Tables as Excel Workbook...', action: () => this.tables.length ? this.trySaveExcel(this.tables, 'StatLab Tables.xlsx') : UI.alert('No data tables are open.') },
        { label: 'Save Project (all tables)...', action: () => this.saveProject() },
        { label: 'Export Report as HTML', action: () => this.exportReport() },
        '-',
        { label: 'Close Window', key: 'Ctrl+W', action: () => WM.active && WM.active.close() },
        { label: 'Close All', action: () => WM.closeAll() },
      ] },
      { label: 'Edit', items: [
        { label: 'Undo', key: 'Ctrl+Z', disabled: () => !this.undoStack.length, action: () => this.undo() },
        '-',
        { label: 'Copy Columns', disabled: () => !this.active || !this.active.selCols.size, action: N(t => this.copyColumns(t)) },
        { label: 'Paste as New Columns', disabled: () => !this.colClip, action: N(t => this.pasteAsNewColumns(t, '')) },
        { label: 'Paste Into Selected Columns', disabled: () => !this.colClip || !this.active || !this.active.selCols.size, action: N(t => this.pasteIntoColumns(t, [...t.selCols].sort((a, b) => a - b), '')) },
        '-',
        { label: 'Replace Values...', key: 'Ctrl+F', action: N(t => this.replaceDialog(t)) },
        { label: 'Copy Rows (tab-delimited)', key: 'Ctrl+C', action: N(t => this.copyRows(t)) },
        { label: 'Select All Rows', key: 'Ctrl+A', action: N(t => t.select([...t.rows.keys()])) },
        { label: 'Clear Selection', key: 'Esc', action: N(t => { t.selCols.clear(); t.select([], 'replace'); }) },
        '-', { label: 'Preferences: Reset Recall Memory', action: () => { UI._recall = {}; status('Launch dialog recall cleared'); } },
      ] },
      { label: 'Tables', items: [
        { label: 'Summary', action: N(t => TableOps.summary(t)) },
        { label: 'Subset', action: N(t => TableOps.subset(t)) },
        { label: 'Sort', action: N(t => TableOps.sort(t)) },
        { label: 'Stack', action: N(t => TableOps.stack(t)) },
        { label: 'Split', action: N(t => TableOps.split(t)) },
        { label: 'Transpose', action: N(t => TableOps.transpose(t)) },
        { label: 'Concatenate', action: N(t => TableOps.concatenate(t)) },
        { label: 'Join', action: N(t => TableOps.join(t)) },
        '-', { label: 'Tabulate', action: this.launch('tabulate') },
      ] },
      { label: 'Rows', items: () => this.active ? this.rowsMenu(this.active) : [{ label: '(no data table)', disabled: true }] },
      { label: 'Cols', items: [
        { label: 'New Columns...', action: N(t => this.newColumn(t)) },
        { label: 'Column Info...', action: N(t => this.columnInfo(t, this.selCol(t))) },
        { label: 'Formula...', action: N(t => this.formulaEditor(t, this.selCol(t))) },
        { label: 'Recode...', action: N(t => this.recode(t, this.selCol(t))) },
        { label: 'Modeling Type', submenu: () => this.active ? this.modelingTypeMenu(this.active, this.selCol(this.active)) : [] },
        '-', { label: 'Columns Viewer', action: this.launch('colviewer') },
        { label: 'Reorder Columns', submenu: [
          { label: 'Move Selected Columns to Start', action: N(t => t.selCols.size ? this.moveColumns(t, [...t.selCols], 0) : UI.alert('Select columns first.')) },
          { label: 'Move Selected Columns to End', action: N(t => t.selCols.size ? this.moveColumns(t, [...t.selCols], t.columns.length) : UI.alert('Select columns first.')) },
          { label: 'Reverse Order', action: N(t => this.reorderColumns(t, [...t.columns.keys()].reverse())) },
          { label: 'Sort by Name', action: N(t => this.reorderColumns(t, [...t.columns.keys()].sort((a, b) => t.columns[a].name.localeCompare(t.columns[b].name, undefined, { numeric: true })))) },
        ] },
        { label: 'Delete Columns', action: N(t => this.deleteColumns(t, [...t.selCols])) },
      ] },
      { label: 'DOE', items: [
        { label: 'Full Factorial Design', action: () => DOE.fullFactorial() },
        { label: 'Screening Design', action: () => DOE.screening() },
        { label: 'Response Surface Design', action: () => DOE.rsm() },
        '-', { label: 'Sample Size and Power', action: () => Platforms.power.launch(this.active) },
      ] },
      { label: 'Analyze', items: [
        { label: 'Distribution', action: this.launch('distribution') },
        { label: 'Fit Y by X', action: this.launch('fitxy') },
        { label: 'Tabulate', action: this.launch('tabulate') },
        '-', { label: 'Fit Model', action: this.launch('fitmodel') },
        { label: 'Multivariate Methods', submenu: [{ label: 'Multivariate', action: this.launch('multivariate') }, { label: 'Principal Components', action: this.launch('pca') }] },
        { label: 'Clustering', submenu: [{ label: 'Hierarchical Cluster', action: this.launch('hclust') }, { label: 'K Means Cluster', action: this.launch('kmeans') }] },
        { label: 'Quality and Process', submenu: [
          { label: 'Control Chart', submenu: ['IR', 'XBar & R', 'XBar & S', 'P'].map(c => ({ label: c, action: this.launch('control', c) })) },
          { label: 'Process Capability', action: this.launch('capability') },
          { label: 'Pareto Plot', action: this.launch('pareto') },
        ] },
      ] },
      { label: 'Graph', items: [
        { label: 'Graph Builder', key: 'Ctrl+G', action: this.launch('graphbuilder') },
        { label: 'Wafer Map...', action: this.need(t => Platforms.graphbuilder.waferLaunch(t)) },
        { label: 'Scatterplot Matrix', action: this.launch('spm') },
        { label: 'Pareto Plot', action: this.launch('pareto') },
        { label: 'Control Chart', submenu: ['IR', 'XBar & R', 'XBar & S', 'P'].map(c => ({ label: c, action: this.launch('control', c) })) },
      ] },
      { label: 'Window', items: () => [
        { label: 'Graph Size', submenu: [
          ...[[1, '100% (original)'], [1.3, '130% (default)'], [1.6, '160%'], [2, '200%']].map(([v, lab]) => ({ label: lab, checked: Math.abs(Plot.scale() - v) < 0.001, action: () => { Prefs.set('plotScale', v); this.layoutChanged(); status(`Graphs now ${Math.round(v * 100)}%`); } })),
          { label: 'Custom...', action: () => UI.prompt('Graph Size', [{ key: 'v', label: 'Size in percent (60–300)', type: 'number', value: Math.round(Plot.scale() * 100) }]).then(v => { if (v && v.v > 0) { Prefs.set('plotScale', Math.max(0.6, Math.min(3, v.v / 100))); this.layoutChanged(); } }) },
          '-',
          { label: 'Open Graph Builder Maximized', checked: Prefs.get('gbMax') !== false, action: () => Prefs.set('gbMax', Prefs.get('gbMax') === false) },
        ] },
        { label: 'Full Screen', key: 'Ctrl+Shift+F', checked: !!document.fullscreenElement, action: () => this.toggleFullScreen() },
        { label: 'Open New Windows Maximized', checked: !!Prefs.get('maxWin'), action: () => Prefs.set('maxWin', !Prefs.get('maxWin')) },
        { label: 'Maximize All Windows', action: () => WM.wins.forEach(w => { if (w.kind !== 'home') w.el.classList.add('maximized'); }) },
        { label: 'Reset Panel Widths', action: () => { Object.keys(SPLITS).forEach(k => Prefs.setWidth(k, null)); applyWidths(); this.layoutChanged(); } },
        '-',
        { label: 'Cascade', action: () => WM.arrange('cascade') }, { label: 'Tile', action: () => WM.arrange('tile') },
        { label: 'Show/Hide Window List', action: () => $('#home').classList.toggle('hidden') },
        { label: 'Close All Reports', action: () => WM.closeAll(w => !!w.report) },
        { label: 'Home Window', action: () => this.home() },
        '-', ...WM.wins.map(w => ({ label: w.title, checked: w === WM.active, action: () => w.focus() })),
      ] },
      { label: 'Help', items: [
        { label: 'Getting Started', action: () => this.home() },
        { label: 'Formula Functions', action: () => this.help('formula') },
        { label: 'Scripting (JSL) Support', action: () => this.help('jsl') },
        { label: 'JavaScript API', action: () => this.help('jsapi') },
        { label: 'Keyboard Shortcuts', action: () => this.help('keys') },
        { label: 'About StatLab Explorer', action: () => this.help('about') },
      ] },
    ];
  },
  // ---------------- whole-column clipboard ----------------
  colClip: null,
  copyColumns(t, cis = [...t.selCols].sort((a, b) => a - b)) {
    if (!cis.length) return UI.alert('Select one or more columns first (click the column headers).');
    const cols = cis.map(ci => { const c = t.columns[ci]; return { name: c.name, dataType: c.dataType, modelingType: c.modelingType, formula: c.formula, levelOrder: c.levelOrder, width: c.width, values: c.values.slice() }; });
    const n = t.nrows;
    const parts = [cols.map(c => c.name).join('\t') + '\n'];
    for (let r0 = 0; r0 < n; r0 += 20000) {
      const lines = [];
      for (let r = r0; r < Math.min(n, r0 + 20000); r++) lines.push(cols.map(c => { const v = c.values[r]; return DataTable.isMissing(v) ? '' : String(v); }).join('\t'));
      parts.push(lines.join('\n') + '\n');
    }
    const text = parts.join('');
    this.colClip = { cols, text, from: t };
    let sys = false;
    if (text.length < 50e6) try { navigator.clipboard.writeText(text).then(() => {}, () => {}); sys = true; } catch (e) { sys = false; }
    status(`Copied ${cols.length} column(s) × ${n.toLocaleString()} rows${sys ? '' : ' (inside this page)'} · select columns and Ctrl+V to paste into them, or right-click a header ▸ Paste as New Columns`);
  },
  /** Columns from the in-page clipboard, or parsed from clipboard text (first line = header when it is not all numbers) */
  clipColumns(text) {
    const c = this.colClip;
    if (c && (!text || text.replace(/\r/g, '') === c.text || text.replace(/\r/g, '').trimEnd() === c.text.trimEnd())) return c.cols;
    if (!text) return c ? c.cols : null;
    const rows = DataTable.parseDelimited(text.includes('\t') ? text.replace(/,/g, '\u0000') : text).map(r => r.map(x => x.replace(/\u0000/g, ',')));
    if (!rows.length) return null;
    const head = rows[0], restNumeric = rows.length > 1 && rows.slice(1).every(r => r.every(x => x === '' || !isNaN(Number(x))));
    const hasHeader = rows.length > 1 && head.some(x => x !== '' && isNaN(Number(x))) && (restNumeric || head.every(x => x !== ''));
    const t = DataTable.fromRows(hasHeader ? rows : [head.map((_, i) => `Column ${i + 1}`), ...rows], 'clip');
    return t.columns.map(c2 => ({ name: c2.name, dataType: c2.dataType, modelingType: c2.modelingType, formula: null, values: c2.values }));
  },
  pasteIntoColumns(t, targets, text) {
    const cols = this.clipColumns(text);
    if (!cols || !cols.length) return UI.alert('Nothing to paste. Copy one or more columns first (select headers, Ctrl+C).');
    const n = Math.max(...cols.map(c => c.values.length));
    const tg = targets.length >= cols.length ? targets : [...targets, ...Array.from({ length: cols.length - targets.length }, (_, i) => targets[targets.length - 1] + 1 + i)].filter(ci => ci < t.columns.length);
    const bad = tg.filter(ci => t.columns[ci].formula);
    if (bad.length) return UI.alert(`Cannot paste into formula column(s): <b>${bad.map(ci => esc(t.columns[ci].name)).join(', ')}</b>.`);
    const oldN = t.nrows;
    this.pushUndo(t, `Paste into ${tg.length} column(s)`, tg, null);
    const u = this.undoStack[this.undoStack.length - 1];
    if (n > t.nrows) { t.addRows(n - t.nrows); u.trunc = oldN; }
    tg.forEach((ci, k) => {
      const src = cols[k % cols.length], col = t.columns[ci];
      const needText = col.dataType === 'numeric' && src.dataType !== 'numeric' && src.values.some(v => typeof v === 'string' && v.trim() !== '' && isNaN(Number(v)));
      if (needText) t.setDataType(ci, 'character');
      // overwrite only as many rows as were copied; rows below keep their values
      for (let r = 0; r < Math.min(t.nrows, src.values.length); r++) col.values[r] = t.parseValue(col, src.values[r]);
    });
    t.emit('data');
    status(`Pasted into ${tg.map(ci => t.columns[ci].name).join(', ')}. Ctrl+Z to undo.`);
  },
  pasteAsNewColumns(t, text, at) {
    const cols = this.clipColumns(text);
    if (!cols || !cols.length) return UI.alert('Nothing to paste. Copy one or more columns first (select headers, Ctrl+C).');
    const n = Math.max(...cols.map(c => c.values.length));
    const oldN = t.nrows;
    if (n > t.nrows) t.addRows(n - t.nrows);
    const added = [], oldLen = t.columns.length, dropped = [];
    // a formula that refers to columns this table does not have is pasted as values
    const formulaOk = f => { if (!f) return false; try { const fn = Formula.compile(t, f); for (let r = 0; r < Math.min(3, t.nrows); r++) fn(r); return true; } catch (e) { return false; } };
    cols.forEach((c, k) => {
      if (c.formula && !formulaOk(c.formula)) { dropped.push(c.name); c = { ...c, formula: null }; }
      const vals = Array.from({ length: t.nrows }, (_, r) => (r < c.values.length ? c.values[r] : DataTable.missing(c.dataType)));
      const nc = t.addColumn({ name: c.name, dataType: c.dataType, modelingType: c.modelingType, values: vals, formula: c.formula, at: at === undefined ? undefined : at + k });
      if (c.width) nc.width = c.width; if (c.levelOrder) nc.levelOrder = c.levelOrder;
      added.push(nc.name);
    });
    if (at !== undefined && at < oldLen) { const k = added.length, perm = Array.from({ length: oldLen }, (_, i) => (i < at ? i : i + k)); for (const r of this.reports) if (r.t === t) r.remapColumns(perm); }
    this.undoStack.push({ t, label: `Paste ${added.length} new column(s)`, addCols: added, trunc: n > oldN ? oldN : undefined, cols: [] });
    if (this.undoStack.length > 20) this.undoStack.shift();
    t.selCols = new Set(added.map(nm => t.colIndex(nm)));
    t.emit('structure');
    const f = cols.filter(c => c.formula).length - dropped.length;
    status(`Added ${added.join(', ')}${f ? ` (${f} formula column(s) kept)` : ''}${dropped.length ? `; pasted as values (formula needs columns not in this table): ${dropped.join(', ')}` : ''}. Ctrl+Z to undo.`);
  },
  duplicateColumns(t, cis = [...t.selCols].sort((a, b) => a - b)) {
    if (!cis.length) return UI.alert('Select one or more columns first.');
    const keep = this.colClip; this.copyColumns(t, cis);
    this.pasteAsNewColumns(t, '', Math.max(...cis) + 1);
    this.colClip = keep || this.colClip;
  },
  moveRows(t, rows, to) {
    const order = t.rowOrderFor(rows, to);
    if (order) this.applyRowOrder(t, order, `Move ${rows.length.toLocaleString()} row(s)`);
  },
  applyRowOrder(t, order, label = 'Reorder rows') {
    const n = order.length;
    // undo is last-in-first-out, so earlier undo steps stay valid without remapping
    t.reorderRows(order);
    const inverse = new Array(n); order.forEach((o, i) => { inverse[o] = i; });
    this.undoStack.push({ t, label, order: inverse, cols: [] });
    if (this.undoStack.length > 20) this.undoStack.shift();
    for (const w of WM.wins) if (w.kind === 'table' && w.table === t && w.view) w.view.anchor = null;
    t.emit('data');
    status(`${label}. Edit ▸ Undo (Ctrl+Z) restores the previous order.`);
  },
  moveColumns(t, cis, to) {
    const perm = t.moveColumns(cis, to);
    if (perm) this.applyColumnOrder(t, perm);
  },
  reorderColumns(t, order) { this.applyColumnOrder(t, t.reorder(order)); },
  applyColumnOrder(t, perm) {
    for (const r of this.reports) if (r.t === t) r.remapColumns(perm);
    for (const w of WM.wins) if (w.kind === 'table' && w.table === t && w.view) w.view.colAnchor = undefined;
    t.emit('structure');
    status('Columns reordered');
  },
  layoutChanged() {
    for (const r of this.reports) r.render();
    for (const w of WM.wins) if (w.view) w.view.renderBody(true);
  },
  toggleFullScreen() {
    const d = document;
    if (d.fullscreenElement || d.webkitFullscreenElement) { (d.exitFullscreen || d.webkitExitFullscreen).call(d); return; }
    const el2 = d.documentElement, req = el2.requestFullscreen || el2.webkitRequestFullscreen;
    const fail = () => {
      // fall back to a "focus mode": hide the window list and maximize windows
      $('#home').classList.add('hidden'); WM.wins.forEach(w => { if (w.kind !== 'home') w.el.classList.add('maximized'); });
      UI.alert('This view does not allow full screen, so the window list was hidden and windows were maximized instead.<br><br><span class="small mut">For true full screen, open the page in its own browser tab (or press F11 in your browser).</span>', 'Full Screen');
    };
    if (!req) return fail();
    try { const pr = req.call(el2); if (pr && pr.catch) pr.catch(fail); } catch (e) { fail(); }
  },
  selCol(t) { return t.selCols.size ? [...t.selCols][0] : (t.columns.length ? 0 : -1); },
  buildMenubar() {
    const mb = $('#menubar');
    mb.innerHTML = `<span class="brand">${LOGO}<b>StatLab</b></span>` + this.menus().map((m, i) => `<span class="mb" data-i="${i}">${esc(m.label)}</span>`).join('');
    const open = sp => {
      $$('.mb', mb).forEach(x => x.classList.remove('open'));
      sp.classList.add('open');
      const m = this.menus()[+sp.dataset.i]; const r = sp.getBoundingClientRect();
      UI.menu(typeof m.items === 'function' ? m.items() : m.items, r.left, r.bottom);
      sp.classList.add('open');
    };
    mb.addEventListener('click', e => { const sp = e.target.closest('.mb'); if (!sp) return; if (sp.classList.contains('open')) UI.closeMenus(0); else open(sp); });
    mb.addEventListener('mouseover', e => { const sp = e.target.closest('.mb'); if (sp && $('.mb.open', mb) && !sp.classList.contains('open')) open(sp); });
  },
  buildToolbar() {
    const B = (icon, title, fn) => ({ icon, title, fn });
    const items = [
      B(TB.new, 'New Data Table', () => this.newTable()), B(TB.open, 'Open', () => $('#fileinput').click()), B(TB.save, 'Save As Excel (.xlsx)', this.need(t => this.saveExcel(t))), '|',
      B(TB.sample, 'Sample Data', e => { const r = e.currentTarget.getBoundingClientRect(); UI.menu(Samples.names.map(n => ({ label: n, action: () => this.openSample(n) })), r.left, r.bottom); }), '|',
      B(TB.dist, 'Distribution', this.launch('distribution')), B(TB.fxy, 'Fit Y by X', this.launch('fitxy')), B(TB.fm, 'Fit Model', this.launch('fitmodel')),
      B(TB.tab, 'Tabulate', this.launch('tabulate')), B(TB.gb, 'Graph Builder', this.launch('graphbuilder')), B(TB.cc, 'Control Chart', this.launch('control', 'IR')), '|',
      B(TB.newcol, 'New Column', this.need(t => this.newColumn(t))), B(TB.sel, 'Select Where', this.need(t => this.selectWhere(t))), '|',
      B(TB.casc, 'Cascade Windows', () => WM.arrange('cascade')), B(TB.tile, 'Tile Windows', () => WM.arrange('tile')), '|',
      B(TB.side, 'Show/Hide Window List', () => { $('#home').classList.toggle('hidden'); this.layoutChanged(); }), B(TB.full, 'Full Screen (Ctrl+Shift+F)', () => this.toggleFullScreen()),
    ];
    const tb = $('#toolbar');
    items.forEach(it => {
      if (it === '|') { tb.appendChild(el('<span class="tbsep"></span>')); return; }
      const b = el(`<button class="tbb" title="${esc(it.title)}">${it.icon}</button>`);
      b.addEventListener('click', it.fn); tb.appendChild(b);
    });
  },
  home() {
    const ex = WM.wins.find(w => w.kind === 'home'); if (ex) { ex.focus(); return; }
    const w = WM.create({ title: 'Home', kind: 'home', w: 720, h: 520, x: 24, y: 16, icon: ICONS.home });
    w.body.innerHTML = `<div class="homepage">
      <div class="hp-hero">${LOGO_BIG}<div><h1>StatLab Explorer</h1><p>Interactive statistical discovery in the browser: data tables, dynamic linked graphs, and point-and-click analysis.</p></div></div>
      <div class="hp-cols">
        <div><h3>Start</h3>
          <button class="hp-btn" data-h="new">${TB.new}<span>New Data Table</span></button>
          <button class="hp-btn" data-h="open">${TB.open}<span>Open CSV / Excel / JSON file…</span></button>
          <button class="hp-btn" data-h="script">${TB.fm}<span>New Script (JSL)</span></button>
          <button class="hp-btn" data-h="paste">${TB.tab}<span>New Table from Clipboard</span></button>
          <h3>Sample Data</h3>
          ${Samples.names.map(n => `<button class="hp-btn sample" data-s="${esc(n)}">${ICONS.table}<span>${esc(n)}</span></button>`).join('')}
        </div>
        <div><h3>How it works</h3><ol class="hp-steps">
          <li>Open a data table. Each column has a <b>modeling type</b>: ${typeIcon('continuous')} Continuous, ${typeIcon('ordinal')} Ordinal, ${typeIcon('nominal')} Nominal — click the icon to change it.</li>
          <li>Choose a platform from <b>Analyze</b> or <b>Graph</b>, cast columns into roles, and click <b>OK</b>.</li>
          <li>Use the red triangle <span class="hot static"></span> menus for more options and the blue disclosure triangles to open or close report sections.</li>
          <li>Everything is linked: click or drag-select points or bars in any graph to select rows in the data table and every other report.</li>
          <li>Exclude, hide, color or label rows from the <b>Rows</b> menu; reports update automatically.</li>
        </ol>
        <p class="small mut">Tip: you can also drag &amp; drop .csv files onto the workspace.</p></div>
      </div></div>`;
    w.body.addEventListener('click', e => {
      const b = e.target.closest('.hp-btn'); if (!b) return;
      if (b.dataset.s) this.openSample(b.dataset.s);
      else if (b.dataset.h === 'new') this.newTable();
      else if (b.dataset.h === 'open') $('#fileinput').click();
      else if (b.dataset.h === 'paste') this.pasteTable();
      else if (b.dataset.h === 'script') ScriptWin.open();
    });
  },
  help(k) {
    if (k === 'about') return UI.alert(`<div style="display:flex;gap:14px;align-items:center">${LOGO_BIG}<div><b>StatLab Explorer</b><br>An open, browser-based interactive statistics workbench.<br><span class="small mut">Independent project; not affiliated with or endorsed by any commercial statistics software vendor.</span></div></div>`, 'About');
    if (k === 'keys') return UI.alert(`<table class="rt kv">${[['Ctrl+N', 'New data table'], ['Ctrl+O', 'Open file'], ['Ctrl+S', 'Save current table as Excel (.xlsx)'], ['Ctrl+A', 'Select all rows'], ['Ctrl+E', 'Exclude/unexclude selected rows'], ['Ctrl+H', 'Hide/unhide selected rows'], ['Ctrl+G', 'Graph Builder'], ['Ctrl+W', 'Close window'], ['Esc', 'Clear selection / close menus'], ['Shift+click', 'Extend selection'], ['Ctrl+click', 'Toggle selection'], ['Drag on plot', 'Brush-select points'], ['Double-click cell', 'Edit value'], ['Double-click column header', 'Column Info']].map(([a, b]) => `<tr><td><b>${a}</b></td><td>${b}</td></tr>`).join('')}</table>`, 'Keyboard Shortcuts');
    if (k === 'jsl') return UI.alert(`<div class="msg small" style="max-width:640px">Open a <b>.jsl</b> file (File ▸ Open) or File ▸ New Script, then click <b>Run Script</b> (Ctrl+R). Run the script after opening your data: <code>Current Data Table()</code> is the table you used last.<br><br>
      <b>Data table messages</b> (<code>dt &lt;&lt; …</code>): Stack, Sort, Subset, Summary, Split, Transpose, Join, Concatenate, New Column (Formula, Set Values), Add Rows, Delete Rows, Delete Columns, Select Where, Get Rows Where, Select All Rows, Clear Select, Invert Row Selection, Exclude, Hide, Label, Clear Row States, Color By Column, Set Name, Get Name, Get Column Names, Save.<br>
      <b>Columns</b> (<code>col &lt;&lt; …</code>): Set Name, Set Modeling Type, Set Data Type, Set Formula, Get Values, Set Values.<br>
      <b>Platforms</b>: Distribution, Bivariate, Oneway, Contingency, Logistic, Fit Model, Graph Builder, Multivariate, Principal Components, Scatterplot Matrix, K Means Cluster, Hierarchical Cluster, Control Chart, Control Chart Builder, Pareto Plot, Process Capability, Tabulate — with their common options (Fit Line, Means/Anova, Normal Quantile Plot …).<br>
      <b>Language</b>: variables, = += ++, If, For, While, For Each Row, Try, lists { }, matrices [ ], :col, dt:col, :col[i], Column(), Data Table(), Current Data Table(), New Table(), Open() of an already-open table, Print, Show, Write, N Rows, N Items, Sum, Mean, Min, Max, Round, Concat, Substr, Word, Contains, Insert Into …<br><br>
      Not supported: .jmp binary files (export to CSV first), reading files from disk paths, dialogs (New Window, Dialog), databases, custom functions.</div>`, 'Scripting (JSL) Support');
    if (k === 'jsapi') return UI.dialog({ title: 'JavaScript API', width: 760, buttons: [{ label: 'OK', primary: true }], content: `<div class="msg small jsapi-doc">
      <p>Choose <b>JavaScript</b> in a script window (File ▸ New JavaScript Script, or open a <code>.js</code> file) and click <b>Run Script</b>. <code>await</code> works at the top level. Undo does not cover script changes, so try scripts on a copy of important data.</p>
      <table class="rt"><tbody>
      <tr><td><code>currentTable()</code> · <code>table("name")</code> · <code>tables()</code></td><td>get data tables</td></tr>
      <tr><td><code>newTable("name", { a: [..], b: [..] })</code> · <code>openSample("Cars")</code></td><td>create / open tables</td></tr>
      <tr><td><code>dt.name, dt.nrows, dt.ncols, dt.columnNames</code></td><td>table info</td></tr>
      <tr><td><code>dt.col("x")</code> → <code>.values .mean() .sd() .min() .max() .sum() .median() .quantile(p) .count() .missing() .levels() .counts()</code></td><td>column values and statistics</td></tr>
      <tr><td><code>col.set(i, v) · col.setValues([..]) · col.rename(n) · col.setModelingType("Nominal") · col.setType("character") · col.setFormula(":a*2")</code></td><td>change a column</td></tr>
      <tr><td><code>dt.get(i, "x") · dt.set(i, "x", v) · dt.rows(n) · dt.row(i)</code></td><td>cells and rows (row index starts at 0)</td></tr>
      <tr><td><code>dt.filter(row =&gt; row.x &gt; 5)</code> · <code>dt.map(fn)</code> · <code>dt.forEachRow(fn)</code></td><td>row-by-row work; <code>row.x</code> or <code>row["name with spaces"]</code></td></tr>
      <tr><td><code>dt.addColumn("new", row =&gt; …)</code> · <code>dt.addColumn("f", { formula: ":a / :b" })</code></td><td>computed or live formula column</td></tr>
      <tr><td><code>dt.select(rows|fn) · dt.exclude(rows|fn) · dt.hide(rows|fn) · dt.selectedRows() · dt.colorBy("x")</code></td><td>row states</td></tr>
      <tr><td><code>dt.sort("x", desc) · dt.subset(rows, name) · dt.summary({group, stats, name}) · dt.stack(cols, {label, data})</code></td><td>table operations</td></tr>
      <tr><td><code>dt.deleteColumns(..) · dt.addRows(n) · dt.deleteRows(rows) · dt.save("out.xlsx") · dt.toCSV()</code></td><td>edit / export</td></tr>
      <tr><td><code>distribution(dt, cols, {normalQuantile, fitNormal, cdf, testMean})</code></td><td rowspan="3">open analyses (column names as strings)</td></tr>
      <tr><td><code>fitYbyX(dt, y, x, {fitLine, polynomial, densityEllipse, anova, boxPlots, pairs})</code> · <code>fitModel(dt, y, ["a","b","a*b"])</code> · <code>multivariate(dt, cols)</code></td></tr>
      <tr><td><code>graphBuilder(dt, {x, y, overlay, color, size, groupX, groupY, wrap, page, elements: ["points", {type:"bar", stat:"Mean", err:"Standard Error"}]})</code> · <code>controlChart(dt, col, {subgroup, lsl, usl})</code> · <code>pareto(dt, col)</code> · <code>tabulate(dt, {rows, cols, analysis, stats})</code></td></tr>
      <tr><td><code>jsl("…")</code> · <code>dt.send("Split( … )")</code></td><td>run any JSL command</td></tr>
      <tr><td><code>print(…)</code> · <code>stats</code> · <code>await sleep(ms)</code></td><td>output, statistics library (stats.mean, stats.tInv, stats.ols …), pause</td></tr>
      </tbody></table></div>` });
    if (k === 'formula') return UI.alert(`<div class="small">Reference columns with <code>:name</code> or <code>:"name with spaces"</code>. Operators: + - * / ^ == != &lt; &gt; &amp; |</div><pre class="small">If(:age &gt; 14, "Teen", "Child")
:weight / (:height ^ 2) * 703
Log(:Spend)
(:x - ColMean(:x)) / ColStdDev(:x)
Row()
Concat(:sex, "-", Char(:age))
RandomNormal(0, 1)</pre>`, 'Formula Functions');
  },
  init() {
    applyWidths();
    this.buildMenubar(); this.buildToolbar();
    document.addEventListener('fullscreenchange', () => { setTimeout(() => this.layoutChanged(), 150); status(document.fullscreenElement ? 'Full screen — press Esc to exit' : 'Ready'); });
    document.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'F' || e.key === 'f')) { e.preventDefault(); this.toggleFullScreen(); } }, true);
    $('#fileinput').addEventListener('change', e => { this.openFiles([...e.target.files]); e.target.value = ''; });
    const ws = $('#workspace');
    ws.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); ws.classList.add('dropping'); } });
    ws.addEventListener('dragleave', () => ws.classList.remove('dropping'));
    ws.addEventListener('drop', e => { ws.classList.remove('dropping'); if (e.dataTransfer.files.length) { e.preventDefault(); this.openFiles([...e.dataTransfer.files]); } });
    $('#winlist').addEventListener('click', e => { const it = e.target.closest('.wl-item'); if (!it) return; const w = WM.wins[+it.dataset.win]; if (w) w.focus(); });
    document.addEventListener('keydown', e => {
      if (e.target.matches('input,textarea,select') || $('.overlay')) return;
      const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
      if (e.key === 'Escape') { UI.closeMenus(0); if (this.active) { this.active.selCols.clear(); this.active.select([], 'replace'); } return; }
      if (!mod) return;
      const map = { z: () => this.undo(), f: this.need(t => this.replaceDialog(t)), t: () => ScriptWin.open(), n: () => this.newTable(), o: () => $('#fileinput').click(), s: this.need(t => this.saveExcel(t)), a: this.need(t => t.select([...t.rows.keys()])), g: this.launch('graphbuilder'), w: () => WM.active && WM.active.close(),
        e: this.need(t => { const s = t.selectedRows(); const on = !s.every(r => t.rows[r].exc); s.forEach(r => t.rows[r].exc = on); t.emit('rows'); }),
        h: this.need(t => { const s = t.selectedRows(); const on = !s.every(r => t.rows[r].hid); s.forEach(r => t.rows[r].hid = on); t.emit('rows'); }),
        c: this.need(t => { if (!window.getSelection().toString()) this.copyRows(t); }) };
      if (map[k]) { if (k === 'c' && window.getSelection().toString()) return; e.preventDefault(); map[k](); }
    });
    this.home();
    WM.refreshList();
  },
};

const LOGO = '<svg viewBox="0 0 24 24" width="20" height="20"><rect x="2" y="13" width="4" height="9" rx="1" fill="#2f6bc6"/><rect x="8" y="8" width="4" height="14" rx="1" fill="#2e9a3a"/><rect x="14" y="4" width="4" height="18" rx="1" fill="#f39c12"/><path d="M2 10 L9 5 L14 8 L22 2" fill="none" stroke="#d9412b" stroke-width="2"/></svg>';
const LOGO_BIG = LOGO.replace('width="20" height="20"', 'width="64" height="64"');
const TB = {
  new: '<svg viewBox="0 0 20 20"><path d="M4 2h8l4 4v12H4z" fill="#fff" stroke="#555"/><path d="M12 2v4h4" fill="none" stroke="#555"/><path d="M7 11h6M10 8v6" stroke="#2e9a3a" stroke-width="1.6"/></svg>',
  open: '<svg viewBox="0 0 20 20"><path d="M2 5h6l2 2h8v9H2z" fill="#f5cf6b" stroke="#a37b16"/></svg>',
  save: '<svg viewBox="0 0 20 20"><rect x="3" y="3" width="14" height="14" rx="1" fill="#5b8fd6" stroke="#2c5ea8"/><rect x="6" y="3" width="8" height="5" fill="#fff"/><rect x="6" y="11" width="8" height="6" fill="#dfe8f5"/></svg>',
  sample: '<svg viewBox="0 0 20 20"><rect x="2.5" y="3.5" width="15" height="13" fill="#fff" stroke="#3a6fb5"/><path d="M2.5 7h15M7 3.5v13M12 3.5v13M2.5 10.5h15M2.5 13.5h15" stroke="#3a6fb5" stroke-width=".7"/><circle cx="15" cy="15" r="4" fill="#f39c12"/></svg>',
  dist: '<svg viewBox="0 0 20 20"><rect x="3" y="10" width="3" height="7" fill="#7ea3d4"/><rect x="6" y="5" width="3" height="12" fill="#7ea3d4"/><rect x="9" y="3" width="3" height="14" fill="#7ea3d4"/><rect x="12" y="7" width="3" height="10" fill="#7ea3d4"/><rect x="15" y="12" width="3" height="5" fill="#7ea3d4"/><path d="M2 17h17" stroke="#333"/></svg>',
  fxy: '<svg viewBox="0 0 20 20"><path d="M3 3v14h14" fill="none" stroke="#333"/><circle cx="6" cy="13" r="1.3"/><circle cx="9" cy="11" r="1.3"/><circle cx="11" cy="8" r="1.3"/><circle cx="14" cy="7" r="1.3"/><path d="M4 15 L17 4" stroke="#d9412b" stroke-width="1.4"/></svg>',
  fm: '<svg viewBox="0 0 20 20"><rect x="2" y="3" width="16" height="14" fill="#fff" stroke="#555"/><path d="M4 7h8M4 10h10M4 13h6" stroke="#2f6bc6" stroke-width="1.4"/><text x="13" y="8" font-size="6" fill="#d9412b">β</text></svg>',
  tab: '<svg viewBox="0 0 20 20"><rect x="2.5" y="3.5" width="15" height="13" fill="#fff" stroke="#555"/><rect x="2.5" y="3.5" width="15" height="3" fill="#cfe0f5"/><rect x="2.5" y="3.5" width="4" height="13" fill="#e5eaf0"/><path d="M2.5 9.5h15M2.5 12.5h15M10 3.5v13" stroke="#999" stroke-width=".6"/></svg>',
  gb: '<svg viewBox="0 0 20 20"><rect x="2" y="2" width="16" height="16" rx="2" fill="#fff" stroke="#555"/><circle cx="6" cy="13" r="1.4" fill="#2f6bc6"/><circle cx="9" cy="9" r="1.4" fill="#d9412b"/><circle cx="13" cy="11" r="1.4" fill="#2e9a3a"/><circle cx="14" cy="6" r="1.4" fill="#f39c12"/><path d="M4 15 C8 6, 12 12, 16 5" fill="none" stroke="#2f6bc6" stroke-width="1.2"/></svg>',
  cc: '<svg viewBox="0 0 20 20"><path d="M2 5h16M2 15h16" stroke="#d9412b" stroke-dasharray="2 1"/><path d="M2 10h16" stroke="#2e9a3a"/><path d="M2 11 L5 8 L8 12 L11 9 L14 13 L17 7" fill="none" stroke="#333" stroke-width="1.3"/></svg>',
  newcol: '<svg viewBox="0 0 20 20"><rect x="3" y="3" width="6" height="14" fill="#fff" stroke="#555"/><rect x="11" y="3" width="6" height="14" fill="#e6f3e7" stroke="#2e9a3a"/><path d="M14 7v6M11 10h6" stroke="#2e9a3a" stroke-width="1.5"/></svg>',
  sel: '<svg viewBox="0 0 20 20"><circle cx="8" cy="8" r="5" fill="none" stroke="#555" stroke-width="1.6"/><path d="M12 12l5 5" stroke="#555" stroke-width="2"/></svg>',
  casc: '<svg viewBox="0 0 20 20"><rect x="2" y="2" width="10" height="8" fill="#fff" stroke="#555"/><rect x="5" y="5" width="10" height="8" fill="#fff" stroke="#555"/><rect x="8" y="8" width="10" height="8" fill="#cfe0f5" stroke="#555"/></svg>',
  side: '<svg viewBox="0 0 20 20"><rect x="2" y="3" width="16" height="14" rx="1" fill="#fff" stroke="#555"/><rect x="2" y="3" width="5" height="14" fill="#cfe0f5" stroke="#555"/></svg>',
  full: '<svg viewBox="0 0 20 20"><path d="M3 8V3h5M12 3h5v5M17 12v5h-5M8 17H3v-5" fill="none" stroke="#333" stroke-width="1.8"/></svg>',
  tile: '<svg viewBox="0 0 20 20"><rect x="2" y="2" width="7" height="7" fill="#fff" stroke="#555"/><rect x="11" y="2" width="7" height="7" fill="#fff" stroke="#555"/><rect x="2" y="11" width="7" height="7" fill="#fff" stroke="#555"/><rect x="11" y="11" width="7" height="7" fill="#cfe0f5" stroke="#555"/></svg>',
};

if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', () => App.init()); else App.init();
