'use strict';
/* Excel workbook import/export with formula translation in both directions.
   Export: formula columns are written as live Excel formulas (with cached values).
   Import: a column whose cells all hold formulas becomes a formula column when the
   translated formula reproduces Excel's cached values; otherwise the values are kept. */

const Excel = (() => {
  const ready = () => typeof XLSX !== 'undefined';
  const colLetter = c => XLSX.utils.encode_col(c);
  const norm = s => String(s).toLowerCase().replace(/\s+/g, '');

  // ---------------- table formula -> Excel ----------------
  function toExcel(t, text, r, n) {
    let ast;
    try { ast = JSL.parse(text); } catch (e) { return null; }
    const ref = name => { const ci = t.colIndex(name); if (ci < 0) throw new Error('col'); return ci; };
    const cell = (ci, row) => `${colLetter(ci)}${row + 2}`;
    const range = ci => `$${colLetter(ci)}$2:$${colLetter(ci)}$${n + 1}`;
    const colName = node => { if (node.k === 'col') return node.name; if (node.k === 'str') return node.v; throw new Error('colname'); };
    const isBool = node => (node.k === 'bin' && ['==', '!=', '<', '>', '<=', '>=', '&', '|'].includes(node.op)) || (node.k === 'assign' && node.op === '=') || (node.k === 'un' && node.op === '!');
    const E = node => {
      switch (node.k) {
        case 'num': return String(node.v);
        case 'str': return '"' + node.v.replace(/"/g, '""') + '"';
        case 'col': return cell(ref(node.nameExpr ? '' : node.name), r);
        case 'glue': return E(node.list[node.list.length - 1]);
        case 'un': return node.op === '-' ? `-(${E(node.a)})` : `NOT(${E(node.a)})`;
        case 'assign': if (node.op === '=') return `(${E(node.target)}=${E(node.value)})`; throw new Error('assign');
        case 'bin': {
          const a = E(node.a), b = E(node.b);
          switch (node.op) {
            case '==': return `(${a}=${b})`; case '!=': return `(${a}<>${b})`;
            case '&': return `AND(${a},${b})`; case '|': return `OR(${a},${b})`; case '||': return `(${a}&${b})`;
            default: return `(${a}${node.op}${b})`;
          }
        }
        case 'name': { const k = norm(node.name); if (k === 'pi') return 'PI()'; if (k === 'row') return `(ROW()-1)`; if (k === 'nrow' || k === 'nrows') return String(n); throw new Error('name'); }
        case 'call': {
          const k = norm(node.name), A = node.args, a = i => E(A[i]);
          const agg = f => `${f}(${range(ref(colName(A[0])))})`;
          switch (k) {
            case 'if': { let s = A.length % 2 ? a(A.length - 1) : '""'; for (let i = A.length - (A.length % 2 ? 3 : 2); i >= 0; i -= 2) s = `IF(${a(i)},${a(i + 1)},${s})`; return s; }
            case 'log': return `LN(${a(0)})`; case 'log10': return `LOG10(${a(0)})`; case 'exp': return `EXP(${a(0)})`; case 'sqrt': return `SQRT(${a(0)})`; case 'abs': return `ABS(${a(0)})`;
            case 'round': return `ROUND(${a(0)},${A[1] ? a(1) : 0})`; case 'floor': return `INT(${a(0)})`; case 'ceiling': return `-INT(-(${a(0)}))`;
            case 'power': return `POWER(${a(0)},${a(1)})`; case 'modulo': return `MOD(${a(0)},${a(1)})`; case 'sin': return `SIN(${a(0)})`; case 'cos': return `COS(${a(0)})`; case 'tan': return `TAN(${a(0)})`;
            case 'row': return '(ROW()-1)'; case 'nrow': return String(n); case 'pi': return 'PI()';
            case 'mean': return `AVERAGE(${A.map(E).join(',')})`; case 'sum': return `SUM(${A.map(E).join(',')})`; case 'min': return `MIN(${A.map(E).join(',')})`; case 'max': return `MAX(${A.map(E).join(',')})`;
            case 'ismissing': return `IF(LEN(${a(0)}&"")=0,1,0)`;
            case 'randomnormal': return `NORM.INV(RAND(),${A[0] ? a(0) : 0},${A[1] ? a(1) : 1})`;
            case 'randomuniform': return A.length ? `(${a(0)}+(${a(1)}-${a(0)})*RAND())` : 'RAND()';
            case 'randominteger': return `RANDBETWEEN(${a(0)},${a(1)})`;
            case 'colmean': return agg('AVERAGE'); case 'colstddev': return agg('STDEV'); case 'colsum': return agg('SUM'); case 'colmin': return agg('MIN'); case 'colmax': return agg('MAX');
            case 'colmedian': return agg('MEDIAN'); case 'colnumber': return agg('COUNT');
            case 'lag': { const ci = ref(colName(A[0])); const k2 = A[1] ? Number(E(A[1])) : 1; if (r - k2 < 0) throw new Error('lag'); return cell(ci, r - k2); }
            case 'concat': return `(${A.map(E).join('&')})`; case 'char': return `(${a(0)}&"")`; case 'num': return `VALUE(${a(0)})`;
            case 'uppercase': return `UPPER(${a(0)})`; case 'lowercase': return `LOWER(${a(0)})`; case 'length': return `LEN(${a(0)})`;
            case 'substr': return `MID(${a(0)},${a(1)},${A[2] ? a(2) : `LEN(${a(0)})`})`;
            case 'contains': return `IF(ISNUMBER(FIND(${a(1)},${a(0)})),1,0)`;
          }
          throw new Error('fn');
        }
      }
      throw new Error('node');
    };
    try { const s = E(ast); return isBool(ast) ? `IF(${s},1,0)` : s; } catch (e) { return null; }
  }

  // ---------------- Excel -> table formula ----------------
  function tokenize(f) {
    const toks = []; let i = 0;
    while (i < f.length) {
      const c = f[i];
      if (/\s/.test(c)) { i++; continue; }
      if (c === '"') { let j = i + 1, s = ''; while (j < f.length) { if (f[j] === '"') { if (f[j + 1] === '"') { s += '"'; j += 2; continue; } break; } s += f[j++]; } toks.push({ t: 'str', v: s }); i = j + 1; continue; }
      if (c === "'" || /[A-Za-z_]/.test(c) && /^[A-Za-z_][\w.]*!/.test(f.slice(i))) return null; // other-sheet references
      let m;
      if ((m = /^\$?([A-Z]{1,3})\$?(\d+)(:\$?([A-Z]{1,3})\$?(\d+))?/.exec(f.slice(i))) && !/^[A-Z]{1,3}\d*\(/.test(f.slice(i))) {
        const absRow = /^\$?[A-Z]{1,3}\$/.test(m[0]);
        toks.push(m[3] ? { t: 'range', c1: XLSX.utils.decode_col(m[1]), r1: +m[2], c2: XLSX.utils.decode_col(m[4]), r2: +m[5] } : { t: 'ref', c: XLSX.utils.decode_col(m[1]), r: +m[2], abs: absRow });
        i += m[0].length; continue;
      }
      if ((m = /^(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(f.slice(i)))) { toks.push({ t: 'num', v: Number(m[0]) }); i += m[0].length; continue; }
      if ((m = /^(_xlfn\.)?([A-Za-z][A-Za-z0-9.]*)/.exec(f.slice(i)))) { toks.push({ t: 'name', v: m[2].toUpperCase() }); i += m[0].length; continue; }
      const op = ['<>', '<=', '>=', '+', '-', '*', '/', '^', '&', '=', '<', '>', '(', ')', ',', '%'].find(o => f.startsWith(o, i));
      if (!op) return null;
      toks.push({ t: 'op', v: op }); i += op.length;
    }
    return toks;
  }
  function parseExcel(f) {
    const T = tokenize(f); if (!T) return null; let i = 0;
    const is = v => T[i] && T[i].t === 'op' && T[i].v === v;
    const bin = (next, ops) => { let a = next(); while (ops.some(is)) { const op = T[i++].v; a = { k: 'bin', op, a, b: next() }; } return a; };
    const cmp = () => bin(cat, ['=', '<>', '<=', '>=', '<', '>']);
    const cat = () => bin(add, ['&']);
    const add = () => bin(mul, ['+', '-']);
    const mul = () => bin(pow, ['*', '/']);
    const pow = () => bin(un, ['^']);
    const un = () => { if (is('-')) { i++; return { k: 'neg', a: un() }; } if (is('+')) { i++; return un(); } return pct(); };
    const pct = () => { let a = prim(); while (is('%')) { i++; a = { k: 'bin', op: '/', a, b: { k: 'num', v: 100 } }; } return a; };
    const prim = () => {
      const k = T[i++]; if (!k) throw new Error('eof');
      if (k.t === 'num' || k.t === 'str' || k.t === 'ref' || k.t === 'range') return k;
      if (k.t === 'name') {
        if (is('(')) { i++; const args = []; while (!is(')')) { if (is(',')) { i++; continue; } args.push(cmp()); } i++; return { k: 'call', name: k.v, args }; }
        if (k.v === 'TRUE') return { t: 'num', v: 1 }; if (k.v === 'FALSE') return { t: 'num', v: 0 };
        throw new Error('name');
      }
      if (k.t === 'op' && k.v === '(') { const e = cmp(); if (!is(')')) throw new Error(')'); i++; return e; }
      throw new Error('tok');
    };
    try { const e = cmp(); return i === T.length ? e : null; } catch (e) { return null; }
  }
  /** cols: sheet column index -> table column name; row: sheet row (1-based) of this cell; first/last: data row range */
  function fromExcel(f, cols, row, first, last) {
    const ast = parseExcel(f); if (!ast) return null;
    const q = s => `:${JSON.stringify(s)}`;
    const colOf = c => { const nm = cols.get(c); if (nm === undefined) throw new Error('col'); return nm; };
    const fullCol = x => x.t === 'range' && x.c1 === x.c2 && x.r1 === first && x.r2 === last;
    const F = x => {
      if (x.t === 'num' || x.k === 'num') return String(x.v);
      if (x.t === 'str') return JSON.stringify(x.v);
      if (x.t === 'ref') { const nm = colOf(x.c); if (x.r === row) return q(nm); if (x.r < row && !x.abs) return `Lag(${q(nm)}, ${row - x.r})`; throw new Error('ref'); }
      if (x.t === 'range') throw new Error('range');
      if (x.k === 'neg') return `(-${F(x.a)})`;
      if (x.k === 'bin') {
        const a = F(x.a), b = F(x.b);
        if (x.op === '&') return `Concat(${a}, ${b})`; if (x.op === '=') return `(${a} == ${b})`; if (x.op === '<>') return `(${a} != ${b})`;
        return `(${a} ${x.op} ${b})`;
      }
      if (x.k === 'call') {
        const A = x.args, a = j => F(A[j]), all = () => A.map(F).join(', ');
        const agg = name => { if (A.length === 1 && fullCol(A[0])) return `${name}(${q(colOf(A[0].c1))})`; throw new Error('agg'); };
        switch (x.name) {
          case 'IF': return `If(${a(0)}, ${A[1] ? a(1) : 1}, ${A[2] ? a(2) : 0})`;
          case 'LN': return `Log(${a(0)})`; case 'LOG10': return `Log10(${a(0)})`; case 'LOG': if (A.length === 1) return `Log10(${a(0)})`; return `(Log(${a(0)}) / Log(${a(1)}))`;
          case 'EXP': return `Exp(${a(0)})`; case 'SQRT': return `Sqrt(${a(0)})`; case 'ABS': return `Abs(${a(0)})`;
          case 'ROUND': return `Round(${a(0)}, ${A[1] ? a(1) : 0})`; case 'INT': return `Floor(${a(0)})`; case 'POWER': return `Power(${a(0)}, ${a(1)})`; case 'MOD': return `Modulo(${a(0)}, ${a(1)})`;
          case 'SIN': return `Sin(${a(0)})`; case 'COS': return `Cos(${a(0)})`; case 'TAN': return `Tan(${a(0)})`; case 'PI': return 'Pi()';
          case 'ROW': if (!A.length) return `(Row() + ${first - 1})`; throw new Error('row');
          case 'UPPER': return `Uppercase(${a(0)})`; case 'LOWER': return `Lowercase(${a(0)})`; case 'LEN': return `Length(${a(0)})`;
          case 'MID': return `Substr(${a(0)}, ${a(1)}, ${a(2)})`; case 'CONCATENATE': case 'CONCAT': return `Concat(${all()})`; case 'VALUE': return `Num(${a(0)})`;
          case 'AND': return '(' + A.map(F).join(' & ') + ')'; case 'OR': return '(' + A.map(F).join(' | ') + ')'; case 'NOT': return `(!${a(0)})`;
          case 'AVERAGE': if (A.length === 1 && A[0].t === 'range') return agg('ColMean'); return `Mean(${all()})`;
          case 'SUM': if (A.length === 1 && A[0].t === 'range') return agg('ColSum'); return `Sum(${all()})`;
          case 'MIN': if (A.length === 1 && A[0].t === 'range') return agg('ColMin'); return `Min(${all()})`;
          case 'MAX': if (A.length === 1 && A[0].t === 'range') return agg('ColMax'); return `Max(${all()})`;
          case 'STDEV': case 'STDEV.S': return agg('ColStdDev'); case 'MEDIAN': return agg('ColMedian'); case 'COUNT': return agg('ColNumber');
          case 'RAND': return 'RandomUniform()'; case 'RANDBETWEEN': return `RandomInteger(${a(0)}, ${a(1)})`;
          case 'NORM.INV': case 'NORMINV': if (A[0].k === 'call' && A[0].name === 'RAND') return `RandomNormal(${a(1)}, ${a(2)})`; throw new Error('fn');
        }
        throw new Error('fn');
      }
      throw new Error('node');
    };
    try { return F(ast); } catch (e) { return null; }
  }

  // ---------------- import ----------------
  function readWorkbook(buf, fileName) {
    const wb = XLSX.read(buf, { type: 'array', cellDates: true, cellFormula: true });
    const base = fileName.replace(/\.[^.]+$/, '');
    const out = [];
    const sheets = wb.SheetNames.filter(sn => !wb.Sheets[sn] || wb.Sheets[sn]['!ref']);
    for (const sn of sheets) {
      const ws = wb.Sheets[sn];
      if (!ws || !ws['!ref']) throw new Error(`Sheet "${sn}" could not be read`);
      const rng = XLSX.utils.decode_range(ws['!ref']);
      const all = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '', blankrows: true });
      const keep = all.map((r, i) => i).filter(i => all[i].some(c => c !== null && c !== undefined && String(c).trim() !== ''));
      if (!keep.length) continue;
      const rows = keep.map(i => all[i]);
      const t = DataTable.fromRows(rows, sheets.length === 1 ? base : `${base} - ${sn}`);
      t.sourceFile = base; t.sheetName = sn;
      // formula columns
      const sheetRow = i => rng.s.r + keep[i + 1] + 1; // 1-based sheet row of body row i
      const cols = new Map(t.columns.map((c, ci) => [rng.s.c + ci, c.name]));
      const first = sheetRow(0), last = sheetRow(t.nrows - 1);
      let nf = 0;
      t.columns.forEach((c, ci) => {
        const sc = rng.s.c + ci;
        const fs = []; for (let i = 0; i < t.nrows; i++) { const cl = ws[XLSX.utils.encode_cell({ r: sheetRow(i) - 1, c: sc })]; fs.push(cl && cl.f ? cl.f : null); }
        if (!fs.length || fs.filter(Boolean).length < Math.max(1, Math.ceil(fs.length / 2))) return;
        // shape of a formula relative to its own row, e.g. C3-C2 at row 3 -> C{0}-C{-1}
        const shape = (f, row) => f.replace(/(\$?[A-Z]{1,3})(\$?)(\d+)/g, (m, c, abs, r) => abs ? m : `${c}{${+r - row}}`);
        const shapes = fs.map((f, i) => f ? shape(f, sheetRow(i)) : null);
        const counts = new Map(); shapes.forEach(x => { if (x !== null) counts.set(x, (counts.get(x) || 0) + 1); });
        const main = [...counts.entries()].sort((x, y) => y[1] - x[1])[0][0];
        const k = shapes.indexOf(main);
        const text = fromExcel(fs[k], cols, sheetRow(k), first, last);
        if (!text) { t.notes = (t.notes || '') + `Column "${c.name}": formula kept as values (=${fs[k]}). `; return; }
        // verify the translated formula reproduces Excel's cached values
        try {
          const fn = Formula.compile(t, text);
          const ok = t.columns[ci].values.every((v, r) => {
            let x; try { x = fn(r); } catch (e) { x = NaN; } if (typeof x === 'boolean') x = +x;
            const xMiss = x === '' || (typeof x === 'number' && isNaN(x));
            if (shapes[r] !== main) return xMiss && (v === '' || (typeof v === 'number' && isNaN(v)));
            if (typeof v === 'number' && isNaN(v)) return xMiss;
            if (typeof v === 'number') return typeof x === 'number' && Math.abs(x - v) <= 1e-9 * Math.max(1, Math.abs(v));
            return String(x) === String(v);
          });
          const volatile = /Random/.test(text);
          if (ok || volatile) { c.formula = text; nf++; }
          else t.notes = (t.notes || '') + `Column "${c.name}": formula kept as values (=${fs[k]}). `;
        } catch (e) { /* keep values */ }
      });
      t.recalc();
      t.formulaCount = nf;
      out.push(t);
    }
    return out;
  }

  // ---------------- export ----------------
  function sheetFor(t) {
    const n = t.nrows;
    const aoa = [t.columns.map(c => c.name), ...Array.from({ length: n }, (_, r) => t.columns.map(c => { const v = c.values[r]; return DataTable.isMissing(v) ? null : v; }))];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    let nf = 0, skipped = [];
    t.columns.forEach((c, ci) => {
      if (!c.formula) return;
      const fs = Array.from({ length: n }, (_, r) => toExcel(t, c.formula, r, n));
      if (fs.filter(Boolean).length < Math.max(1, Math.ceil(n / 2))) { skipped.push(c.name); return; }
      fs.forEach((f, r) => {
        if (!f) return; // that row keeps its plain value
        const addr = XLSX.utils.encode_cell({ r: r + 1, c: ci });
        const v = c.values[r];
        ws[addr] = DataTable.isMissing(v) ? { t: 's', v: '', f } : { t: typeof v === 'number' ? 'n' : 's', v, f };
      });
      nf++;
    });
    ws['!cols'] = t.columns.map(c => c.width ? { wpx: c.width } : { wch: Math.min(40, Math.max(8, c.name.length + 2)) });
    return { ws, nf, skipped };
  }
  const safeSheet = (s, used) => { let n = String(s).replace(/[\\/?*[\]:]/g, '_').slice(0, 31) || 'Sheet'; let k = 2; while (used.has(n)) n = n.slice(0, 28) + ' ' + k++; used.add(n); return n; };
  // ---------------- streaming writer for big tables (SheetJS builds one giant string and fails near 1M rows) ----------------
  const xesc = v => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  const colLetters = c => { let s = ''; c++; while (c > 0) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26); } return s; };
  /** worksheet XML as a stream of string pieces (~1MB each) */
  function* sheetPieces(t, fcols) {
    const n = t.nrows, L = t.columns.map((_, ci) => colLetters(ci));
    // most formulas only shift their row numbers from row to row: build that template once and check it on sample rows
    const tpl = fcols.map(f => {
      if (!f || n < 20) return null;
      const f0 = toExcel(t, f, 1, n); if (!f0) return null;
      const parts = f0.split(/(\$?[A-Z]{1,3}\$?\d+)/);
      const mk = parts.map((p, i) => { if (i % 2 === 0) return () => p; const m = /^(\$?[A-Z]{1,3})(\$?)(\d+)$/.exec(p); if (m[2]) return () => p; const d = +m[3] - 3; return R => m[1] + (R + d); });
      const fn = R => { let o = ''; for (const g of mk) o += g(R); return o; };
      for (const r of [0, 2, 7, Math.floor(n / 3), Math.floor(n / 2), n - 2, n - 1]) if (fn(r + 2) !== (toExcel(t, f, r, n) || '')) return null;
      return fn;
    });
    const cols = t.columns.map((c, ci) => { const w = c.width ? c.width / 7 : Math.min(40, Math.max(8, c.name.length + 2)); return `<col min="${ci + 1}" max="${ci + 1}" width="${w.toFixed(2)}" customWidth="1"/>`; }).join('');
    let buf = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>${cols}</cols><sheetData><row r="1">${t.columns.map((c, ci) => `<c r="${L[ci]}1" t="inlineStr"><is><t>${xesc(c.name)}</t></is></c>`).join('')}</row>`;
    for (let r = 0; r < n; r++) {
      const R = r + 2; let row = `<row r="${R}">`;
      for (let ci = 0; ci < t.columns.length; ci++) {
        const c = t.columns[ci], v = c.values[r], miss = DataTable.isMissing(v);
        const fx = fcols[ci] ? (tpl[ci] ? tpl[ci](r + 2) : toExcel(t, fcols[ci], r, n)) : null;
        if (fx) { row += typeof v === 'number' && !miss ? `<c r="${L[ci]}${R}"><f>${xesc(fx)}</f><v>${v}</v></c>` : `<c r="${L[ci]}${R}" t="str"><f>${xesc(fx)}</f><v>${miss ? '' : xesc(v)}</v></c>`; continue; }
        if (miss) continue;
        row += typeof v === 'number' ? (isFinite(v) ? `<c r="${L[ci]}${R}"><v>${v}</v></c>` : '') : `<c r="${L[ci]}${R}" t="inlineStr"><is><t xml:space="preserve">${xesc(v)}</t></is></c>`;
      }
      buf += row + '</row>';
      if (buf.length > 1 << 20) { yield buf; buf = ''; }
    }
    yield buf + '</sheetData></worksheet>';
  }
  /** the parts of a workbook: [name, iterable of strings] */
  function bigParts(tables) {
    const used = new Set(), info = []; const names = tables.map(t => safeSheet(t.name, used));
    const parts = [
      ['[Content_Types].xml', [`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${tables.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`]],
      ['_rels/.rels', [`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`]],
      ['xl/workbook.xml', [`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${xesc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`]],
      ['xl/_rels/workbook.xml.rels', [`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${tables.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`]],
    ];
    tables.forEach((t, ti) => {
      // formula columns: same rule as the small-file writer (keep the formula when most rows translate)
      const n = t.nrows; let nf = 0; const skipped = [];
      const fcols = t.columns.map(c => {
        if (!c.formula) return null;
        let ok = 0; const probe = Math.min(n, 200); for (let r = 0; r < probe; r++) if (toExcel(t, c.formula, Math.floor(r * n / probe), n)) ok++;
        if (ok < Math.max(1, Math.ceil(probe / 2))) { skipped.push(c.name); return null; }
        nf++; return c.formula;
      });
      parts.push([`xl/worksheets/sheet${ti + 1}.xml`, sheetPieces(t, fcols)]);
      info.push({ t, nf, skipped });
    });
    return { parts, info };
  }
  let CRC_T = null;
  function crc32(c, d) {
    if (!CRC_T) { CRC_T = new Int32Array(256); for (let n = 0; n < 256; n++) { let x = n; for (let k = 0; k < 8; k++) x = x & 1 ? 0xEDB88320 ^ (x >>> 1) : x >>> 1; CRC_T[n] = x; } }
    for (let i = 0; i < d.length; i++) c = CRC_T[(c ^ d[i]) & 255] ^ (c >>> 8);
    return c;
  }
  /** zip with the browser's native deflate (CompressionStream), much faster than a JS deflate */
  async function nativeZip(parts, onProgress) {
    const enc = new TextEncoder(), out = [], cd = []; let off = 0;
    const u16 = v => [v & 255, (v >>> 8) & 255], u32 = v => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
    for (const [name, pieces] of parts) {
      const cs = new CompressionStream('deflate-raw'); const w = cs.writable.getWriter(); const rd = cs.readable.getReader();
      const comp = []; let csize = 0;
      const drain = (async () => { for (;;) { const { value, done } = await rd.read(); if (done) break; comp.push(value); csize += value.length; } })();
      let crc = -1, usize = 0, last = performance.now();
      for (const s of pieces) {
        const d = enc.encode(s); crc = crc32(crc, d); usize += d.length;
        await w.write(d);
        if (performance.now() - last > 80) { onProgress(usize); await new Promise(r => setTimeout(r, 0)); last = performance.now(); }
      }
      await w.close(); await drain;
      crc = (crc ^ -1) >>> 0;
      if (usize > 0xFFFFFFFE || off > 0xFFFFFFFE) throw new Error('The workbook is larger than 4 GB; save as CSV instead.');
      const nb = enc.encode(name);
      const head = Uint8Array.from([...u32(0x04034b50), ...u16(20), ...u16(0x0800), ...u16(8), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(csize), ...u32(usize), ...u16(nb.length), ...u16(0)]);
      out.push(head, nb, ...comp);
      cd.push(Uint8Array.from([...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0800), ...u16(8), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(csize), ...u32(usize), ...u16(nb.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(off)]), nb);
      off += head.length + nb.length + csize;
    }
    const cdSize = cd.reduce((s, x) => s + x.length, 0);
    out.push(...cd, Uint8Array.from([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(parts.length), ...u16(parts.length), ...u32(cdSize), ...u32(off), ...u16(0)]));
    return new Blob(out);
  }
  function fflateZip(parts) {
    const chunks = []; let err = null; const enc = new TextEncoder();
    const zip = new fflate.Zip((e, d) => { if (e) err = e; else chunks.push(d); });
    for (const [name, pieces] of parts) { const f = new fflate.ZipDeflate(name, { level: 1 }); zip.add(f); for (const s of pieces) f.push(enc.encode(s)); f.push(new Uint8Array(0), true); }
    zip.end(); if (err) throw err;
    return new Blob(chunks);
  }
  /** big tables: returns a Promise of { data: Uint8Array, info } */
  async function bigWorkbook(tables, onProgress = () => {}) {
    const { parts, info } = bigParts(tables);
    const blob = typeof CompressionStream !== 'undefined' ? await nativeZip(parts, onProgress) : fflateZip(parts);
    return { data: new Uint8Array(await blob.arrayBuffer()), info };
  }
  const isBig = tables => tables.reduce((s, t) => s + t.nrows * Math.max(1, t.columns.length), 0) > 1500000;
  function workbook(tables) {
    const wb = XLSX.utils.book_new(); const used = new Set(); const info = [];
    for (const t of tables) { const s = sheetFor(t); XLSX.utils.book_append_sheet(wb, s.ws, safeSheet(t.name, used)); info.push({ t, ...s }); }
    return { data: XLSX.write(wb, { type: 'array', bookType: 'xlsx' }), info };
  }
  /** returns info (small tables) or a Promise of info (big tables, written in the background with progress in the status bar) */
  function save(tables, fileName) {
    const done = ({ data, info }) => {
      download(fileName, data instanceof Uint8Array ? data : new Uint8Array(data), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      const nf = info.reduce((a, x) => a + x.nf, 0), sk = info.flatMap(x => x.skipped);
      status(`Saved ${fileName}: ${tables.length} sheet(s)${nf ? `, ${nf} formula column(s) kept as Excel formulas` : ''}${sk.length ? `; saved as values only: ${sk.join(', ')}` : ''}`);
      return info;
    };
    if (isBig(tables) && (typeof CompressionStream !== 'undefined' || typeof fflate !== 'undefined')) {
      status(`Writing ${fileName}…`);
      return bigWorkbook(tables, n => status(`Writing ${fileName}: ${(n / 1e6).toFixed(0)} MB of sheet data…`)).then(done)
        .catch(e => { console.error(e); UI.alert(`Could not write ${esc(fileName)} (${esc(e.message)}). Use Save As CSV instead.`); });
    }
    if (!ready()) return UI.alert('The Excel library could not be loaded (it needs an internet connection the first time). Use Save As CSV instead.', 'Excel unavailable');
    return done(workbook(tables));
  }
  return { ready, readWorkbook, save, workbook, bigWorkbook, toExcel, fromExcel };
})();
