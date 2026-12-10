import {MAX_DOCUMENT_BYTES, MAX_DOCUMENT_TEXT} from './attachments.js';

const MAX_OFFICE_ENTRIES = 10_000;
const MAX_OFFICE_PART_BYTES = 8 * 1024 * 1024;
const MAX_OFFICE_XML_BYTES = 64 * 1024 * 1024;
const MAX_WORKSHEETS = 512;
const MAX_PDF_PAGES = 1000;
const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/';
const WORD_NAMESPACE = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const SHEET_NAMESPACE = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const PACKAGE_RELATIONSHIPS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE_RELATIONSHIPS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const STRICT_OFFICE = 'http://purl.oclc.org/ooxml/';

function checkTextSize(length) {
  if (length > MAX_DOCUMENT_TEXT) {
    throw Error('Der extrahierte Text ist größer als ' + MAX_DOCUMENT_TEXT.toLocaleString('de-DE') + ' Zeichen.');
  }
}

function limitedText() {
  const parts = [];
  let length = 0;
  return {
    add(text) {
      if (!text) return;
      checkTextSize(length + text.length);
      length += text.length;
      parts.push(text);
    },
    get length() { return length; },
    toString() { return parts.join(''); }
  };
}

export function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function openOfficeArchive(buffer) {
  const data = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const invalid = () => Error('Ungültiges oder nicht unterstütztes Office-Archiv.');
  const earliest = Math.max(0, data.length - 65557);
  let end = data.length - 22;
  for (; end >= earliest; end--) {
    if (view.getUint32(end, true) === 0x06054b50 && end + 22 + view.getUint16(end + 20, true) === data.length) break;
  }
  if (end < earliest || view.getUint32(end + 4, true) !== 0) throw invalid();
  const count = view.getUint16(end + 10, true);
  if (count !== view.getUint16(end + 8, true)) throw invalid();
  if (count > MAX_OFFICE_ENTRIES) throw Error('Das Office-Archiv enthält mehr als 10.000 Einträge.');
  const start = view.getUint32(end + 16, true);
  const directoryEnd = start + view.getUint32(end + 12, true);
  if (directoryEnd > end) throw invalid();
  const entries = new Map();
  const utf8 = new TextDecoder();
  let cursor = start;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > directoryEnd || view.getUint32(cursor, true) !== 0x02014b50) throw invalid();
    if (view.getUint16(cursor + 34, true) !== 0) throw invalid();
    const nameSize = view.getUint16(cursor + 28, true);
    const next = cursor + 46 + nameSize + view.getUint16(cursor + 30, true) + view.getUint16(cursor + 32, true);
    if (next > directoryEnd) throw invalid();
    const name = utf8.decode(data.subarray(cursor + 46, cursor + 46 + nameSize));
    if (entries.has(name)) throw invalid();
    entries.set(name, cursor);
    cursor = next;
  }
  if (cursor !== directoryEnd) throw invalid();
  let expandedBytes = 0;
  return async function readXml(name) {
    const entry = entries.get(name);
    if (entry === undefined) return null;
    const method = view.getUint16(entry + 10, true);
    const flags = view.getUint16(entry + 8, true);
    const packedSize = view.getUint32(entry + 20, true);
    const size = view.getUint32(entry + 24, true);
    const offset = view.getUint32(entry + 42, true);
    if (flags & 1) throw Error('Verschlüsselte Office-Dateien werden nicht unterstützt.');
    if (size > MAX_OFFICE_PART_BYTES) throw Error('Ein entpackter Office-XML-Teil ist größer als 8 MiB.');
    expandedBytes += size;
    if (expandedBytes > MAX_OFFICE_XML_BYTES) throw Error('Der entpackte Office-XML-Inhalt ist größer als 64 MiB.');
    if (offset + 30 > start || view.getUint32(offset, true) !== 0x04034b50 ||
        view.getUint16(offset + 6, true) !== flags || view.getUint16(offset + 8, true) !== method) throw invalid();
    const nameEnd = offset + 30 + view.getUint16(offset + 26, true);
    const part = nameEnd + view.getUint16(offset + 28, true);
    if (part + packedSize > start || utf8.decode(data.subarray(offset + 30, nameEnd)) !== name) throw invalid();
    let result = data.subarray(part, part + packedSize);
    if (method === 8) {
      let decompressor;
      try { decompressor = new DecompressionStream('deflate-raw'); }
      catch { throw Error('Dieser Browser kann komprimierte Office-Dateien nicht lesen.'); }
      const reader = new Blob([result]).stream().pipeThrough(decompressor).getReader();
      result = new Uint8Array(size);
      let written = 0;
      try {
        for (;;) {
          const {done, value} = await reader.read();
          if (done) break;
          if (written + value.length > result.length) throw invalid();
          result.set(value, written);
          written += value.length;
        }
        if (written !== size) throw invalid();
      } finally {
        await reader.cancel().catch(() => {});
      }
    } else if (method !== 0) {
      throw invalid();
    }
    if (result.length !== size || crc32(result) !== view.getUint32(entry + 16, true)) throw invalid();
    const encoding = result[0] === 255 && result[1] === 254 ? 'utf-16le'
      : result[0] === 254 && result[1] === 255 ? 'utf-16be' : 'utf-8';
    const xmlText = new TextDecoder(encoding, {fatal: true}).decode(result);
    if (/<!DOCTYPE|<!ENTITY/i.test(xmlText)) throw invalid();
    const documentXml = new DOMParser().parseFromString(xmlText, 'application/xml');
    if (documentXml.querySelector('parsererror')) throw invalid();
    return documentXml;
  };
}

