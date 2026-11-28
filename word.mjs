import { strToU8, zipSync } from './vendor/fflate.mjs';
import { paragraphTokens, parseWordXml, readWordPackage, wordParagraphs } from './documents.mjs';

const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CONTENT = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const XML = 'http://www.w3.org/XML/1998/namespace';
const TYPES = 'http://schemas.openxmlformats.org/package/2006/content-types';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PAGE = '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1276" w:bottom="1134" w:left="1559" w:header="720" w:footer="720" w:gutter="0"/>';
const MARK_COLORS = { spelling: 'FFF1A8', punctuation: 'FFE4BA', fio: 'FFD2D7', position: 'FFD2D7', toponym: 'CFE6FF', organization: 'CDEFD6' };

const escapeXml = (text) => text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]/gu, '\uFFFD')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function run(text) {
  return text.split('\t').map((part) => `<w:t xml:space="preserve">${escapeXml(part)}</w:t>`).join('<w:tab/>');
}

function documentBody(text, findings) {
  const events = findings.flatMap(({ start, end }, id) => [
    { offset: start, markup: `<w:commentRangeStart w:id="${id}"/>`, closes: false },
    { offset: end, markup: `<w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r>`, closes: true },
  ]).sort((a, b) => a.offset - b.offset || Number(b.closes) - Number(a.closes));
  let eventIndex = 0;
  let position = 0;
  return text.split('\n').map((line) => {
    const end = position + line.length;
    let paragraph = '<w:p><w:pPr><w:spacing w:after="100" w:line="288" w:lineRule="auto"/></w:pPr>';
    while (eventIndex < events.length && events[eventIndex].offset <= end) {
      const event = events[eventIndex++];
      if (event.offset > position) paragraph += letterRun(text.slice(position, event.offset));
      paragraph += event.markup;
      position = event.offset;
    }
    if (end > position) paragraph += letterRun(text.slice(position, end));
    position = end + 1;
    return paragraph + '</w:p>';
  }).join('');
}

function letterRun(text) {
  return `<w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/><w:sz w:val="28"/></w:rPr>${run(text)}</w:r>`;
}

export function createWord({ text, errors }) {
  const files = {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="${CONTENT}.document.main+xml"/><Override PartName="/word/comments.xml" ContentType="${CONTENT}.comments+xml"/></Types>`,
    '_rels/.rels': `<Relationships xmlns="${PACKAGE}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `<Relationships xmlns="${PACKAGE}"><Relationship Id="rId1" Type="${REL}/comments" Target="comments.xml"/></Relationships>`,
    'word/document.xml': `<w:document xmlns:w="${WORD}"><w:body>${documentBody(text, errors)}<w:sectPr>${PAGE}</w:sectPr></w:body></w:document>`,
    'word/comments.xml': `<w:comments xmlns:w="${WORD}">${errors.map((error, id) => (
      `<w:comment w:id="${id}" w:author="ДелоТекст"><w:p><w:r>${run(`Предложение: ${error.suggestion}. ${error.reason}`)}</w:r></w:p></w:comment>`
    )).join('')}</w:comments>`,
  };
  const parts = Object.fromEntries(Object.entries(files).map(([path, content]) => [path, strToU8(HEADER + content)]));
  return new Blob([zipSync(parts)], { type: DOCX });
}

function locateTokens(paragraph, namespace, start) {
  let end = start;
  return [...paragraphTokens(paragraph, namespace)].map(({ element, text }) => {
    const offset = end;
    end += text.length;
    let anchor = element;
    while (anchor.parentElement !== paragraph) anchor = anchor.parentElement;
    return { element, text, anchor, start: offset, end };
  });
}

// Split plain runs at exact findings. Complex fields and tracked changes stay intact.
function splitPlainRuns(tokens, cuts, namespace) {
  for (const token of tokens) {
    const { element, anchor, start, end, text } = token;
    if (element.localName !== 't' || element.parentElement !== anchor || anchor.localName !== 'r') continue;
    if ([...anchor.children].some((child) => child !== element && (child.namespaceURI !== namespace || child.localName !== 'rPr'))) continue;
    const boundaries = cuts.filter((cut) => start < cut && cut < end);
    if (!boundaries.length) continue;
    let offset = start;
    for (const boundary of [...boundaries, end]) {
      const clone = anchor.cloneNode(true);
      const chunk = clone.getElementsByTagNameNS(namespace, 't')[0];
      chunk.textContent = text.slice(offset - start, boundary - start);
      chunk.setAttributeNS(XML, 'xml:space', 'preserve');
      anchor.before(clone);
      offset = boundary;
    }
    anchor.remove();
  }
}

function wordElement(doc, localName, id) {
  const namespace = doc.documentElement.namespaceURI;
  const element = doc.createElementNS(namespace, `w:${localName}`);
  if (id !== undefined) element.setAttributeNS(namespace, 'w:id', id);
  return element;
}

