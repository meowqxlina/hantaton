import { paragraphTokens, parseWordXml, readWordPackage, wordParagraphs } from './documents.mjs';

const types = new Set(['spelling', 'punctuation', 'fio', 'position', 'toponym', 'organization']);

export async function compatiblePreview(file, report, findings) {
  const parts = await readWordPackage(new Uint8Array(await file.arrayBuffer()));
  const xml = parseWordXml(parts['word/document.xml']);
  const ns = xml.documentElement.namespaceURI;
  const child = (element, name) => [...(element?.children ?? [])].find((part) => part.namespaceURI === ns && part.localName === name);
  const value = (element, name = 'val') => element?.getAttributeNS(ns, name);
  const enabled = (element) => element && !['0', 'false', 'off'].includes(value(element));
  const positions = new Map();
  const marks = new Map();
  let offset = 0;
  for (const paragraph of wordParagraphs(xml)) {
    const tokens = [...paragraphTokens(paragraph, ns)];
    positions.set(paragraph, { offset, tokens });
    offset += tokens.reduce((sum, token) => sum + token.text.length, 1);
  }

  function paragraph(source) {
    const output = document.createElement('p');
    const properties = child(source, 'pPr');
    const align = value(child(properties, 'jc'));
    if (['left', 'right', 'center', 'both'].includes(align)) output.style.textAlign = align === 'both' ? 'justify' : align;
    const indent = child(properties, 'ind');
    const left = Number(value(indent, 'left')) / 20;
    const first = Number(value(indent, 'firstLine')) / 20;
    if (left > 0 && left <= 220) output.style.paddingInlineStart = `${left}pt`;
    if (first > 0 && first <= 100) output.style.textIndent = `${first}pt`;
    const entry = positions.get(source);
    if (!entry) return output;
    let start = entry.offset;
    for (const { text, element } of entry.tokens) {
      const end = start + text.length;
      const run = document.createElement('span');
      const formatting = child(element.parentElement, 'rPr');
      if (enabled(child(formatting, 'b'))) run.style.fontWeight = 'bold';
      if (enabled(child(formatting, 'i'))) run.style.fontStyle = 'italic';
      if (child(formatting, 'u') && value(child(formatting, 'u')) !== 'none') run.style.textDecoration = 'underline';
      const size = Number(value(child(formatting, 'sz'))) / 2;
      const font = value(child(formatting, 'rFonts'), 'ascii');
      if (size >= 6 && size <= 36) run.style.fontSize = `${size}pt`;
      if (font && /^[\p{L}\d ._-]{1,60}$/u.test(font)) run.style.fontFamily = `"${font}", serif`;
      const applicable = findings.filter((error) => start < error.end && error.start < end && report.text.slice(error.start, error.end) === error.original);
      const boundaries = [...new Set([start, end, ...applicable.flatMap((error) => [Math.max(start, error.start), Math.min(end, error.end)])])].sort((a, b) => a - b);
      for (let i = 1; i < boundaries.length; i += 1) {
        const from = boundaries[i - 1];
        const to = boundaries[i];
        const snippet = text.slice(from - start, to - start);
        const matches = applicable.filter((error) => error.start <= from && to <= error.end);
        if (!matches.length) { run.append(snippet); continue; }
        const mark = document.createElement('mark');
        const type = matches[0].type;
        mark.className = types.has(type) ? type : 'punctuation';
        mark.textContent = snippet;
        mark.tabIndex = -1;
        for (const error of matches) if (!marks.has(error)) marks.set(error, mark);
        run.append(mark);
      }
      output.append(run);
      start = end;
    }
    if (!output.textContent) output.append(document.createElement('br'));
    return output;
  }

  function blocks(source, target) {
    for (const part of source.children) {
      if (part.namespaceURI !== ns) continue;
      if (part.localName === 'p') target.append(paragraph(part));
      if (part.localName === 'sdt') {
        const content = child(part, 'sdtContent');
        if (content) blocks(content, target);
      }
      if (part.localName !== 'tbl') continue;
      const table = document.createElement('table');
      const tbody = table.createTBody();
      for (const row of part.children) {
        if (row.namespaceURI !== ns || row.localName !== 'tr') continue;
        const tr = tbody.insertRow();
        for (const cell of row.children) {
          if (cell.namespaceURI !== ns || cell.localName !== 'tc') continue;
          const td = tr.insertCell();
          const colspan = Number(value(child(child(cell, 'tcPr'), 'gridSpan')));
          if (Number.isInteger(colspan) && colspan > 1 && colspan <= 60) td.colSpan = colspan;
          blocks(cell, td);
        }
      }
      target.append(table);
    }
  }

  const body = child(xml.documentElement, 'body');
  const page = document.createElement('section');
  page.className = 'compatible-sheet';
  blocks(body, page);
  if (!page.textContent.trim()) throw new Error('Нет содержимого для просмотра.');
  return { page, marks };
}
