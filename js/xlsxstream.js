'use strict';
/* Streaming .xlsx reader for very large workbooks (millions of rows).
   The file is read from disk in slices, unzipped incrementally (fflate) and each
   worksheet's XML is parsed chunk by chunk, so no single string ever holds a whole
   sheet. Values are stored column by column. */

const XlsxStream = (() => {
  const SLICE = 4 * 1024 * 1024;
  const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  const unesc = s => s.indexOf('&') < 0 ? s : s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1)) : (ENT[e] ?? m));
  const colNum = letters => { let n = 0; for (let i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64); return n - 1; };
  const AR = {};
  const attr = (s, name) => { const re = AR[name] || (AR[name] = new RegExp('(?:^|\\s)' + name.replace(':', '\\:') + '="([^"]*)"')); const m = re.exec(s); return m ? m[1] : null; };
  const textOf = inner => { let out = '', m; const re = /<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g; while ((m = re.exec(inner))) out += m[1]; return unesc(out); };
  const yieldUI = () => new Promise(r => setTimeout(r, 0));

  /** Incremental XML element scanner: feeds text, calls fn(block) for each complete <tag ...>...</tag> or <tag/> */
  function scanner(tag, fn) {
    let buf = '';
    const open = new RegExp(`<(?:\\w+:)?${tag}[\\s>/]`, 'g');
    const closeTag = new RegExp(`</(?:\\w+:)?${tag}>`, 'g');
    return {
      push(text, final) {
        buf += text;
        let pos = 0;
        for (;;) {
          open.lastIndex = pos;
          const o = open.exec(buf); if (!o) { const lt = buf.lastIndexOf('<'); pos = lt < pos ? buf.length : lt; break; } // keep a tag cut at the chunk edge
          const gt = buf.indexOf('>', o.index); if (gt < 0) { pos = o.index; break; }
          if (buf[gt - 1] === '/') { fn(buf.slice(o.index, gt + 1), true); pos = gt + 1; continue; }
          closeTag.lastIndex = gt;
          const c = closeTag.exec(buf); if (!c) { pos = o.index; break; }
          fn(buf.slice(o.index, c.index + c[0].length), false);
          pos = c.index + c[0].length;
        }
        buf = buf.slice(pos);
        if (final) buf = '';
      },
    };
  }

  /** Per-sheet column store */
  function sheetStore() {
    return { cols: [], maxCol: -1, rows: new Set(), firstRow: Infinity, nf: [], ff: [], styles: [] };
  }
  function cellParser(store) {
    let lastRow = -1;
    // attribute value via indexOf (fast path); falls back to the regex for unusual whitespace
    const at1 = (s, name) => { const k = s.indexOf(' ' + name + '="'); if (k < 0) return s.indexOf(name + '=') < 0 ? null : attr(s, name); const st = k + name.length + 3; return s.slice(st, s.indexOf('"', st)); };
    const refCol = ref => { let n = 0; for (let i = 0; i < ref.length; i++) { const c = ref.charCodeAt(i); if (c < 65 || c > 90) break; n = n * 26 + (c - 64); } return n - 1; };
    return scanner('row', (block) => {
      const hgt = block.indexOf('>');
      const rAttr = at1(block.slice(0, hgt), 'r');
      const r = rAttr ? +rAttr - 1 : lastRow + 1; lastRow = r;
      if (block[hgt - 1] === '/') return;
      let col = -1, p = hgt + 1; const len = block.length;
      for (;;) {
        const i = block.indexOf('<', p); if (i < 0) break;
        let k = i + 1;
        while (k < len) { const ch = block.charCodeAt(k); if (ch === 32 || ch === 62 || ch === 47 || ch === 9 || ch === 10 || ch === 13) break; k++; }
        const name = block.slice(i + 1, k); const colon = name.indexOf(':'); const local = colon < 0 ? name : name.slice(colon + 1);
        if (local !== 'c') {
          if (name === '' || name[0] === '/') { p = k + 1; continue; }
          // some other element inside the row (e.g. extLst): skip it whole
          const gt0 = block.indexOf('>', k); if (gt0 < 0) break;
          if (block[gt0 - 1] === '/') { p = gt0 + 1; continue; }
          const ce = block.indexOf('</' + name + '>', gt0); p = ce < 0 ? gt0 + 1 : ce + name.length + 3; continue;
        }
        const gt = block.indexOf('>', k); if (gt < 0) break;
        const self = block[gt - 1] === '/';
        const at = block.slice(k, self ? gt - 1 : gt);
        let inner = '';
        if (self) p = gt + 1;
        else { const close = block.indexOf('</' + name + '>', gt); if (close < 0) break; inner = block.slice(gt + 1, close); p = close + name.length + 3; }
        const ref = at1(at, 'r');
        col = ref ? refCol(ref) : col + 1;
        const t = at1(at, 't') || 'n';
        const pre = colon < 0 ? '' : name.slice(0, colon + 1);
        let v = null;
        if (t === 'inlineStr') v = textOf(inner);
        else if (inner !== '') {
          let raw = null;
          const vo = inner.indexOf('<' + pre + 'v>');
          if (vo >= 0) { const vs = vo + pre.length + 3; raw = inner.slice(vs, inner.indexOf('</' + pre + 'v>', vs)); }
          else { const vm = /<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/.exec(inner); if (vm) raw = vm[1]; }
          if (raw !== null) {
            if (t === 's') v = { s: +raw };
            else if (t === 'n') v = raw === '' ? null : +raw;
            else if (t === 'b') v = raw === '1' ? 1 : 0;
            else if (t === 'e') v = null;
            else v = unesc(raw); // str, d
          }
        }
        const fm = inner.indexOf('f') >= 0 ? /<(?:\w+:)?f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?f>)/.exec(inner) : null;
        if (v === null && !fm) continue;
        let C = store.cols[col]; if (!C) C = store.cols[col] = [];
        C[r] = v;
        if (col > store.maxCol) store.maxCol = col;
        store.rows.add(r);
        if (r < store.firstRow) store.firstRow = r;
        if (fm) {
          store.nf[col] = (store.nf[col] || 0) + 1;
          if (fm[2] && (!store.ff[col] || store.ff[col].length < 3)) (store.ff[col] = store.ff[col] || []).push({ r, f: unesc(fm[2]) });
        }
        if (t === 'n' && v !== null && store.styles[col] === undefined) { const s = at1(at, 's'); if (s !== null) store.styles[col] = { r, s: +s }; }
      }
    });
  }

  function isDateFmt(id, fmts) {
    if ((id >= 14 && id <= 22) || (id >= 45 && id <= 47) || (id >= 27 && id <= 36) || (id >= 50 && id <= 58)) return true;
    const f = fmts.get(id); if (!f) return false;
    const clean = f.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
    return /[dmyhs]/i.test(clean) && !/^[#0.,%E+\- ]+$/.test(clean);
  }
  const excelDate = (n, d1904) => {
    const ms = Math.round(((d1904 ? n + 1462 : n) - 25569) * 86400000);
    const d = new Date(ms); const p = x => String(x).padStart(2, '0');
    const date = `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
    const tm = d.getUTCHours() || d.getUTCMinutes() || d.getUTCSeconds() ? ` ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}` : '';
    return date + tm;
  };

  /** Read the zip directory ourselves and inflate the wanted parts with DecompressionStream. Returns true, or throws {fallback:true}. */
  async function readNative(file, makeHandler, onProgress) {
    const FB = () => Object.assign(new Error('fallback'), { fallback: true });
    const size = file.size; const tailLen = Math.min(size, 65557);
    const tail = new DataView(await file.slice(size - tailLen).arrayBuffer());
    let eo = -1; for (let i = tailLen - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { eo = i; break; }
    if (eo < 0) throw FB();
    const cdCount = tail.getUint16(eo + 10, true), cdSize = tail.getUint32(eo + 12, true), cdOff = tail.getUint32(eo + 16, true);
    if (cdOff === 0xFFFFFFFF || cdCount === 0xFFFF || cdOff + cdSize > size) throw FB();
    const cd = new DataView(await file.slice(cdOff, cdOff + cdSize).arrayBuffer());
    const td = new TextDecoder(); const entries = [];
    for (let p = 0, k = 0; k < cdCount && p + 46 <= cd.byteLength; k++) {
      if (cd.getUint32(p, true) !== 0x02014b50) throw FB();
      const method = cd.getUint16(p + 10, true), csize = cd.getUint32(p + 20, true), usize = cd.getUint32(p + 24, true);
      const nl = cd.getUint16(p + 28, true), el = cd.getUint16(p + 30, true), cl = cd.getUint16(p + 32, true), lo = cd.getUint32(p + 42, true);
      const name = td.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nl));
      if (csize === 0xFFFFFFFF || usize === 0xFFFFFFFF || lo === 0xFFFFFFFF || (method !== 0 && method !== 8)) throw FB();
      entries.push({ name, method, csize, usize, lo });
      p += 46 + nl + el + cl;
    }
    const want = entries.map(e => ({ e, h: makeHandler(e.name) })).filter(x => x.h);
    // small parts first (workbook, styles, shared strings) so progress tracks the big sheet
    want.sort((a, b) => a.e.usize - b.e.usize);
    const total = want.reduce((s, x) => s + x.e.usize, 0) || 1; let done = 0, lastYield = performance.now();
    for (const { e, h } of want) {
      const lh = new DataView(await file.slice(e.lo, e.lo + 30).arrayBuffer());
      if (lh.getUint32(0, true) !== 0x04034b50) throw FB();
      const start = e.lo + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
      let stream = file.slice(start, start + e.csize).stream();
      if (e.method === 8) stream = stream.pipeThrough(new DecompressionStream('deflate-raw'));
      const rd = stream.getReader();
      for (;;) {
        const { value, done: end } = await rd.read();
        if (end) break;
        h(value, false); done += value.length;
        if (performance.now() - lastYield > 60) { onProgress(Math.min(1, done / total)); await yieldUI(); lastYield = performance.now(); }
      }
      h(new Uint8Array(0), true);
    }
    onProgress(1);
    return true;
  }

  async function read(file, onProgress = () => {}) {
    const sheets = new Map();      // path -> store
    const sst = [];
    let workbookXml = '', relsXml = '', stylesXml = '';
    const makeHandler = name => {
      if (/^xl\/worksheets\/[^/]+\.xml$/i.test(name)) {
        const store = sheetStore(); sheets.set(name, store);
        const p = cellParser(store); const dec = new TextDecoder();
        return (chunk, final) => p.push(dec.decode(chunk, { stream: !final }), final);
      }
      if (/^xl\/sharedStrings\.xml$/i.test(name)) {
        const dec = new TextDecoder();
        const p = scanner('si', blk => { sst.push(textOf(blk)); });
        return (chunk, final) => p.push(dec.decode(chunk, { stream: !final }), final);
      }
      if (/^xl\/workbook\.xml$/i.test(name)) { const dec = new TextDecoder(); return (c, fin) => { workbookXml += dec.decode(c, { stream: !fin }); }; }
      if (/^xl\/_rels\/workbook\.xml\.rels$/i.test(name)) { const dec = new TextDecoder(); return (c, fin) => { relsXml += dec.decode(c, { stream: !fin }); }; }
      if (/^xl\/styles\.xml$/i.test(name)) { const dec = new TextDecoder(); return (c, fin) => { stylesXml += dec.decode(c, { stream: !fin }); }; }
      return null;
    };
    // fast path: the browser's own (native) inflate; falls back to fflate for zip64 or old browsers
    const native = typeof DecompressionStream !== 'undefined' && await readNative(file, makeHandler, onProgress).catch(e => { if (e && e.fallback) return false; throw e; });
    if (!native) {
      if (typeof fflate === 'undefined') throw new Error('The unzip library could not be loaded (it needs an internet connection the first time).');
      sheets.clear(); sst.length = 0; workbookXml = relsXml = stylesXml = '';
      const pending = [];
      const uz = new fflate.Unzip(f => {
        const handler = makeHandler(f.name);
        if (!handler) return;
        f.ondata = (err, chunk, final) => { if (err) { pending.push(err); return; } try { handler(chunk, final); } catch (e) { pending.push(e); } };
        f.start();
      });
      uz.register(fflate.UnzipInflate);
      const size = file.size;
      for (let off = 0; off < size; off += SLICE) {
        const buf = new Uint8Array(await file.slice(off, Math.min(size, off + SLICE)).arrayBuffer());
        uz.push(buf, off + SLICE >= size);
        if (pending.length) throw pending[0];
        onProgress(Math.min(1, (off + SLICE) / size));
        await yieldUI();
      }
    }
    if (!sheets.size) throw new Error('No worksheets found. Is this an .xlsx file?');
    // workbook: sheet names in order
    const rel = new Map(); let m; const relRe = /<Relationship\b([^>]*)\/?>/g;
    while ((m = relRe.exec(relsXml))) rel.set(attr(m[1], 'Id'), attr(m[1], 'Target'));
    const order = []; const shRe = /<(?:\w+:)?sheet\b([^>]*)\/?>/g;
    while ((m = shRe.exec(workbookXml))) {
      const id = attr(m[1], 'r:id') || attr(m[1], 'id'); let tgt = rel.get(id) || '';
      tgt = tgt.replace(/^\/?xl\//, '').replace(/^\//, ''); order.push({ name: unesc(attr(m[1], 'name') || 'Sheet'), path: 'xl/' + tgt });
    }
    if (!order.length) [...sheets.keys()].forEach((p, i) => order.push({ name: 'Sheet' + (i + 1), path: p }));
    const d1904 = /date1904="(1|true)"/.test(workbookXml);
    // styles: cellXfs numFmtId + custom numFmts
    const fmts = new Map(); const nfRe = /<(?:\w+:)?numFmt\b([^>]*)\/?>/g;
    while ((m = nfRe.exec(stylesXml))) fmts.set(+attr(m[1], 'numFmtId'), unesc(attr(m[1], 'formatCode') || ''));
    const xfs = []; const cx = /<(?:\w+:)?cellXfs\b[^>]*>([\s\S]*?)<\/(?:\w+:)?cellXfs>/.exec(stylesXml);
    if (cx) { const xr = /<(?:\w+:)?xf\b([^>]*)/g; while ((m = xr.exec(cx[1]))) xfs.push(+(attr(m[1], 'numFmtId') || 0)); }
    return order.filter(o => sheets.has(o.path)).map(o => ({ name: o.name, store: sheets.get(o.path), sst, isDate: col => { const st = sheets.get(o.path).styles[col]; return st ? isDateFmt(xfs[st.s] ?? 0, fmts) : false; }, d1904 }));
  }

  /** Convert a parsed sheet into a DataTable (header = first non-empty row) */
  function toTable(sh, tableName) {
    const st = sh.store, sst = sh.sst;
    const t = new DataTable(tableName);
    if (st.maxCol < 0) return t;
    const hdr = st.firstRow;
    const bodyRows = [...st.rows].filter(r => r > hdr).sort((a, b) => a - b);
    const val = v => v && typeof v === 'object' ? (sst[v.s] ?? '') : v;
    for (let c = 0; c <= st.maxCol; c++) {
      const C = st.cols[c] || [];
      let name = C[hdr] !== undefined ? val(C[hdr]) : '';
      name = String(name ?? '').trim() || `Column ${c + 1}`;
      const n = bodyRows.length;
      let numeric = true, any = false;
      for (let i = 0; i < n; i++) { const v = C[bodyRows[i]]; if (v === undefined || v === null) continue; any = true; if (typeof v !== 'number') { const s = val(v); if (s === '' || s === '.' || s === 'NA') continue; numeric = false; break; } }
      numeric = numeric && any;
      const isDate = numeric && sh.isDate(c);
      let values;
      if (numeric && !isDate) { values = new Array(n); for (let i = 0; i < n; i++) { const v = C[bodyRows[i]]; values[i] = typeof v === 'number' ? v : NaN; } }
      else { values = new Array(n); for (let i = 0; i < n; i++) { const v = C[bodyRows[i]]; values[i] = v === undefined || v === null ? '' : typeof v === 'number' ? (isDate ? excelDate(v, sh.d1904) : String(v)) : String(val(v)); } }
      const dataType = numeric && !isDate ? 'numeric' : 'character';
      t.columns.push({ name: t.uniqueName(name), dataType, modelingType: dataType === 'numeric' ? 'continuous' : 'nominal', values, formula: null });
    }
    t.rows = Array.from({ length: bodyRows.length }, DataTable.newRow);
    // formula columns: every body cell holds a formula and the translated first formula reproduces the values
    const colsMap = new Map(t.columns.map((c, ci) => [ci, c.name]));
    const first = bodyRows[0] + 1, last = bodyRows[bodyRows.length - 1] + 1;
    let nf = 0;
    t.columns.forEach((c, ci) => {
      const cnt = st.nf[ci] || 0, ff = (st.ff[ci] || []).filter(x => x.r > hdr);
      if (!ff.length || cnt < bodyRows.length - 2) return;
      let done = false, lastF = ff[0].f;
      for (const cand of [...ff].reverse()) {
        const text = Excel.fromExcel(cand.f, colsMap, cand.r + 1, first, last);
        if (!text) continue;
        try {
          const fn = Formula.compile(t, text); let bad = 0;
          const ok = c.values.every((v, r) => {
            let x; try { x = fn(r); } catch (e) { x = NaN; } if (typeof x === 'boolean') x = +x;
            const xm = x === '' || (typeof x === 'number' && isNaN(x)), vm = v === '' || (typeof v === 'number' && isNaN(v));
            if (vm) return xm || ++bad <= bodyRows.length - cnt;
            if (typeof v === 'number') return typeof x === 'number' && Math.abs(x - v) <= 1e-9 * Math.max(1, Math.abs(v));
            return String(x) === String(v);
          });
          if (ok || /Random/.test(text)) { c.formula = text; nf++; done = true; break; }
        } catch (e) { /* try next */ }
        lastF = cand.f;
      }
      if (!done) t.notes = (t.notes || '') + `Column "${c.name}": formula kept as values (=${lastF}). `;
    });
    t.formulaCount = nf;
    return t;
  }

  return { read, toTable };
})();