function appendComment(doc, id, error) {
  const comment = wordElement(doc, 'comment', id);
  comment.setAttributeNS(doc.documentElement.namespaceURI, 'w:author', 'ДелоТекст');
  const paragraph = wordElement(doc, 'p');
  const entry = wordElement(doc, 'r');
  const message = wordElement(doc, 't');
  const fix = error.type === 'punctuation' ? 'Добавить пробел после запятой' : error.suggestion;
  message.textContent = `${fix}. ${error.reason}`;
  entry.append(message);
  paragraph.append(entry);
  comment.append(paragraph);
  doc.documentElement.append(comment);
}

export async function annotateWord(file, report) {
  if (!report.errors.length) return file;
  const parts = await readWordPackage(new Uint8Array(await file.arrayBuffer()), true);
  const documentFile = 'word/document.xml';
  const relationsFile = 'word/_rels/document.xml.rels';
  const doc = parseWordXml(parts[documentFile]);
  const namespace = doc.documentElement.namespaceURI;
  const types = parseWordXml(parts['[Content_Types].xml']);
  const relations = parseWordXml(parts[relationsFile] ?? strToU8(`<Relationships xmlns="${PACKAGE}"/>`));
  const links = [...relations.getElementsByTagNameNS(PACKAGE, 'Relationship')];
  const commentLink = links.find((link) => link.getAttribute('Type')?.endsWith('/comments'));
  let commentsFile = 'word/comments.xml';
  if (commentLink) {
    if (commentLink.getAttribute('TargetMode') === 'External') throw new Error('Внешняя часть комментариев.');
    const target = new URL(commentLink.getAttribute('Target'), 'https://package.invalid/word/document.xml');
    if (target.hostname !== 'package.invalid') throw new Error('Некорректная ссылка на комментарии.');
    commentsFile = decodeURIComponent(target.pathname.slice(1));
  }
  const comments = parseWordXml(parts[commentsFile] ?? strToU8(`<w:comments xmlns:w="${namespace}"/>`));
  const existingIds = [...comments.getElementsByTagNameNS(namespace, 'comment')].map((item) => Number(item.getAttributeNS(namespace, 'id')));
  let nextId = Math.max(-1, ...existingIds.filter(Number.isSafeInteger)) + 1;
  let start = 0;
  let added = 0;
  for (const paragraph of wordParagraphs(doc)) {
    let tokens = locateTokens(paragraph, namespace, start);
    const end = tokens.at(-1)?.end ?? start;
    const errors = report.errors.filter((error) => start <= error.start && error.end <= end);
    if (errors.length) {
      const cuts = [...new Set(errors.flatMap((error) => [error.start, error.end]))].sort((a, b) => a - b);
      splitPlainRuns(tokens, cuts, namespace);
      tokens = locateTokens(paragraph, namespace, start);
      const anchors = new Map();
      for (const error of errors) {
        if (report.text.slice(error.start, error.end) !== error.original) continue;
        const first = tokens.find((token) => token.end > error.start);
        const last = tokens.find((token) => token.end >= error.end && token.end > token.start);
        if (!first || !last) continue;
        const id = String(nextId++);
        first.anchor.before(wordElement(doc, 'commentRangeStart', id));
        const reference = wordElement(doc, 'r');
        reference.append(wordElement(doc, 'commentReference', id));
        (anchors.get(last.anchor) ?? last.anchor).after(wordElement(doc, 'commentRangeEnd', id), reference);
        anchors.set(last.anchor, reference);
        appendComment(comments, id, error);
        added += 1;
      }
    }
    start = end + 1;
  }
  if (added !== report.errors.length) throw new Error('Не все замечания удалось привязать к документу.');
  if (!commentLink) {
    let id = 1;
    const known = new Set(links.map((link) => link.getAttribute('Id')));
    while (known.has(`rId${id}`)) id += 1;
    const link = relations.createElementNS(PACKAGE, 'Relationship');
    link.setAttribute('Id', `rId${id}`);
    link.setAttribute('Target', 'comments.xml');
    const relationshipBase = namespace === WORD ? REL : 'http://purl.oclc.org/ooxml/officeDocument/relationships';
    link.setAttribute('Type', `${relationshipBase}/comments`);
    relations.documentElement.append(link);
  }
  if (![...types.getElementsByTagNameNS(TYPES, 'Override')].some((item) => item.getAttribute('PartName') === `/${commentsFile}`)) {
    const type = types.createElementNS(TYPES, 'Override');
    type.setAttribute('PartName', `/${commentsFile}`);
    type.setAttribute('ContentType', `${CONTENT}.comments+xml`);
    types.documentElement.append(type);
  }
  const serializer = new XMLSerializer();
  for (const [name, xml] of [[documentFile, doc], [relationsFile, relations], ['[Content_Types].xml', types], [commentsFile, comments]]) {
    parts[name] = strToU8(HEADER + serializer.serializeToString(xml));
  }
  return new Blob([zipSync(parts)], { type: DOCX });
}

