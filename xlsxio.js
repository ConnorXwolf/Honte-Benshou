// 本手-棋力追蹤：101 做題數據的 xlsx 匯出／匯入。
// 不依賴外部函式庫：用瀏覽器內建的 CompressionStream / DecompressionStream 讀寫 xlsx（zip + XML）。
// window.WQXlsx：write(sheets) / read(buffer)；window.WQData：toBook(...) / fromBook(...)
(function (G) {
  'use strict';
  const enc = new TextEncoder(), dec = new TextDecoder();

  // ---------- zip ----------
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = u => { let c = 0xFFFFFFFF; for (let i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  async function pipe(u, stream) {
    const out = new Response(new Blob([u]).stream().pipeThrough(stream));
    return new Uint8Array(await out.arrayBuffer());
  }
  const deflate = u => pipe(u, new CompressionStream('deflate-raw'));
  const inflate = u => pipe(u, new DecompressionStream('deflate-raw'));

  async function zip(files) { // files: [{name, data: Uint8Array}]
    const parts = [], central = []; let off = 0;
    for (const f of files) {
      const name = enc.encode(f.name), crc = crc32(f.data);
      let body = f.data, method = 0;
      if (typeof CompressionStream !== 'undefined') { body = await deflate(f.data); method = 8; }
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, method, true);
      h.setUint16(10, 0, true); h.setUint16(12, 0x21, true); h.setUint32(14, crc, true);
      h.setUint32(18, body.length, true); h.setUint32(22, f.data.length, true); h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, method, true);
      c.setUint16(12, 0, true); c.setUint16(14, 0x21, true); c.setUint32(16, crc, true); c.setUint32(20, body.length, true); c.setUint32(24, f.data.length, true);
      c.setUint16(28, name.length, true); c.setUint32(42, off, true);
      parts.push(new Uint8Array(h.buffer), name, body);
      central.push(new Uint8Array(c.buffer), name);
      off += 30 + name.length + body.length;
    }
    const csize = central.reduce((a, x) => a + x.length, 0);
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, csize, true); e.setUint32(16, off, true);
    return concat(parts.concat(central, [new Uint8Array(e.buffer)]));
  }
  function concat(arr) { const n = arr.reduce((a, x) => a + x.length, 0), out = new Uint8Array(n); let o = 0; for (const x of arr) { out.set(x, o); o += x.length; } return out; }

  async function unzip(buf) { // → { name: Uint8Array }
    const u = new Uint8Array(buf), v = new DataView(u.buffer, u.byteOffset, u.byteLength);
    let eocd = -1;
    for (let i = u.length - 22; i >= Math.max(0, u.length - 65557); i--) if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('這不是 xlsx 檔（讀不到壓縮檔結構）。');
    const count = v.getUint16(eocd + 10, true); let p = v.getUint32(eocd + 16, true);
    const out = {};
    for (let k = 0; k < count; k++) {
      if (v.getUint32(p, true) !== 0x02014b50) throw new Error('xlsx 檔已損壞。');
      const method = v.getUint16(p + 10, true), csize = v.getUint32(p + 20, true), nlen = v.getUint16(p + 28, true),
        xlen = v.getUint16(p + 30, true), clen = v.getUint16(p + 32, true), loc = v.getUint32(p + 42, true);
      const name = dec.decode(u.subarray(p + 46, p + 46 + nlen));
      p += 46 + nlen + xlen + clen;
      if (!/^(\[Content_Types\]\.xml|_rels\/.*|xl\/(workbook\.xml|sharedStrings\.xml|_rels\/workbook\.xml\.rels|worksheets\/[^/]+\.xml))$/.test(name)) continue;
      const start = loc + 30 + v.getUint16(loc + 26, true) + v.getUint16(loc + 28, true), raw = u.subarray(start, start + csize);
      if (method === 0) out[name] = raw;
      else if (method === 8) out[name] = await inflate(raw);
      else throw new Error('不支援這種 xlsx 壓縮方式。');
    }
    return out;
  }

  // ---------- XML ----------
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  const unesc = s => s.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[e.toLowerCase()];
  });
  const attr = (tag, a) => { const m = new RegExp('\\s' + a + '="([^"]*)"').exec(tag); return m ? unesc(m[1]) : null; };
  const textRuns = x => { let s = ''; const re = /<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>|<(?:\w+:)?t(?:\s[^>]*)?\/>/g; let m;
    while ((m = re.exec(x))) s += m[1] ? unesc(m[1]) : '';
    return s; };
  const colNo = ref => { let n = 0; for (const ch of ref.replace(/\d+$/, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
  const colName = i => { let s = ''; i++; while (i > 0) { const r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26); } return s; };

  // ---------- xlsx ----------
  // sheets: [{ name, rows: [[cell]] }]；cell 是字串、數字、布林或 null
  async function write(sheets) {
    const files = [];
    const add = (name, s) => files.push({ name, data: enc.encode(s) });
    const H = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
    add('[Content_Types].xml', H + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheets.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') + '</Types>');
    add('_rels/.rels', H + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
    add('xl/workbook.xml', H + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
      sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets></workbook>');
    add('xl/_rels/workbook.xml.rels', H + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
      `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
    add('xl/styles.xml', H + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>');
    sheets.forEach((s, i) => {
      const rows = s.rows.map((r, ri) => '<row r="' + (ri + 1) + '">' + r.map((v, ci) => {
        if (v == null || v === '') return '';
        const ref = colName(ci) + (ri + 1), st = ri === 0 && s.header !== false ? ' s="1"' : '';
        if (typeof v === 'number' && isFinite(v)) return `<c r="${ref}"${st}><v>${v}</v></c>`;
        if (typeof v === 'boolean') return `<c r="${ref}"${st} t="b"><v>${v ? 1 : 0}</v></c>`;
        return `<c r="${ref}"${st} t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
      }).join('') + '</row>').join('');
      const widths = s.widths ? '<cols>' + s.widths.map((w, ci) => `<col min="${ci + 1}" max="${ci + 1}" width="${w}" customWidth="1"/>`).join('') + '</cols>' : '';
      const freeze = s.header !== false ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' : '';
      add(`xl/worksheets/sheet${i + 1}.xml`, H + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' + freeze + widths + '<sheetData>' + rows + '</sheetData></worksheet>');
    });
    return zip(files);
  }

  // → { 工作表名稱: [[cell]] }；數字保留為數字，文字為字串
  async function read(buf) {
    const f = await unzip(buf), txt = n => f[n] ? dec.decode(f[n]) : null;
    const wb = txt('xl/workbook.xml');
    if (!wb) throw new Error('這不是 xlsx 檔（找不到活頁簿）。請用 Excel 或 Google 試算表「下載 → Microsoft Excel (.xlsx)」。');
    const rels = {}; (txt('xl/_rels/workbook.xml.rels') || '').replace(/<Relationship\b[^>]*>/g, t => { rels[attr(t, 'Id')] = attr(t, 'Target'); return t; });
    const ss = []; const sst = txt('xl/sharedStrings.xml');
    if (sst) { const re = /<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>|<(?:\w+:)?si\/>/g; let m; while ((m = re.exec(sst))) ss.push(m[1] ? textRuns(m[1].replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, '')) : ''); }
    const out = {}, sheetTags = wb.match(/<(?:\w+:)?sheet\b[^>]*>/g) || [];
    for (const t of sheetTags) {
      const name = attr(t, 'name'), rid = attr(t, 'r:id'); let target = rels[rid]; if (!target) continue;
      target = target.replace(/^\//, '').replace(/^(?!xl\/)/, 'xl/');
      const x = txt(target); if (x == null) continue;
      const rows = [];
      const rowRe = /<(?:\w+:)?row\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?row>/g; let rm, autoR = 0;
      while ((rm = rowRe.exec(x))) {
        const rAttr = attr(' ' + rm[1], 'r'); const ri = rAttr ? Number(rAttr) - 1 : autoR; autoR = ri + 1;
        const row = []; const cRe = /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g; let cm, autoC = 0;
        while ((cm = cRe.exec(rm[2]))) {
          const a = ' ' + cm[1], ref = attr(a, 'r'), ci = ref ? colNo(ref) : autoC; autoC = ci + 1;
          const type = attr(a, 't'), body = cm[2] || '';
          const vm = /<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/.exec(body), v = vm ? unesc(vm[1]) : null;
          let val = null;
          if (type === 's') val = v == null ? null : ss[Number(v)];
          else if (type === 'inlineStr') val = textRuns(body);
          else if (type === 'str' || type === 'e') val = v;
          else if (type === 'b') val = v === '1';
          else if (v != null && v !== '') val = Number(v);
          row[ci] = val;
        }
        rows[ri] = row;
      }
      out[name] = Array.from(rows, r => r || []);
    }
    return out;
  }

  // ---------- 本手資料 ↔ 表格 ----------
  const pad = n => String(n).padStart(2, '0');
  const serialDate = n => { const d = new Date(Math.round((n - 25569) * 864e5)); return d; };
  const isoOf = v => {
    if (v == null || v === '') return null;
    if (typeof v === 'number') { if (v < 20000 || v > 80000) return null; const d = serialDate(v); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
    const m = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/.exec(String(v).trim());
    return m ? m[1] + '-' + pad(m[2]) + '-' + pad(m[3]) : null;
  };
  const dtOf = v => {
    if (v == null || v === '') return null;
    if (typeof v === 'number') { const d = serialDate(v); return d.getUTCFullYear() + '/' + pad(d.getUTCMonth() + 1) + '/' + pad(d.getUTCDate()) + ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()); }
    const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/.exec(String(v).trim());
    return m ? m[1] + '/' + pad(m[2]) + '/' + pad(m[3]) + (m[4] ? ' ' + pad(m[4]) + ':' + m[5] : '') : String(v).trim();
  };
  const int = v => { if (v == null || v === '') return null; const n = Number(String(v).replace(/[,\s]/g, '')); return isFinite(n) && Math.floor(n) === n ? n : null; };
  const num = v => { if (v == null || v === '') return null; const n = Number(String(v).replace(/[,\s%]/g, '')); return isFinite(n) ? n : null; };
  const str = v => v == null ? '' : String(v).trim();
  const okOf = v => {
    if (v === true || v === 1) return true; if (v === false || v === 0) return false;
    const s = str(v).toUpperCase();
    if (['1', '對', '对', '正確', 'O', '○', '✓', 'TRUE', 'Y', 'YES'].includes(s)) return true;
    if (['0', '錯', '错', '錯誤', 'X', '×', '✗', 'FALSE', 'N', 'NO'].includes(s)) return false;
    return null;
  };
  const firstOf = v => {
    if (v === true || v === 1) return true; if (v === false || v === 0) return false;
    const s = str(v); if (s === '1' || /黑/.test(s)) return true; if (s === '0' || /白/.test(s)) return false; return null;
  };
  const lvOf = v => { const m = /^(\d{1,2})\s*([KDkd級级段])/.exec(str(v)); if (!m) return null; return m[1] + (/[Kk級级]/.test(m[2]) ? 'K' : 'D'); };
  const BASE_TYPES = ['死活', '對殺', '吃子', '官子', '手筋'];
  const rawType = v => { const s = str(v).replace(/题/g, '題'); if (!s) return null; return BASE_TYPES.includes(s) ? s + '題' : s; };

  const A_COLS = [['task_id', '作業ID'], ['idx', '題序'], ['problem_id', '題號'], ['publicid', '公開題號'], ['task_day', '作業日期'], ['task_name', '作業名稱'], ['difficulty', '作業難度'],
    ['levelname', '題目等級'], ['qtypename', '題型'], ['blackfirst', '先手'], ['ok', '對錯'], ['sec', '用時(秒)'], ['ov_levelname', '自訂等級'], ['ov_qtypename', '自訂題型'], ['url', '題目連結']];
  const T_COLS = [['id', '作業ID'], ['task_day', '作業日期'], ['submitted', '完成時間'], ['name', '作業名稱'], ['difficulty', '難度'], ['n', '題數'], ['n_ok', '答對數'], ['score', '網站得分'], ['cost_sec', '總用時(秒)'], ['upageid', '作業頁編號']];
  const SHEET_A = '逐題紀錄', SHEET_T = '作業', SHEET_INFO = '說明';

  function toBook(rows, tasks, meta) {
    meta = meta || {};
    const aRows = rows.slice().sort((a, b) => (a.task_day < b.task_day ? -1 : a.task_day > b.task_day ? 1 : 0) || a.task_id - b.task_id || a.idx - b.idx).map(r => A_COLS.map(([k]) => {
      if (k === 'ok') return r.ok ? '對' : '錯';
      if (k === 'blackfirst') return r.blackfirst === true ? '黑先' : r.blackfirst === false ? '白先' : '';
      if (k === 'url') return r.publicid ? `https://www.101weiqi.com/q/${r.publicid}/` : '';
      const v = r[k]; return v == null ? '' : v;
    }));
    const tRows = (tasks || []).slice().sort((a, b) => (a.task_day < b.task_day ? -1 : a.task_day > b.task_day ? 1 : 0) || a.id - b.id)
      .map(t => T_COLS.map(([k]) => { const v = t[k]; if (k === 'score' && v != null && v !== '') return Number(v); return v == null ? '' : v; }));
    const days = rows.map(r => r.task_day).filter(Boolean).sort();
    const info = [['項目', '內容'], ['匯出時間', meta.exportedAt || ''], ['101 帳號', meta.wq || ''], ['作業份數', tRows.length], ['做題題數', aRows.length],
      ['日期範圍', days.length ? days[0] + ' ～ ' + days[days.length - 1] : ''], ['', ''],
      ['說明', '「逐題紀錄」一列一題；「作業」一列一份作業。匯入本手時用「作業ID＋題序」判斷是否重複，已存在的紀錄會略過，不會覆蓋。'],
      ['欄位', '對錯填「對／錯」或 1／0；先手填「黑先／白先」；作業日期用 YYYY-MM-DD。'],
      ['自訂等級／自訂題型', '你在本手按「修改分類」改過的分類。匯入時只補上還沒有修改過的題目。']];
    return [
      { name: SHEET_A, rows: [A_COLS.map(c => c[1])].concat(aRows), widths: [10, 6, 10, 10, 12, 22, 9, 9, 9, 6, 6, 9, 9, 9, 34] },
      { name: SHEET_T, rows: [T_COLS.map(c => c[1])].concat(tRows), widths: [10, 12, 18, 24, 8, 6, 7, 8, 10, 10] },
      { name: SHEET_INFO, rows: info, widths: [18, 80] }
    ];
  }

  const normH = h => str(h).replace(/[（(]/g, '(').replace(/[）)]/g, ')').replace(/\s+/g, '').toLowerCase();
  const ALIAS = {
    task_id: ['作業id', 'task_id', 'taskid'], idx: ['題序', 'idx', '第幾題'], problem_id: ['題號', 'problem_id', '題目id', '題號(內部編號)'],
    publicid: ['公開題號', 'publicid'], task_day: ['作業日期', 'task_day', '日期'], task_name: ['作業名稱', '作業本名稱', 'task_name'],
    difficulty: ['作業難度', '難度', 'difficulty'], levelname: ['題目等級', '等級', 'levelname'], qtypename: ['題型', '101題型', 'qtypename'],
    blackfirst: ['先手', '先手(1=黑先)', 'blackfirst'], ok: ['對錯', '對錯(1=對)', 'ok', '結果'], sec: ['用時(秒)', '秒數', 'sec', '用時', '思考時間(秒)'],
    ov_levelname: ['自訂等級', 'ov_levelname'], ov_qtypename: ['自訂題型', 'ov_qtypename'], combo: ['組合'],
    submitted: ['完成時間', 'submitted'], name: ['作業名稱', '作業本名稱', 'name'], n: ['題數', 'n'], n_ok: ['答對數', 'n_ok'], score: ['網站得分', '得分', 'score'],
    cost_sec: ['總用時(秒)', '作業總用時(秒)', 'cost_sec'], upageid: ['作業頁編號', 'upageid']
  };
  const colMap = header => { const h = header.map(normH), m = {}; for (const [k, al] of Object.entries(ALIAS)) { const i = h.findIndex(x => al.includes(x)); if (i >= 0) m[k] = i; } return m; };
  // 找表頭：前 5 列中第一個含有「作業ID」的列
  const findHeader = rows => { for (let i = 0; i < Math.min(5, rows.length); i++) { const m = colMap(rows[i] || []); if (m.task_id != null) return { at: i, m }; } return null; };

  // book: read() 的結果 → { attempts, tasks, problems, overrides, format, warnings, sheetA, sheetT }
  function fromBook(book) {
    const names = Object.keys(book); let A = null, T = null;
    for (const n of names) {
      const h = findHeader(book[n]); if (!h) continue;
      const m = h.m;
      if (!A && m.idx != null && m.problem_id != null && m.ok != null) A = { name: n, at: h.at, m };
      else if (!T && m.idx == null && m.task_day != null) T = { name: n, at: h.at, m };
    }
    if (!A) throw new Error('找不到逐題紀錄：需要一個工作表，表頭含有「作業ID、題序、題號、對錯」。');
    const warn = [], bad = { ok: 0, key: 0, day: 0, dup: 0 };
    const tInfo = new Map();
    if (T) for (const r of book[T.name].slice(T.at + 1)) {
      const g = k => T.m[k] == null ? null : r[T.m[k]];
      const id = int(g('task_id')); if (id == null) continue;
      tInfo.set(id, { id, task_day: isoOf(g('task_day')), submitted: g('submitted') == null ? null : dtOf(g('submitted')), name: str(g('name')) || null,
        difficulty: str(g('difficulty')) || null, n: int(g('n')), n_ok: int(g('n_ok')), score: num(g('score')), cost_sec: int(g('cost_sec')), upageid: int(g('upageid')) });
    }
    const seen = new Map(), problems = new Map(), overrides = new Map();
    for (const r of book[A.name].slice(A.at + 1)) {
      const g = k => A.m[k] == null ? null : r[A.m[k]];
      if (!r || r.every(x => x == null || x === '')) continue;
      const task_id = int(g('task_id')), idx = int(g('idx')), problem_id = int(g('problem_id'));
      if (task_id == null || idx == null || problem_id == null) { bad.key++; continue; }
      const ok = okOf(g('ok')); if (ok == null) { bad.ok++; continue; }
      const ti = tInfo.get(task_id), task_day = isoOf(g('task_day')) || (ti && ti.task_day);
      if (!task_day) { bad.day++; continue; }
      const key = task_id + '|' + idx; if (seen.has(key)) { bad.dup++; continue; }
      const sec = Math.max(0, Math.round(num(g('sec')) || 0));
      const levelname = lvOf(g('levelname')) || lvOf(g('combo'));
      const a = { task_id, idx, problem_id, ok, sec, task_day, task_name: str(g('task_name')) || null, difficulty: str(g('difficulty')) || null,
        publicid: int(g('publicid')), levelname, qtypename: rawType(g('qtypename')), blackfirst: firstOf(g('blackfirst')) };
      seen.set(key, a);
      if (!problems.has(problem_id) && (a.publicid != null || a.levelname || a.qtypename || a.blackfirst != null))
        problems.set(problem_id, { id: problem_id, publicid: a.publicid, levelname: a.levelname, qtypename: a.qtypename, blackfirst: a.blackfirst });
      const ol = lvOf(g('ov_levelname')), oq = rawType(g('ov_qtypename'));
      if ((ol || oq) && !overrides.has(problem_id)) overrides.set(problem_id, { problem_id, levelname: ol, qtypename: oq });
    }
    const attempts = [...seen.values()];
    // 題目等級／題型只在本手匯出格式時寫進共用的題目表；其他表格的「組合／題型」常是自己的分類，不是 101 標示的題目資訊
    const own = A.name === SHEET_A;
    const probs = [...problems.values()].map(p => own ? p : { id: p.id, publicid: p.publicid, levelname: null, qtypename: null, blackfirst: p.blackfirst })
      .filter(p => p.publicid != null || p.levelname || p.qtypename || p.blackfirst != null);
    // 作業：表格裡有就用表格的，沒有就由逐題加總
    const byTask = new Map(); for (const a of attempts) { if (!byTask.has(a.task_id)) byTask.set(a.task_id, []); byTask.get(a.task_id).push(a); }
    const tasks = [...byTask.entries()].map(([id, arr]) => {
      const ti = tInfo.get(id) || {}, f = arr[0];
      return { id, task_day: ti.task_day || f.task_day, submitted: ti.submitted || null, name: ti.name || f.task_name, difficulty: ti.difficulty || f.difficulty,
        n: ti.n != null ? ti.n : arr.length, n_ok: ti.n_ok != null ? ti.n_ok : arr.filter(x => x.ok).length,
        score: ti.score != null ? ti.score : null, cost_sec: ti.cost_sec != null ? ti.cost_sec : arr.reduce((s, x) => s + x.sec, 0), upageid: ti.upageid != null ? ti.upageid : null };
    });
    if (bad.key) warn.push(bad.key + ' 列缺少作業ID／題序／題號，已略過');
    if (bad.ok) warn.push(bad.ok + ' 列的對錯看不懂，已略過');
    if (bad.day) warn.push(bad.day + ' 列沒有作業日期，已略過');
    if (bad.dup) warn.push(bad.dup + ' 列在檔案裡重複出現，只算一次');
    const format = own ? '本手匯出格式' : A.name === '逐題明細' ? '「101圍棋作業統計」試算表格式' : '自訂表格';
    if (!own) warn.push('這個格式的等級與題型是表格自己的分類，不會當成 101 的題目資訊寫入；本手還沒有資料的題目會用作業難度當等級');
    return { attempts, tasks, problems: probs, overrides: [...overrides.values()], format, warnings: warn, sheetA: A.name, sheetT: T ? T.name : null };
  }

  G.WQXlsx = { write, read, zip, unzip };
  G.WQData = { toBook, fromBook, isoOf, okOf };
})(typeof window !== 'undefined' ? window : globalThis);
