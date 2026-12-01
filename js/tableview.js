'use strict';
/* Data table window: side panels (table / columns / rows) and a virtualised grid. */

class TableView {
  constructor(table) {
    this.t = table;
    this.rowH = table.rowHeight || 22;
    this.anchor = null;
    this.win = WM.create({
      title: table.name, kind: 'table', table, w: 860, h: 470, icon: ICONS.table,
      onFocus: () => { App.setActive(table); },
      onClose: () => App.closeTable(table),
    });
    this.win.view = this;
    this.build();
    this.unsub = table.on(k => this.refresh(k));
  }
  build() {
    const b = this.win.body;
    b.innerHTML = `<div class="dt">
      <div class="dt-side"><div class="splitter" data-split="dtside" title="Drag to resize · double-click to reset"></div>
        <div class="pnl"><div class="pnl-h"><span class="tri">&#9662;</span><span class="hot" data-m="table"></span><span class="pnl-title tname"></span></div><div class="pnl-b tinfo"></div></div>
        <div class="pnl grow"><div class="pnl-h"><span class="tri">&#9662;</span><span class="pnl-title ccount"></span></div><div class="pnl-b"><ul class="collist"></ul></div></div>
        <div class="pnl"><div class="pnl-h"><span class="tri">&#9662;</span><span class="pnl-title">Rows</span></div><div class="pnl-b rinfo"></div></div>
      </div>
      <div class="dt-grid"><table class="grid"><colgroup></colgroup><thead></thead><tbody></tbody></table></div>
    </div>`;
    this.grid = $('.dt-grid', b);
    this.grid.addEventListener('scroll', () => { if (!this._raf) this._raf = requestAnimationFrame(() => { this._raf = null; this.renderBody(); }); });
    this.bindEvents();
    this.refresh('structure');
  }
  refresh(kind) {
    this.renderSide();
    if (kind === 'structure' || kind === 'data' || !this._built) { this.renderHead(); this._built = true; }
    this.renderBody(true);
    this.win.setTitle(this.t.name);
  }
  renderSide() {
    const t = this.t, b = this.win.body;
    $('.tname', b).textContent = t.name;
    $('.tinfo', b).innerHTML = `<div class="mut">${t.nrows} rows × ${t.columns.length} cols</div>`;
    $('.ccount', b).textContent = `Columns (${t.selCols.size}/${t.columns.length})`;
    $('.collist', b).innerHTML = t.columns.map((c, i) => `<li class="${t.selCols.has(i) ? 'sel' : ''}" data-ci="${i}" draggable="true"><span class="mtbtn" data-ci="${i}">${typeIcon(c.modelingType)}</span><span class="cname">${esc(c.name)}</span>${c.formula ? `<span class="fbadge" title="Formula: ${esc(c.formula)}">+</span>` : ''}</li>`).join('');
    const n = t.nrows, cnt = k => t.rows.filter(r => r[k]).length;
    $('.rinfo', b).innerHTML = `<table class="rtab"><tr><td>All rows</td><td>${n}</td></tr><tr><td>Selected</td><td>${t.selCount}</td></tr><tr><td>Excluded</td><td>${cnt('exc')}</td></tr><tr><td>Hidden</td><td>${cnt('hid')}</td></tr><tr><td>Labelled</td><td>${cnt('lab')}</td></tr></table>`;
  }
  renderHead() {
    const t = this.t;
    $('colgroup', this.grid).innerHTML = `<col style="width:56px">${t.columns.map(c => `<col style="width:${c.width || 96}px">`).join('')}<col style="width:60px">`;
    $('thead', this.grid).innerHTML = `<tr><th class="corner" title="Click: clear selection"><svg viewBox="0 0 20 20" width="18" height="18"><path d="M2 2 L18 2 L2 18 Z" fill="#c7d0db"/><path d="M18 2 L18 18 L2 18 Z" fill="#dde3ea"/></svg></th>${t.columns.map((c, i) => `<th class="ch ${t.selCols.has(i) ? 'sel' : ''}" data-ci="${i}" title="${esc(c.name)} (${MT_LABEL[c.modelingType]}${c.formula ? ', formula' : ''})"><span class="chn">${esc(c.name)}</span>${c.formula ? '<span class="fbadge">+</span>' : ''}<span class="colrs" data-ci="${i}" title="Drag to resize · double-click to fit"></span></th>`).join('')}<th class="newcol" title="Double-click to add a new column"></th></tr>`;
  }
  /** Fit a column's width to its header and (a sample of) its values */
  autoFit(ci) {
    const t = this.t, c = t.columns[ci];
    const cv = TableView._cv || (TableView._cv = document.createElement('canvas').getContext('2d'));
    const cs = getComputedStyle(this.grid);
    const base = `${cs.fontSize} ${cs.fontFamily}`;
    cv.font = '600 ' + base;
    let w = cv.measureText(c.name).width + 26;
    cv.font = base;
    const n = t.nrows, step = Math.max(1, Math.floor(n / 3000));
    for (let r = 0; r < n; r += step) {
      const v = c.values[r]; if (DataTable.isMissing(v)) continue;
      const m = cv.measureText(c.dataType === 'numeric' ? fmt(v, 10) : String(v)).width + 16;
      if (m > w) w = m;
    }
    c.width = Math.round(Math.max(40, Math.min(700, w)));
  }
  applyRowH() {
    this.grid.style.setProperty('--rowh', this.rowH + 'px');
    this.grid.style.setProperty('--rowlines', Math.max(1, Math.floor((this.rowH - 6) / 16)));
    $('table.grid', this.grid).classList.toggle('wraprows', this.rowH > 30);
  }
  setRowHeight(h) {
    const g = this.grid, frac = g.scrollTop / Math.max(1, g.scrollHeight);
    this.rowH = Math.round(Math.max(16, Math.min(240, h)));
    this.t.rowHeight = this.rowH === 22 ? undefined : this.rowH;
    this.renderBody(true);
    g.scrollTop = frac * g.scrollHeight;
  }
  /** Fit row height to the visible text (longest wrapped cell in a sample of rows) */
  autoFitRows() {
    const t = this.t;
    const cv = TableView._cv || (TableView._cv = document.createElement('canvas').getContext('2d'));
    const cs = getComputedStyle(this.grid); cv.font = `${cs.fontSize} ${cs.fontFamily}`;
    let lines = 1; const n = t.nrows, step = Math.max(1, Math.floor(n / 2000));
    t.columns.forEach(c => {
      if (c.dataType === 'numeric') return;
      const w = (c.width || 96) - 12;
      for (let r = 0; r < n; r += step) { const v = c.values[r]; if (!v) continue; const L = Math.ceil(cv.measureText(String(v)).width / Math.max(20, w)); if (L > lines) lines = L; }
    });
    lines = Math.min(lines, 8);
    this.setRowHeight(lines <= 1 ? 22 : lines * 16 + 8);
  }
  renderBody(force) {
    const t = this.t, g = this.grid;
    const total = t.nrows + 1; // +1 blank row for appending
    const h = g.clientHeight || 400;
    const start = Math.max(0, Math.floor(g.scrollTop / this.rowH) - 6);
    const end = Math.min(total, start + Math.ceil(h / this.rowH) + 14);
    if (!force && this._range && this._range[0] === start && this._range[1] === end) return;
    this._range = [start, end];
    const ncol = t.columns.length;
    this.applyRowH();
    let html = `<tr class="spacer" style="height:${start * this.rowH}px"><td colspan="${ncol + 2}"></td></tr>`;
    for (let r = start; r < end; r++) {
      if (r >= t.nrows) { html += `<tr class="newrow" data-r="${r}"><td class="rn"></td>${t.columns.map((c, ci) => `<td data-ci="${ci}"></td>`).join('')}<td></td></tr>`; continue; }
      const st = t.rows[r];
      const marks = `${st.exc ? '<span class="rs exc" title="Excluded">&#8856;</span>' : ''}${st.hid ? '<span class="rs hid" title="Hidden">&#9681;</span>' : ''}${st.lab ? '<span class="rs lab" title="Labelled">&#9873;</span>' : ''}${st.color ? `<span class="rs dot" style="background:${st.color}"></span>` : ''}`;
      html += `<tr class="${st.sel ? 'sel' : ''}" data-r="${r}"><td class="rn"><span class="marks">${marks}</span>${r + 1}<span class="rowrs" title="Drag to change row height · double-click to fit"></span></td>`;
      for (let ci = 0; ci < ncol; ci++) {
        const c = t.columns[ci], v = c.values[r], wrap = this.rowH > 30;
        const num = c.dataType === 'numeric';
        html += `<td class="${num ? 'num' : ''}${t.selCols.has(ci) ? ' csel' : ''}" data-ci="${ci}">${wrap ? '<div class="cw">' : ''}${num ? (isNaN(v) ? '<span class="miss">•</span>' : esc(fmt(v, 10))) : esc(v)}${wrap ? '</div>' : ''}</td>`;
      }
      html += '<td></td></tr>';
    }
    html += `<tr class="spacer" style="height:${Math.max(0, (total - end) * this.rowH)}px"><td colspan="${ncol + 2}"></td></tr>`;
    $('tbody', g).innerHTML = html;
    this.drawCellSel();
  }
  bindEvents() {
    this.bindCells();
    const b = this.win.body, t = this.t;
    // side panel: columns
    const cl = $('.collist', b);
    cl.addEventListener('click', e => {
      const mt = e.target.closest('.mtbtn');
      if (mt) { const ci = +mt.dataset.ci; const r = mt.getBoundingClientRect(); UI.menu(App.modelingTypeMenu(t, ci), r.left, r.bottom); return; }
      const li = e.target.closest('li'); if (li) this.selectCol(+li.dataset.ci, e);
    });
    cl.addEventListener('dblclick', e => { const li = e.target.closest('li'); if (li) App.columnInfo(t, +li.dataset.ci); });
    cl.addEventListener('contextmenu', e => { const li = e.target.closest('li'); if (!li) return; e.preventDefault(); const ci = +li.dataset.ci; if (!t.selCols.has(ci)) this.selectCol(ci, {}); UI.menu(App.columnMenu(t, ci), e.clientX, e.clientY); });
    cl.addEventListener('dragstart', e => { const li = e.target.closest('li'); if (!li) return; const ci = +li.dataset.ci; const sel = t.selCols.has(ci) ? [...t.selCols] : [ci]; e.dataTransfer.setData('text/plain', 'cols:' + sel.join(',')); e.dataTransfer.setData('application/x-statlab-table', String(t.id)); e.dataTransfer.effectAllowed = 'copyMove'; this._dragCols = sel; });
    cl.addEventListener('dragend', () => { this._dragCols = null; $$('li.dropbefore, li.dropafter', cl).forEach(x => x.classList.remove('dropbefore', 'dropafter')); });
    const dropPos = (li, ev) => { const r = li.getBoundingClientRect(); return ev.clientY < r.top + r.height / 2 ? 'before' : 'after'; };
    cl.addEventListener('dragover', e => {
      if (!this._dragCols) return;
      const li = e.target.closest('li'); if (!li) return;
      e.preventDefault(); e.dataTransfer.dropEffect = 'move';
      $$('li.dropbefore, li.dropafter', cl).forEach(x => x.classList.remove('dropbefore', 'dropafter'));
      li.classList.add(dropPos(li, e) === 'before' ? 'dropbefore' : 'dropafter');
    });
    cl.addEventListener('drop', e => {
      if (!this._dragCols) return;
      const li = e.target.closest('li'); if (!li) return;
      e.preventDefault();
      const to = +li.dataset.ci + (dropPos(li, e) === 'after' ? 1 : 0);
      const cols = this._dragCols; this._dragCols = null;
      App.moveColumns(t, cols, to);
    });
    $$('.pnl-h', b).forEach(h => h.addEventListener('click', e => { if (e.target.closest('.hot')) return; h.parentElement.classList.toggle('closed'); }));
    $('.hot[data-m="table"]', b).addEventListener('click', e => { const r = e.target.getBoundingClientRect(); UI.menu(App.tableMenu(t), r.left, r.bottom); });

    const g = this.grid;
    // row height: drag the bottom edge of a row number (all rows share one height)
    g.addEventListener('pointerdown', e => {
      const h = e.target.closest('.rowrs'); if (!h || e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      const y0 = e.clientY, h0 = this.rowH;
      const hOf = ev => Math.round(Math.max(16, Math.min(240, h0 + ev.clientY - y0)));
      document.body.classList.add('resizing-v'); h.classList.add('on');
      const move = ev => { g.style.setProperty('--rowh', hOf(ev) + 'px'); g.style.setProperty('--rowlines', Math.max(1, Math.floor((hOf(ev) - 6) / 16))); $('table.grid', g).classList.toggle('wraprows', hOf(ev) > 30); };
      const up = ev => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
        document.body.classList.remove('resizing-v'); h.classList.remove('on');
        this._noClick = true; setTimeout(() => { this._noClick = false; }, 0);
        this.setRowHeight(hOf(ev));
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    }, true);
    g.addEventListener('dblclick', e => { if (e.target.closest('.rowrs')) { e.stopPropagation(); this.autoFitRows(); } }, true);
    // reorder rows: drag a row number up or down
    g.addEventListener('pointerdown', e => {
      const rn = e.target.closest('td.rn');
      if (!rn || e.button !== 0 || e.target.closest('.rowrs') || e.shiftKey || e.ctrlKey || e.metaKey) return;
      const tr = rn.parentElement, r0 = +tr.dataset.r; if (!(r0 < t.nrows)) return;
      const y0 = e.clientY;
      let started = false, ind = null, target = null, timer = null, lastY = y0;
      const moving = () => (t.rows[r0].sel && t.selCount > 1 ? t.selectedRows() : [r0]);
      const place = cy => {
        const gr = g.getBoundingClientRect(), headH = $('thead', g).offsetHeight;
        const y = cy - gr.top + g.scrollTop - headH;
        target = Math.max(0, Math.min(t.nrows, Math.round(y / this.rowH)));
        ind.style.top = (headH + target * this.rowH - 1) + 'px';
        ind.style.left = g.scrollLeft + 'px';
        ind.dataset.label = `→ row ${target + 1}`;
      };
      const autoscroll = () => {
        const gr = g.getBoundingClientRect();
        if (lastY < gr.top + 40) g.scrollTop -= this.rowH; else if (lastY > gr.bottom - 24) g.scrollTop += this.rowH; else return;
        place(lastY);
      };
      const move = ev => {
        lastY = ev.clientY;
        if (!started) {
          if (Math.abs(ev.clientY - y0) < 6) return;
          started = true;
          ind = document.createElement('div'); ind.className = 'rowmove-ind'; g.appendChild(ind);
          tr.classList.add('moving');
          document.body.classList.add('dragging-row');
          timer = setInterval(autoscroll, 40);
        }
        place(ev.clientY);
      };
      const up = () => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
        clearInterval(timer);
        if (!started) return;
        document.body.classList.remove('dragging-row'); if (ind) ind.remove();
        $$('tr.moving', g).forEach(x => x.classList.remove('moving'));
        this._noClick = true; setTimeout(() => { this._noClick = false; }, 0);
        if (target !== null) App.moveRows(t, moving(), target);
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    });
    // reorder: drag a column header sideways
    g.addEventListener('pointerdown', e => {
      const th = e.target.closest('th.ch');
      if (!th || e.button !== 0 || e.target.closest('.colrs') || e.shiftKey || e.ctrlKey || e.metaKey) return;
      const ci = +th.dataset.ci, x0 = e.clientX;
      let started = false, ind = null, target = null, timer = null, lastX = x0;
      const heads = () => $$('thead th.ch', g);
      const moving = () => (t.selCols.has(ci) && t.selCols.size > 1 ? [...t.selCols] : [ci]);
      const place = cx => {
        const hs = heads(); let idx = hs.length;
        for (let i = 0; i < hs.length; i++) { const r = hs[i].getBoundingClientRect(); if (cx < r.left + r.width / 2) { idx = i; break; } }
        target = idx;
        const gr = g.getBoundingClientRect();
        const ref = idx < hs.length ? hs[idx].getBoundingClientRect().left : hs[hs.length - 1].getBoundingClientRect().right;
        ind.style.left = (ref - gr.left + g.scrollLeft - 1) + 'px';
        ind.style.top = g.scrollTop + 'px';
      };
      const autoscroll = () => {
        const gr = g.getBoundingClientRect();
        if (lastX < gr.left + 70) g.scrollLeft -= 18; else if (lastX > gr.right - 30) g.scrollLeft += 18; else return;
        place(lastX);
      };
      const move = ev => {
        lastX = ev.clientX;
        if (!started) {
          if (Math.abs(ev.clientX - x0) < 6) return;
          started = true;
          ind = document.createElement('div'); ind.className = 'colmove-ind'; g.appendChild(ind);
          moving().forEach(c => { const h = g.querySelector(`th.ch[data-ci="${c}"]`); if (h) h.classList.add('moving'); });
          document.body.classList.add('dragging-col');
          timer = setInterval(autoscroll, 40);
        }
        place(ev.clientX);
      };
      const up = () => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
        clearInterval(timer);
        if (!started) return;
        document.body.classList.remove('dragging-col'); if (ind) ind.remove();
        $$('th.moving', g).forEach(h => h.classList.remove('moving'));
        this._noClick = true; setTimeout(() => { this._noClick = false; }, 0);
        if (target !== null) App.moveColumns(t, moving(), target);
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    });
    // column width: drag the right edge of a header; double-click it to fit the contents
    g.addEventListener('pointerdown', e => {
      const h = e.target.closest('.colrs'); if (!h || e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      const ci = +h.dataset.ci;
      const cis = t.selCols.has(ci) && t.selCols.size > 1 ? [...t.selCols] : [ci];
      const cols = $$('colgroup col', g);
      const x0 = e.clientX, w0 = t.columns[ci].width || 96;
      const wOf = ev => Math.round(Math.max(30, Math.min(900, w0 + ev.clientX - x0)));
      document.body.classList.add('resizing'); h.classList.add('on');
      const move = ev => { const w = wOf(ev); cis.forEach(c => { if (cols[c + 1]) cols[c + 1].style.width = w + 'px'; }); };
      const up = ev => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
        document.body.classList.remove('resizing'); h.classList.remove('on');
        const w = wOf(ev); cis.forEach(c => { t.columns[c].width = w; });
        this._noClick = true; setTimeout(() => { this._noClick = false; }, 0);
        this.renderBody(true);
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    }, true);
    g.addEventListener('click', e => {
      if (this._noClick || e.target.closest('.colrs') || e.target.closest('.rowrs')) return;
      if (e.target.closest('.corner')) { t.selCols.clear(); t.select([], 'replace'); this.refresh('structure'); return; }
      const th = e.target.closest('th.ch'); if (th) { this.selectCol(+th.dataset.ci, e); return; }
      const rn = e.target.closest('td.rn'); if (rn) { const r = +rn.parentElement.dataset.r; if (r < t.nrows) this.selectRow(r, e); return; }
    });
    g.addEventListener('dblclick', e => {
      const rs = e.target.closest('.colrs');
      if (rs) { const ci = +rs.dataset.ci; (t.selCols.has(ci) && t.selCols.size > 1 ? [...t.selCols] : [ci]).forEach(c => this.autoFit(c)); this.renderHead(); this.renderBody(true); return; }
      if (e.target.closest('th.newcol')) { App.newColumn(t); return; }
      const th = e.target.closest('th.ch'); if (th) { App.columnInfo(t, +th.dataset.ci); return; }
      const td = e.target.closest('td[data-ci]'); if (td) this.edit(td);
    });
    g.addEventListener('contextmenu', e => {
      const th = e.target.closest('th.ch');
      if (th) { e.preventDefault(); const ci = +th.dataset.ci; if (!t.selCols.has(ci)) this.selectCol(ci, {}); UI.menu(App.columnMenu(t, ci), e.clientX, e.clientY); return; }
      const tr = e.target.closest('tr[data-r]');
      if (tr && +tr.dataset.r < t.nrows) {
        e.preventDefault(); const r = +tr.dataset.r; if (!t.rows[r].sel) t.select([r]);
        const td = e.target.closest('td[data-ci]'); const ci = td ? +td.dataset.ci : null;
        const items = ci !== null ? [...App.fillMenu(t, ci), '-', ...App.rowsMenu(t)] : App.rowsMenu(t);
        UI.menu(items, e.clientX, e.clientY);
      }
    });
  }
  selectCol(ci, e) {
    const t = this.t;
    if (this.cs) this.setCS(null);
    if (e.ctrlKey || e.metaKey) { t.selCols.has(ci) ? t.selCols.delete(ci) : t.selCols.add(ci); }
    else if (e.shiftKey && this.colAnchor !== undefined) { const a = Math.min(this.colAnchor, ci), z = Math.max(this.colAnchor, ci); for (let i = a; i <= z; i++) t.selCols.add(i); }
    else { const only = t.selCols.size === 1 && t.selCols.has(ci); t.selCols.clear(); if (!only) t.selCols.add(ci); }
    if (!e.shiftKey) this.colAnchor = ci;
    // update highlights in place (re-rendering the header would break double-click on it)
    $$('thead th.ch', this.grid).forEach(th => th.classList.toggle('sel', t.selCols.has(+th.dataset.ci)));
    this.renderSide();
    this.renderBody(true);
  }
  selectRow(r, e) {
    const t = this.t;
    if (e.shiftKey && this.anchor !== null) { const a = Math.min(this.anchor, r), z = Math.max(this.anchor, r); t.select(Array.from({ length: z - a + 1 }, (_, i) => a + i), 'extend'); }
    else if (e.ctrlKey || e.metaKey) t.select([r], 'toggle');
    else t.select([r], t.rows[r].sel && t.selCount === 1 ? 'deselect' : 'replace');
    if (!e.shiftKey) this.anchor = r;
  }
  // ---------------- cell range selection, move / copy, fill handle ----------------
  normCS(cs = this.cs) { if (!cs) return null; return { r0: Math.min(cs.r0, cs.r1), r1: Math.max(cs.r0, cs.r1), c0: Math.min(cs.c0, cs.c1), c1: Math.max(cs.c0, cs.c1) }; }
  cellAt(x, y) {
    // look through the selection overlay / ghost to the cell underneath
    const td = (document.elementsFromPoint(x, y) || []).map(e => e.closest && e.closest('td[data-ci]')).find(e => e && this.grid.contains(e));
    if (!td) return null;
    const tr = td.parentElement; if (!tr.dataset.r) return null;
    return { r: +tr.dataset.r, c: +td.dataset.ci };
  }
  /** Rectangle (in grid content coordinates) covering rows r0..r1 and columns c0..c1 */
  rectFor(r0, r1, c0, c1) {
    const g = this.grid, gr = g.getBoundingClientRect(), headH = $('thead', g).offsetHeight;
    const th0 = $(`thead th.ch[data-ci="${c0}"]`, g), th1 = $(`thead th.ch[data-ci="${c1}"]`, g);
    if (!th0 || !th1) return null;
    const left = th0.getBoundingClientRect().left - gr.left + g.scrollLeft, right = th1.getBoundingClientRect().right - gr.left + g.scrollLeft;
    return { left, top: headH + r0 * this.rowH, width: right - left, height: (r1 - r0 + 1) * this.rowH };
  }
  drawCellSel() {
    const g = this.grid; let box = $('.cellsel', g);
    const s = this.normCS();
    if (!s || s.c1 >= this.t.columns.length) { if (box) box.remove(); return; }
    const R = this.rectFor(s.r0, s.r1, s.c0, s.c1); if (!R) return;
    if (!box) {
      box = document.createElement('div'); box.className = 'cellsel';
      box.innerHTML = '<div class="cs-e cs-t"></div><div class="cs-e cs-b"></div><div class="cs-e cs-l"></div><div class="cs-e cs-r"></div><div class="cs-fill" title="Drag to fill"></div><div class="cs-info"></div>';
      g.appendChild(box);
    }
    Object.assign(box.style, { left: R.left + 'px', top: R.top + 'px', width: R.width + 'px', height: R.height + 'px' });
    const n = (s.r1 - s.r0 + 1) * (s.c1 - s.c0 + 1);
    $('.cs-info', box).textContent = n > 1 ? `${s.r1 - s.r0 + 1} × ${s.c1 - s.c0 + 1}` : '';
  }
  setCS(cs) { this.cs = cs; this.drawCellSel(); if (cs) { const s = this.normCS(); status(`Cells R${s.r0 + 1}C${s.c0 + 1}${s.r1 > s.r0 || s.c1 > s.c0 ? `:R${s.r1 + 1}C${s.c1 + 1}` : ''} · drag the border to move (Ctrl+drag copies), drag the corner square to fill`); } }
  ghost(R, label) {
    const g = this.grid; let gh = $('.cellghost', g);
    if (!R) { if (gh) gh.remove(); return; }
    if (!gh) { gh = document.createElement('div'); gh.className = 'cellghost'; g.appendChild(gh); }
    Object.assign(gh.style, { left: R.left + 'px', top: R.top + 'px', width: R.width + 'px', height: R.height + 'px' });
    gh.dataset.label = label || '';
  }
  autoScrollAt(x, y) {
    const g = this.grid, gr = g.getBoundingClientRect();
    if (y < gr.top + 34) g.scrollTop -= this.rowH; else if (y > gr.bottom - 20) g.scrollTop += this.rowH;
    if (x < gr.left + 70) g.scrollLeft -= 30; else if (x > gr.right - 20) g.scrollLeft += 30;
  }
  /** pointer drag helper with autoscroll */
  dragLoop(onMove, onUp) {
    let last = null;
    const tick = setInterval(() => { if (last) { this.autoScrollAt(last.clientX, last.clientY); onMove(last); } }, 50);
    const move = ev => { last = ev; onMove(ev); };
    const up = ev => { clearInterval(tick); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.body.classList.remove('dragging-cells'); onUp(ev); };
    document.body.classList.add('dragging-cells');
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  }
  /** Write a block of values; converts numeric columns to text when needed; one undo step */
  writeBlock(label, writes, clears = []) {
    const t = this.t;
    const cols = new Set([...writes, ...clears].map(w => w.c)), rows = new Set([...writes, ...clears].map(w => w.r));
    const bad = [...cols].filter(c => !t.columns[c] || t.columns[c].formula);
    if (bad.length) { UI.alert(`Cannot write into formula column${bad.length > 1 ? 's' : ''}: <b>${bad.filter(c => t.columns[c]).map(c => esc(t.columns[c].name)).join(', ')}</b>.`); return false; }
    const needText = new Set();
    for (const w of writes) { const col = t.columns[w.c]; if (col.dataType === 'numeric' && typeof w.v === 'string' && w.v.trim() !== '' && isNaN(Number(w.v.replace(/,/g, '')))) needText.add(w.c); }
    const oldN = t.nrows;
    App.pushUndo(t, label, [...cols], needText.size ? null : [...rows]);
    const u = App.undoStack[App.undoStack.length - 1];
    const maxR = Math.max(-1, ...[...rows]);
    if (maxR >= t.nrows) { t.addRows(maxR - t.nrows + 1); u.trunc = oldN; }
    needText.forEach(c => t.setDataType(c, 'character'));
    for (const w of clears) t.columns[w.c].values[w.r] = DataTable.missing(t.columns[w.c].dataType);
    for (const w of writes) { const col = t.columns[w.c]; col.values[w.r] = t.parseValue(col, w.v); }
    t.emit('data');
    return true;
  }
  moveCells(s, dr, dc, copy) {
    const t = this.t;
    if (!dr && !dc) return;
    if (s.c0 + dc < 0 || s.c1 + dc >= t.columns.length || s.r0 + dr < 0) return UI.alert('The cells would land outside the table.');
    const writes = [], clears = [], dest = new Set();
    for (let r = s.r0; r <= s.r1; r++) for (let c = s.c0; c <= s.c1; c++) {
      const v = t.columns[c].values[r];
      writes.push({ r: r + dr, c: c + dc, v: DataTable.isMissing(v) ? '' : v }); dest.add((r + dr) + ':' + (c + dc));
    }
    if (!copy) for (let r = s.r0; r <= s.r1; r++) for (let c = s.c0; c <= s.c1; c++) if (!dest.has(r + ':' + c)) clears.push({ r, c });
    const n = writes.length;
    if (this.writeBlock(copy ? `Copy ${n} cell(s)` : `Move ${n} cell(s)`, writes, clears)) {
      this.setCS({ r0: s.r0 + dr, c0: s.c0 + dc, r1: s.r1 + dr, c1: s.c1 + dc });
      status(`${copy ? 'Copied' : 'Moved'} ${n} cell(s). Ctrl+Z to undo.`);
    }
  }
  /** Values to fill: continue numeric (or text+number) series, otherwise repeat the source pattern */
  static series(src, count) {
    const out = [];
    const nums = src.every(v => typeof v === 'number' && isFinite(v));
    if (nums && src.length >= 2) {
      const step = src[1] - src[0];
      if (src.every((v, i) => i === 0 || Math.abs(v - src[i - 1] - step) < 1e-9 * Math.max(1, Math.abs(step)))) {
        for (let k = 1; k <= count; k++) out.push(+(src[src.length - 1] + step * k).toPrecision(12));
        return out;
      }
    }
    const m = src.map(v => /^(.*?)(\d+)(\D*)$/.exec(String(v)));
    if (src.length >= 1 && m.every(x => x) && m.every(x => x[1] === m[0][1] && x[3] === m[0][3]) && typeof src[0] === 'string') {
      const ns = m.map(x => +x[2]); const step = ns.length > 1 ? ns[1] - ns[0] : 1;
      if (ns.every((v, i) => i === 0 || v - ns[i - 1] === step)) {
        const w = m[0][2].length, pad = m[0][2].startsWith('0');
        for (let k = 1; k <= count; k++) { const v = ns[ns.length - 1] + step * k; out.push(m[0][1] + (pad ? String(v).padStart(w, '0') : String(v)) + m[0][3]); }
        return out;
      }
    }
    for (let k = 0; k < count; k++) out.push(src[k % src.length]);
    return out;
  }
  fillCells(s, r2, c2) {
    const t = this.t, writes = [];
    if (r2 > s.r1) {
      for (let c = s.c0; c <= s.c1; c++) {
        const src = []; for (let r = s.r0; r <= s.r1; r++) src.push(t.columns[c].values[r]);
        TableView.series(src, r2 - s.r1).forEach((v, k) => writes.push({ r: s.r1 + 1 + k, c, v: DataTable.isMissing(v) ? '' : v }));
      }
      if (this.writeBlock(`Fill ${writes.length} cell(s)`, writes)) this.setCS({ r0: s.r0, c0: s.c0, r1: r2, c1: s.c1 });
    } else if (c2 > s.c1) {
      for (let r = s.r0; r <= s.r1; r++) {
        const src = []; for (let c = s.c0; c <= s.c1; c++) src.push(t.columns[c].values[r]);
        TableView.series(src, c2 - s.c1).forEach((v, k) => writes.push({ r, c: s.c1 + 1 + k, v: DataTable.isMissing(v) ? '' : v }));
      }
      if (this.writeBlock(`Fill ${writes.length} cell(s)`, writes)) this.setCS({ r0: s.r0, c0: s.c0, r1: s.r1, c1: c2 });
    }
  }
  copyCells() {
    const s = this.normCS(); if (!s) return;
    const t = this.t, lines = [];
    for (let r = s.r0; r <= Math.min(s.r1, t.nrows - 1); r++) { const row = []; for (let c = s.c0; c <= s.c1; c++) { const v = t.columns[c].values[r]; row.push(DataTable.isMissing(v) ? '' : String(v)); } lines.push(row.join('\t')); }
    const txt = lines.join('\n');
    TableView.clip = txt;
    try { navigator.clipboard.writeText(txt).then(() => status(`Copied ${lines.length} × ${s.c1 - s.c0 + 1} cells`), () => status('Copied (inside this page)')); } catch (e) { status('Copied (inside this page)'); }
  }
  pasteCells(text) {
    const s = this.normCS(); if (!s) return;
    const rows = DataTable.parseDelimited(text.includes('\t') || !text.includes(',') ? text.replace(/,/g, '\u0000') : text).map(r => r.map(x => x.replace(/\u0000/g, ',')));
    if (!rows.length) return;
    const t = this.t, writes = [];
    const tile = (s.r1 > s.r0 || s.c1 > s.c0) && (s.r1 - s.r0 + 1) % rows.length === 0 && (s.c1 - s.c0 + 1) % rows[0].length === 0;
    const nr = tile ? s.r1 - s.r0 + 1 : rows.length, nc = tile ? s.c1 - s.c0 + 1 : Math.max(...rows.map(r => r.length));
    if (s.c0 + nc > t.columns.length) return UI.alert(`The pasted block has ${nc} columns but only ${t.columns.length - s.c0} fit from here.`);
    for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) { const v = (rows[i % rows.length] || [])[j % (rows[0].length)]; writes.push({ r: s.r0 + i, c: s.c0 + j, v: v === undefined ? '' : v }); }
    if (this.writeBlock(`Paste ${writes.length} cell(s)`, writes)) { this.setCS({ r0: s.r0, c0: s.c0, r1: s.r0 + nr - 1, c1: s.c0 + nc - 1 }); status(`Pasted ${nr} × ${nc} cells. Ctrl+Z to undo.`); }
  }
  clearCells() {
    const s = this.normCS(); if (!s) return;
    const clears = []; for (let r = s.r0; r <= Math.min(s.r1, this.t.nrows - 1); r++) for (let c = s.c0; c <= s.c1; c++) clears.push({ r, c });
    if (clears.length && this.writeBlock(`Clear ${clears.length} cell(s)`, [], clears)) status(`Cleared ${clears.length} cell(s). Ctrl+Z to undo.`);
  }
  bindCells() {
    const g = this.grid, t = this.t;
    g.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      const fill = e.target.closest('.cs-fill'), edge = e.target.closest('.cs-e');
      if (fill || edge) {
        e.preventDefault(); e.stopPropagation();
        const s = this.normCS();
        // starting cell: the cell under the pointer, clamped into the selection (edges sit half outside it)
        const hit = this.cellAt(e.clientX, e.clientY) || { r: s.r0, c: s.c0 };
        const c0 = { r: Math.max(s.r0, Math.min(s.r1, hit.r)), c: Math.max(s.c0, Math.min(s.c1, hit.c)) };
        if (edge) {
          let dr = 0, dc = 0, copy = false;
          this.dragLoop(ev => {
            const c = this.cellAt(ev.clientX, ev.clientY); if (!c) return;
            dr = Math.max(-s.r0, c.r - c0.r); dc = Math.max(-s.c0, Math.min(t.columns.length - 1 - s.c1, c.c - c0.c)); copy = ev.ctrlKey || ev.altKey || ev.metaKey;
            this.ghost(this.rectFor(s.r0 + dr, s.r1 + dr, s.c0 + dc, s.c1 + dc), copy ? 'Copy' : 'Move');
          }, ev => { this.ghost(null); this._noClick = true; setTimeout(() => { this._noClick = false; }, 0); this.moveCells(s, dr, dc, ev.ctrlKey || ev.altKey || ev.metaKey || copy); });
        } else {
          let r2 = s.r1, c2 = s.c1;
          this.dragLoop(ev => {
            const c = this.cellAt(ev.clientX, ev.clientY); if (!c) return;
            const down = c.r - s.r1, right = c.c - s.c1;
            if (down >= right && down > 0) { r2 = c.r; c2 = s.c1; } else if (right > 0) { c2 = c.c; r2 = s.r1; } else { r2 = s.r1; c2 = s.c1; }
            this.ghost(this.rectFor(s.r0, r2, s.c0, c2), r2 > s.r1 ? `Fill to row ${r2 + 1}` : c2 > s.c1 ? 'Fill right' : '');
          }, () => { this.ghost(null); this._noClick = true; setTimeout(() => { this._noClick = false; }, 0); this.fillCells(s, r2, c2); });
        }
        return;
      }
      const td = e.target.closest('td[data-ci]'); if (!td || e.target.closest('input')) return;
      const tr = td.parentElement; if (!tr.dataset.r) return;
      const r = +tr.dataset.r, c = +td.dataset.ci;
      if (e.shiftKey && this.cs) this.setCS({ r0: this.cs.r0, c0: this.cs.c0, r1: r, c1: c });
      else this.setCS({ r0: r, c0: c, r1: r, c1: c });
      if (t.selCols.size) { t.selCols.clear(); $$('thead th.ch.sel', g).forEach(th => th.classList.remove('sel')); this.renderSide(); }
      const a = { r0: this.cs.r0, c0: this.cs.c0 };
      this.dragLoop(ev => { const p = this.cellAt(ev.clientX, ev.clientY); if (p) this.setCS({ ...a, r1: p.r, c1: p.c }); }, () => {});
    });
  }
  onKey(e) {
    const s = this.normCS(); if (!s) return false;
    const t = this.t, mod = e.ctrlKey || e.metaKey;
    const go = (dr, dc) => {
      const cur = this.cs; const r = Math.max(0, Math.min(t.nrows - 1, cur.r1 + dr)), c = Math.max(0, Math.min(t.columns.length - 1, cur.c1 + dc));
      this.setCS(e.shiftKey ? { ...cur, r1: r, c1: c } : { r0: r, c0: c, r1: r, c1: c });
      const R = this.rectFor(r, r, c, c), g = this.grid;
      if (R) { if (R.top - 26 < g.scrollTop) g.scrollTop = R.top - 30; else if (R.top + R.height > g.scrollTop + g.clientHeight) g.scrollTop = R.top + R.height - g.clientHeight + 4; }
    };
    if (mod && (e.key === 'c' || e.key === 'C')) { if (window.getSelection().toString()) return false; this.copyCells(); return true; }
    if (mod && (e.key === 'x' || e.key === 'X')) { this.copyCells(); this.clearCells(); return true; }
    if (e.key === 'Delete' || e.key === 'Backspace') { this.clearCells(); return true; }
    if (e.key === 'Escape') { this.setCS(null); return false; }
    if (e.key === 'ArrowDown') { go(1, 0); return true; } if (e.key === 'ArrowUp') { go(-1, 0); return true; }
    if (e.key === 'ArrowRight' || e.key === 'Tab') { go(0, 1); return true; } if (e.key === 'ArrowLeft') { go(0, -1); return true; }
    if (e.key === 'Enter' || e.key === 'F2') { const td = $(`tr[data-r="${s.r0}"] td[data-ci="${s.c0}"]`, this.grid); if (td) this.edit(td); return true; }
    return false;
  }
  edit(td) {
    const t = this.t, ci = +td.dataset.ci, r = +td.parentElement.dataset.r;
    const col = t.columns[ci];
    if (col.formula) { UI.alert(`Column <b>${esc(col.name)}</b> is computed by a formula and cannot be edited directly.<br><code>${esc(col.formula)}</code>`, 'Formula column'); return; }
    const old = r < t.nrows ? col.values[r] : '';
    const inp = el(`<input class="cellin ${col.dataType === 'numeric' ? 'num' : ''}">`);
    inp.value = DataTable.isMissing(old) ? '' : String(old);
    td.innerHTML = ''; td.appendChild(inp); inp.focus(); inp.select();
    let done = false;
    const commit = (move) => {
      if (done) return; done = true;
      if (inp.value !== (DataTable.isMissing(old) ? '' : String(old))) {
        if (col.dataType === 'numeric' && inp.value.trim() !== '' && isNaN(Number(inp.value.replace(/,/g, '')))) {
          // switch to character if user types text into an empty numeric column
          if (col.values.every(v => DataTable.isMissing(v))) { t.setDataType(ci, 'character'); }
        }
        App.pushUndo(t, `Edit cell ${col.name}[${r + 1}]`, [ci], [r]);
        t.setCell(r, ci, inp.value);
        t.emit('data');
      } else this.renderBody(true);
      if (move) {
        const nr = move === 'down' ? r + 1 : r, nc = move === 'right' ? ci + 1 : ci;
        if (nc < t.columns.length) setTimeout(() => {
          const ntd = $(`tr[data-r="${nr}"] td[data-ci="${nc}"]`, this.grid); if (ntd) this.edit(ntd);
        }, 0);
      }
    };
    inp.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); commit('down'); }
      else if (e.key === 'Tab') { e.preventDefault(); commit('right'); }
      else if (e.key === 'Escape') { done = true; this.renderBody(true); }
    });
    inp.addEventListener('blur', () => commit());
  }
  close() { this.unsub(); if (TableView.active === this) TableView.active = null; }
}