function officeNamespace(documentXml, root, transitional, strict) {
  const element = documentXml?.documentElement;
  return element?.localName === root && (element.namespaceURI === transitional || element.namespaceURI === strict)
    ? element.namespaceURI : null;
}

const officeElements = (node, namespace, tag) => node?.getElementsByTagNameNS(namespace, tag) || [];

function spreadsheetText(node, namespace) {
  const text = limitedText();
  for (const child of node?.children || []) {
    if (child.namespaceURI !== namespace) continue;
    if (child.localName === 't') text.add(child.textContent);
    if (child.localName === 'r') text.add(officeElements(child, namespace, 't')[0]?.textContent);
  }
  return text.toString();
}

async function wordFileText(readXml) {
  const documentXml = await readXml('word/document.xml');
  const namespace = officeNamespace(documentXml, 'document', WORD_NAMESPACE, STRICT_OFFICE + 'wordprocessingml/main');
  const body = namespace && officeElements(documentXml, namespace, 'body')[0];
  if (!body) throw Error('Kein Word-Hauptdokument gefunden.');
  const text = limitedText();
  for (const paragraph of officeElements(body, namespace, 'p')) {
    const content = documentXml.createTreeWalker(paragraph, NodeFilter.SHOW_ELEMENT, element => {
      if (element.namespaceURI !== namespace) return NodeFilter.FILTER_SKIP;
      if (element.localName === 'p') return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    });
    const line = limitedText();
    for (let element = content.nextNode(); element; element = content.nextNode()) {
      if (element.localName === 't') line.add(element.textContent);
      if (element.localName === 'tab') line.add('\t');
      if (element.localName === 'br' || element.localName === 'cr') line.add('\n');
    }
    const paragraphText = line.toString();
    if (!paragraphText.trim()) continue;
    if (text.length) text.add('\n');
    text.add(paragraphText);
  }
  return text.toString();
}