function shadeRun(run, doc, color) {
  const namespace = run.namespaceURI;
  let properties = [...run.children].find((child) => child.namespaceURI === namespace && child.localName === 'rPr');
  if (!properties) {
    properties = wordElement(doc, 'rPr');
    run.prepend(properties);
  }
  for (const child of [...properties.children]) {
    if (child.namespaceURI === namespace && ['shd', 'highlight', 'u'].includes(child.localName)) child.remove();
  }
  const underline = wordElement(doc, 'u');
  underline.setAttributeNS(namespace, 'w:val', 'single');
  const shade = wordElement(doc, 'shd');
  shade.setAttributeNS(namespace, 'w:val', 'clear');
  shade.setAttributeNS(namespace, 'w:fill', color);
  properties.append(underline, shade);
}

// This writes a separate package. Only the main text XML is changed for corrections.
export async function patchWord(file, report, edits, preview = false) {
  if (!edits.length && !preview) return { file, skipped: [] };
  const parts = await readWordPackage(new Uint8Array(await file.arrayBuffer()), true);
  const doc = parseWordXml(parts['word/document.xml']);
  const namespace = doc.documentElement.namespaceURI;
  const skipped = new Set(edits);
  const previewRanges = new Map();
  let start = 0;
  for (const paragraph of wordParagraphs(doc)) {
    let tokens = locateTokens(paragraph, namespace, start);
    const end = tokens.at(-1)?.end ?? start;
    const matches = edits.filter((edit) => preview ? edit.start < end && start < edit.end : start <= edit.start && edit.end <= end);
    if (preview && matches.length) {
      const cuts = [...new Set(matches.flatMap((edit) => [edit.start, edit.end]))].sort((a, b) => a - b);
      splitPlainRuns(tokens, cuts, namespace);
      tokens = locateTokens(paragraph, namespace, start);
    }
    for (const edit of [...matches].sort((a, b) => b.start - a.start)) {
      const anchors = tokens.filter((token) => token.end > edit.start && token.start < edit.end);
      if (!anchors.length || report.text.slice(edit.start, edit.end) !== edit.original) continue;
      if (preview) {
        const range = previewRanges.get(edit) ?? { first: anchors[0].anchor };
        range.last = anchors.at(-1).anchor;
        previewRanges.set(edit, range);
        for (const { element } of anchors) {
          if (element.parentElement.localName === 'r') shadeRun(element.parentElement, doc, MARK_COLORS[edit.type] ?? MARK_COLORS.punctuation);
        }
      } else {
        if (anchors.some(({ element }) => element.localName !== 't' || element.parentElement.localName !== 'r') || /[\t\r\n]/.test(edit.suggestion)) continue;
        let replacement = Array.from(edit.suggestion);
        for (const [index, anchor] of anchors.entries()) {
          const from = Math.max(0, edit.start - anchor.start);
          const to = Math.min(anchor.end, edit.end) - anchor.start;
          const node = anchor.element;
          const count = index === anchors.length - 1 ? replacement.length : Array.from(anchor.text.slice(from, to)).length;
          const inserted = replacement.slice(0, count).join('');
          replacement = replacement.slice(count);
          node.textContent = node.textContent.slice(0, from) + inserted + node.textContent.slice(to);
          node.setAttributeNS(XML, 'xml:space', 'preserve');
        }
      }
      skipped.delete(edit);
    }
    start = end + 1;
  }
  const bookmarks = new Map();
  if (previewRanges.size) {
    let nextId = 1;
    const used = new Set([...doc.getElementsByTagNameNS(namespace, 'bookmarkStart')].map((element) => element.getAttributeNS(namespace, 'id')));
    const prefix = `dt${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    function point(anchor, side, name) {
      while (used.has(String(nextId))) nextId += 1;
      const id = String(nextId++);
      const begin = wordElement(doc, 'bookmarkStart', id);
      begin.setAttributeNS(namespace, 'w:name', name);
      anchor[side](begin, wordElement(doc, 'bookmarkEnd', id));
    }
    for (const [edit, { first, last }] of previewRanges) {
      const name = `${prefix}_${bookmarks.size}`;
      point(first, 'before', `${name}_a`);
      point(last, 'after', `${name}_b`);
      bookmarks.set(edit, name);
    }
  }
  const serializer = new XMLSerializer();
  parts['word/document.xml'] = strToU8(HEADER + serializer.serializeToString(doc));
  if (preview) {
    for (const name of Object.keys(parts).filter((name) => name.endsWith('.rels'))) {
      let links;
      try {
        links = parseWordXml(parts[name]);
      } catch {
        // Broken optional relationships must not prevent reading the body.
        delete parts[name];
        continue;
      }
      for (const link of [...links.getElementsByTagNameNS(PACKAGE, 'Relationship')]) {
        if (link.getAttribute('TargetMode')?.toLowerCase() === 'external') link.remove();
      }
      parts[name] = strToU8(HEADER + serializer.serializeToString(links));
    }
  }
  return { file: new Blob([zipSync(parts)], { type: DOCX }), skipped: [...skipped], bookmarks };
}