document.addEventListener('keydown', e => {
  if (e.target.matches && e.target.matches('input,textarea,select') || document.querySelector('.overlay')) return;
  const w = WM.active; if (!w || w.kind !== 'table' || !w.view) return;
  const mod = e.ctrlKey || e.metaKey;
  if (!w.view.cs && w.table.selCols.size && mod && !e.shiftKey) {
    if ((e.key === 'c' || e.key === 'C') && !window.getSelection().toString()) { e.preventDefault(); e.stopPropagation(); App.copyColumns(w.table); return; }
    if (e.key === 'x' || e.key === 'X') { e.preventDefault(); e.stopPropagation(); App.copyColumns(w.table); App.deleteColumns(w.table, [...w.table.selCols]); return; }
  }
  if (!w.view.cs) return;
  if (w.view.onKey(e)) { e.preventDefault(); e.stopPropagation(); }
}, true);
document.addEventListener('paste', e => {
  if (e.target.matches && e.target.matches('input,textarea') || document.querySelector('.overlay')) return;
  const w = WM.active; if (!w || w.kind !== 'table' || !w.view) return;
  const text = (e.clipboardData && e.clipboardData.getData('text/plain')) || '';
  if (!w.view.cs) {
    if (!w.table.selCols.size) return;
    e.preventDefault(); App.pasteIntoColumns(w.table, [...w.table.selCols].sort((a, b) => a - b), text); return;
  }
  const t2 = text || TableView.clip || '';
  if (!t2) return;
  e.preventDefault(); w.view.pasteCells(t2);
});