async function spreadsheetFileText(readXml) {
  const workbook = await readXml('xl/workbook.xml');
  const workbookRels = await readXml('xl/_rels/workbook.xml.rels');
  const namespace = officeNamespace(workbook, 'workbook', SHEET_NAMESPACE, STRICT_OFFICE + 'spreadsheetml/main');
  if (!namespace || workbookRels?.documentElement.localName !== 'Relationships' ||
      workbookRels.documentElement.namespaceURI !== PACKAGE_RELATIONSHIPS) throw Error('Keine Excel-Arbeitsmappe gefunden.');
  const relationshipNS = namespace === SHEET_NAMESPACE ? OFFICE_RELATIONSHIPS : STRICT_OFFICE + 'officeDocument/relationships';
  const links = new Map();
  for (const link of officeElements(workbookRels, PACKAGE_RELATIONSHIPS, 'Relationship')) {
    if (link.getAttribute('TargetMode') === 'External' || link.getAttribute('Type') !== relationshipNS + '/worksheet') continue;
    const target = link.getAttribute('Target') || '';
    const parts = (target.startsWith('/') ? target.slice(1) : 'xl/' + target).split('/');
    if (!target || parts[0] !== 'xl' || parts.includes('..') || target.includes('\\')) {
      throw Error('Excel-Arbeitsmappe enthält einen ungültigen Tabellenblattpfad.');
    }
    links.set(link.getAttribute('Id'), parts.filter(part => part && part !== '.').join('/'));
  }
  const strings = officeElements(await readXml('xl/sharedStrings.xml'), namespace, 'si');
  const tabs = Array.from(officeElements(workbook, namespace, 'sheet')).filter(tab => links.has(tab.getAttributeNS(relationshipNS, 'id')));
  if (tabs.length > MAX_WORKSHEETS) throw Error('Die Excel-Arbeitsmappe enthält mehr als 512 Tabellenblätter.');
  const text = limitedText();
  let nonEmpty = false;
  for (const [index, tab] of tabs.entries()) {
    const sheet = await readXml(links.get(tab.getAttributeNS(relationshipNS, 'id')));
    if (sheet?.documentElement.localName !== 'worksheet' || sheet.documentElement.namespaceURI !== namespace) {
      throw Error('Ein Excel-Tabellenblatt konnte nicht gelesen werden.');
    }
    if (text.length) text.add('\n');
    text.add('[Tabellenblatt: ' + (tab.getAttribute('name') || (index + 1)) + ']');
    for (const row of officeElements(sheet, namespace, 'row')) {
      let firstCell = true;
      for (const cell of officeElements(row, namespace, 'c')) {
        const type = cell.getAttribute('t');
        let value = officeElements(cell, namespace, 'v')[0]?.textContent ?? '';
        if (type === 's') value = /^\d+$/.test(value) ? spreadsheetText(strings[Number(value)], namespace) : '';
        if (type === 'inlineStr') value = spreadsheetText(officeElements(cell, namespace, 'is')[0], namespace);
        if (type === 'b') value = value === '1' ? 'WAHR' : value === '0' ? 'FALSCH' : value;
        if (!value) continue;
        nonEmpty = true;
        const ref = cell.getAttribute('r');
        text.add(firstCell ? '\n' : ' | ');
        if (ref) text.add(ref + ': ');
        text.add(value);
        firstCell = false;
      }
    }
  }
  return nonEmpty ? text.toString() : '';
}

async function readPdfPage(page) {
  const reader = page.streamTextContent().getReader();
  const text = limitedText();
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      for (const item of value.items) {
        if (typeof item.str !== 'string') continue;
        text.add(item.str);
        text.add(item.hasEOL ? '\n' : ' ');
      }
    }
    return text.toString().trim();
  } finally {
    await reader.cancel().catch(() => {});
    page.cleanup();
  }
}

async function pdfFileText(file) {
  const lib = await import(PDFJS + 'pdf.min.mjs');
  lib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.mjs';
  const task = lib.getDocument({data: await file.arrayBuffer(), isEvalSupported: false});
  const text = limitedText();
  try {
    const doc = await task.promise;
    if (doc.numPages > MAX_PDF_PAGES) throw Error('Die PDF-Datei enthält mehr als 1.000 Seiten.');
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
      const pageText = await readPdfPage(await doc.getPage(pageNumber));
      if (!pageText) continue;
      if (text.length) text.add('\n');
      text.add('[Seite ' + pageNumber + ']\n');
      text.add(pageText);
    }
  } finally {
    await task.destroy().catch(() => {});
  }
  if (!text.length) throw Error('Kein PDF-Text gefunden (Scan/OCR nicht unterstützt).');
  return text.toString();
}

export async function readDocument(file, {localOnly = false} = {}) {
  if (file.size > MAX_DOCUMENT_BYTES) throw Error('Datei ist größer als 20 MB.');
  const extension = /\.([^.]+)$/.exec(file.name)?.[1].toLowerCase();
  if (extension === 'pdf') {
    if (localOnly) throw Error('PDF-Import benötigt PDF.js im Cloud-Modus. Füge den Text für lokale Verarbeitung als Textdatei hinzu.');
    return pdfFileText(file);
  }
  if (extension === 'docx' || extension === 'xlsx') {
    const readXml = openOfficeArchive(await file.arrayBuffer());
    const text = await (extension === 'docx' ? wordFileText(readXml) : spreadsheetFileText(readXml));
    if (!text.trim()) throw Error('Kein lesbarer Office-Text gefunden.');
    return text;
  }
  const text = await file.text();
  if (text.includes('\0')) throw Error('Unbekanntes Binärformat. Bitte PDF, DOCX, XLSX oder eine Textdatei verwenden.');
  checkTextSize(text.length);
  if (!text.trim()) throw Error('Die Datei enthält keinen Text.');
  return text;
}
