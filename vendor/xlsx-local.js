/* xlsx-local.js - offline XLSX adapter for edu committee PWA v13.3.
   Supports the subset used by this app:
   - readAsync(ArrayBuffer): .xlsx workbook reader for worksheet cells, merged ranges, shared strings, and date-like styles
   - utils.decode_range / encode_cell / aoa_to_sheet / book_new / book_append_sheet
   - writeFile(workbook, filename): simple .xlsx writer for report output
   Notes: legacy binary .xls is not supported offline. */
(function(global){
  'use strict';

  const enc = new TextEncoder();
  const dec = new TextDecoder('utf-8');

  function u16(n){ return [n & 255, (n >>> 8) & 255]; }
  function u32(n){ return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]; }
  function getU16(dv, o){ return dv.getUint16(o, true); }
  function getU32(dv, o){ return dv.getUint32(o, true); }

  const crcTable = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      table[n] = c >>> 0;
    }
    return table;
  })();
  function crc32(bytes){
    let c = 0xFFFFFFFF;
    for (let i=0;i<bytes.length;i++) c = crcTable[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function xmlEscape(v){
    return String(v ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');
  }
  function sheetName(v, idx){
    const s = String(v || `Sheet${idx+1}`).replace(/[\\/?*\[\]:]/g, ' ').trim().slice(0,31);
    return s || `Sheet${idx+1}`;
  }
  function colName(n){
    let s = '';
    n += 1;
    while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
    return s;
  }
  function colIndex(name){
    let n = 0;
    for (const ch of String(name || '').toUpperCase()) {
      const code = ch.charCodeAt(0);
      if (code < 65 || code > 90) break;
      n = n * 26 + (code - 64);
    }
    return Math.max(0, n - 1);
  }
  function cellRef(r,c){ return colName(c) + String(r+1); }
  function encode_cell(pos){ return cellRef(pos.r, pos.c); }
  function decode_cell(ref){
    const m = String(ref || '').match(/^([A-Z]+)(\d+)$/i);
    if (!m) return {r:0,c:0};
    return {c: colIndex(m[1]), r: Math.max(0, Number(m[2]) - 1)};
  }
  function decode_range(ref){
    const parts = String(ref || 'A1').split(':');
    const s = decode_cell(parts[0] || 'A1');
    const e = decode_cell(parts[1] || parts[0] || 'A1');
    return {s, e};
  }
  function isNumber(v){ return typeof v === 'number' && Number.isFinite(v); }

  function findEocd(dv){
    const min = Math.max(0, dv.byteLength - 66000);
    for (let p = dv.byteLength - 22; p >= min; p--) {
      if (getU32(dv,p) === 0x06054b50) return p;
    }
    throw new Error('엑셀 파일 구조를 읽지 못했습니다. .xlsx 파일인지 확인하세요.');
  }
  function parseZipDirectory(buf){
    const dv = new DataView(buf);
    const eocd = findEocd(dv);
    const total = getU16(dv, eocd + 10);
    const cdOffset = getU32(dv, eocd + 16);
    const files = new Map();
    let p = cdOffset;
    for (let i=0; i<total; i++) {
      if (getU32(dv,p) !== 0x02014b50) throw new Error('엑셀 압축 목록을 읽지 못했습니다.');
      const method = getU16(dv, p + 10);
      const compressedSize = getU32(dv, p + 20);
      const uncompressedSize = getU32(dv, p + 24);
      const nameLen = getU16(dv, p + 28);
      const extraLen = getU16(dv, p + 30);
      const commentLen = getU16(dv, p + 32);
      const localOffset = getU32(dv, p + 42);
      const name = dec.decode(new Uint8Array(buf, p + 46, nameLen));
      files.set(name, {name, method, compressedSize, uncompressedSize, localOffset});
      p += 46 + nameLen + extraLen + commentLen;
    }
    return files;
  }
  async function inflateRaw(bytes){
    if (!global.DecompressionStream) throw new Error('이 브라우저는 오프라인 엑셀 압축 해제를 지원하지 않습니다. 최신 Chrome 또는 Edge에서 실행하세요.');
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  async function readZipFile(buf, files, path){
    const info = files.get(path);
    if (!info) return null;
    const dv = new DataView(buf);
    const p = info.localOffset;
    if (getU32(dv,p) !== 0x04034b50) throw new Error(`엑셀 내부 파일을 읽지 못했습니다: ${path}`);
    const nameLen = getU16(dv, p + 26);
    const extraLen = getU16(dv, p + 28);
    const dataStart = p + 30 + nameLen + extraLen;
    const raw = new Uint8Array(buf, dataStart, info.compressedSize);
    if (info.method === 0) return raw;
    if (info.method === 8) return await inflateRaw(raw);
    throw new Error(`지원하지 않는 엑셀 압축 방식입니다: ${info.method}`);
  }
  async function readZipText(buf, files, path){
    const bytes = await readZipFile(buf, files, path);
    return bytes ? dec.decode(bytes) : '';
  }
  function parseXml(text){
    const doc = new DOMParser().parseFromString(text || '<root/>', 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('엑셀 XML 내용을 해석하지 못했습니다.');
    return doc;
  }
  function attr(node, name){ return node ? node.getAttribute(name) : ''; }
  function textContent(node){ return node ? (node.textContent || '') : ''; }
  function all(doc, name){ return Array.from(doc.getElementsByTagName(name)); }
  function normalizeTarget(target){
    let t = String(target || '').replace(/^\//,'').replace(/^\.\//,'');
    if (!t.startsWith('xl/')) t = 'xl/' + t;
    return t.replace(/\/\.?\//g,'/');
  }
  function parseSharedStrings(xmlText){
    if (!xmlText) return [];
    const doc = parseXml(xmlText);
    return all(doc, 'si').map(si => all(si, 't').map(t=>textContent(t)).join(''));
  }
  function parseDateStyles(xmlText){
    const dateNumFmtIds = new Set([14,15,16,17,18,19,20,21,22,27,30,36,45,46,47,50,57]);
    if (!xmlText) return new Set();
    const doc = parseXml(xmlText);
    const custom = new Map();
    all(doc, 'numFmt').forEach(n => custom.set(Number(attr(n,'numFmtId')), attr(n,'formatCode')));
    const styleIds = new Set();
    const cellXfs = all(doc, 'cellXfs')[0];
    const xfs = cellXfs ? Array.from(cellXfs.children).filter(n=>n.tagName.endsWith('xf')) : [];
    xfs.forEach((xf, idx) => {
      const id = Number(attr(xf, 'numFmtId'));
      const code = custom.get(id) || '';
      if (dateNumFmtIds.has(id) || /[ymdhs]\b|\[[hms]\]/i.test(code.replace(/"[^"]*"/g,''))) styleIds.add(idx);
    });
    return styleIds;
  }
  function excelSerialToDate(serial){
    const n = Number(serial);
    if (!Number.isFinite(n)) return '';
    // Excel 1900 date system, including the historical leap-year bug.
    const utc = Math.round((n - 25569) * 86400 * 1000);
    const d = new Date(utc);
    if (Number.isNaN(d.getTime())) return String(serial);
    const pad = x => String(x).padStart(2,'0');
    const date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth()+1)}-${pad(d.getUTCDate())}`;
    const hasTime = Math.abs(n - Math.floor(n)) > 1e-8;
    return hasTime ? `${date} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` : date;
  }
  function cellValue(c, sharedStrings, dateStyleIds){
    const t = attr(c,'t');
    const s = Number(attr(c,'s'));
    if (t === 'inlineStr') return all(c, 't').map(x=>textContent(x)).join('');
    const v = textContent(all(c,'v')[0]);
    if (t === 's') return sharedStrings[Number(v)] ?? '';
    if (t === 'str') return v;
    if (t === 'b') return v === '1' ? 'TRUE' : 'FALSE';
    if (v === '') return '';
    if (dateStyleIds.has(s)) return excelSerialToDate(v);
    const num = Number(v);
    return Number.isFinite(num) ? num : v;
  }
  function sheetXmlToSheet(xmlText, sharedStrings, dateStyleIds){
    const doc = parseXml(xmlText);
    const sheet = {};
    let maxR = 0, maxC = 0;
    all(doc, 'c').forEach(c => {
      const ref = attr(c,'r');
      if (!ref) return;
      const pos = decode_cell(ref);
      maxR = Math.max(maxR, pos.r);
      maxC = Math.max(maxC, pos.c);
      const value = cellValue(c, sharedStrings, dateStyleIds);
      sheet[ref] = {v:value, w:String(value ?? '')};
    });
    const dim = all(doc, 'dimension')[0];
    sheet['!ref'] = attr(dim, 'ref') || `A1:${encode_cell({r:maxR,c:maxC})}`;
    sheet['!merges'] = all(doc, 'mergeCell').map(m => decode_range(attr(m,'ref')));
    return sheet;
  }
  async function readAsync(data, opts){
    const buf = data instanceof ArrayBuffer ? data : data.buffer;
    const files = parseZipDirectory(buf);
    const workbookText = await readZipText(buf, files, 'xl/workbook.xml');
    const relsText = await readZipText(buf, files, 'xl/_rels/workbook.xml.rels');
    if (!workbookText || !relsText) throw new Error('엑셀 통합문서 정보를 찾지 못했습니다.');
    const sharedStrings = parseSharedStrings(await readZipText(buf, files, 'xl/sharedStrings.xml'));
    const dateStyleIds = parseDateStyles(await readZipText(buf, files, 'xl/styles.xml'));
    const workbookDoc = parseXml(workbookText);
    const relsDoc = parseXml(relsText);
    const relMap = new Map(all(relsDoc, 'Relationship').map(r => [attr(r,'Id'), normalizeTarget(attr(r,'Target'))]));
    const wb = {SheetNames:[], Sheets:{}};
    for (const sheetNode of all(workbookDoc, 'sheet')) {
      const name = attr(sheetNode,'name') || `Sheet${wb.SheetNames.length+1}`;
      const rid = attr(sheetNode,'r:id') || attr(sheetNode,'id');
      const target = relMap.get(rid);
      if (!target) continue;
      const sheetText = await readZipText(buf, files, target);
      if (!sheetText) continue;
      const sh = sheetXmlToSheet(sheetText, sharedStrings, dateStyleIds);
      wb.SheetNames.push(name);
      wb.Sheets[name] = sh;
    }
    return wb;
  }

  function aoa_to_sheet(aoa){
    const rows = Array.isArray(aoa) ? aoa : [];
    const sheet = {__aoa: rows};
    let maxR = 0, maxC = 0;
    rows.forEach((row, r) => {
      const arr = Array.isArray(row) ? row : [];
      maxR = Math.max(maxR, r);
      arr.forEach((v,c) => {
        maxC = Math.max(maxC, c);
        if (v === null || v === undefined || v === '') return;
        sheet[encode_cell({r,c})] = {v, w:String(v)};
      });
    });
    sheet['!ref'] = rows.length ? `A1:${encode_cell({r:maxR,c:maxC})}` : 'A1';
    return sheet;
  }
  function aoaToSheetXml(aoa){
    const rows = Array.isArray(aoa) ? aoa : [];
    let maxC = 0;
    const rowXml = rows.map((row, r) => {
      const arr = Array.isArray(row) ? row : [];
      maxC = Math.max(maxC, arr.length);
      const cells = arr.map((v,c) => {
        if (v === null || v === undefined || v === '') return '';
        const ref = cellRef(r,c);
        if (isNumber(v)) return `<c r="${ref}"><v>${v}</v></c>`;
        return `<c r="${ref}" t="inlineStr"><is><t>${xmlEscape(v)}</t></is></c>`;
      }).join('');
      return `<row r="${r+1}">${cells}</row>`;
    }).join('');
    const dim = rows.length && maxC ? `A1:${cellRef(rows.length-1, maxC-1)}` : 'A1';
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><dimension ref="${dim}"/><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="18"/><sheetData>${rowXml}</sheetData></worksheet>`;
  }
  function buildZip(files){
    const chunks = [];
    const central = [];
    let offset = 0;
    const now = new Date();
    const dosTime = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | (Math.floor(now.getSeconds()/2) & 31);
    const dosDate = (((now.getFullYear() - 1980) & 127) << 9) | (((now.getMonth()+1) & 15) << 5) | (now.getDate() & 31);
    for (const file of files) {
      const nameBytes = enc.encode(file.name);
      const data = enc.encode(file.content);
      const crc = crc32(data);
      const local = new Uint8Array([
        ...u32(0x04034b50), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(dosTime), ...u16(dosDate),
        ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(nameBytes.length), ...u16(0)
      ]);
      chunks.push(local, nameBytes, data);
      central.push({nameBytes, crc, size:data.length, offset, dosTime, dosDate});
      offset += local.length + nameBytes.length + data.length;
    }
    const cdStart = offset;
    for (const f of central) {
      const cent = new Uint8Array([
        ...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(f.dosTime), ...u16(f.dosDate),
        ...u32(f.crc), ...u32(f.size), ...u32(f.size), ...u16(f.nameBytes.length), ...u16(0), ...u16(0),
        ...u16(0), ...u16(0), ...u32(0), ...u32(f.offset)
      ]);
      chunks.push(cent, f.nameBytes);
      offset += cent.length + f.nameBytes.length;
    }
    const cdSize = offset - cdStart;
    chunks.push(new Uint8Array([
      ...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(central.length), ...u16(central.length),
      ...u32(cdSize), ...u32(cdStart), ...u16(0)
    ]));
    return new Blob(chunks, {type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
  }
  function workbookXml(wb){
    const sheets = wb.SheetNames.map((name, i) => `<sheet name="${xmlEscape(sheetName(name,i))}" sheetId="${i+1}" r:id="rId${i+1}"/>`).join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets}</sheets></workbook>`;
  }
  function workbookRels(wb){
    const rels = wb.SheetNames.map((name,i)=>`<Relationship Id="rId${i+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i+1}.xml"/>`).join('') + `<Relationship Id="rId${wb.SheetNames.length+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`;
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`;
  }
  function contentTypes(wb){
    const sheets = wb.SheetNames.map((_,i)=>`<Override PartName="/xl/worksheets/sheet${i+1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`;
  }
  function stylesXml(){
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="맑은 고딕"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  }
  function buildXlsxBlob(wb){
    const files = [
      {name:'[Content_Types].xml', content:contentTypes(wb)},
      {name:'_rels/.rels', content:'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'},
      {name:'xl/workbook.xml', content:workbookXml(wb)},
      {name:'xl/_rels/workbook.xml.rels', content:workbookRels(wb)},
      {name:'xl/styles.xml', content:stylesXml()}
    ];
    wb.SheetNames.forEach((name,i)=>files.push({name:`xl/worksheets/sheet${i+1}.xml`, content:aoaToSheetXml(wb.Sheets[name].__aoa || [])}));
    return buildZip(files);
  }
  function downloadBlob(blob, filename){
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename || 'workbook.xlsx';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(()=>URL.revokeObjectURL(a.href), 1000);
  }

  global.XLSX = {
    __localReader: true,
    __lite: false,
    readAsync,
    read(){ throw new Error('이 오프라인 모듈은 비동기 readAsync 방식으로 XLSX를 읽습니다.'); },
    utils: {
      book_new(){ return {SheetNames:[], Sheets:{}}; },
      aoa_to_sheet,
      book_append_sheet(wb, ws, name){ const nm = sheetName(name, wb.SheetNames.length); wb.SheetNames.push(nm); wb.Sheets[nm] = ws; },
      encode_cell,
      decode_cell,
      decode_range
    },
    writeFile(wb, filename){ downloadBlob(buildXlsxBlob(wb), filename); }
  };
})(window);
