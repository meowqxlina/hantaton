import { strToU8, zipSync } from './vendor/fflate.mjs';

const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CONTENT = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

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
    let paragraph = '<w:p>';
    while (eventIndex < events.length && events[eventIndex].offset <= end) {
      const event = events[eventIndex++];
      if (event.offset > position) paragraph += `<w:r>${run(text.slice(position, event.offset))}</w:r>`;
      paragraph += event.markup;
      position = event.offset;
    }
    if (end > position) paragraph += `<w:r>${run(text.slice(position, end))}</w:r>`;
    position = end + 1;
    return paragraph + '</w:p>';
  }).join('');
}

export function createWord({ text, errors }) {
  const files = {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="${CONTENT}.document.main+xml"/><Override PartName="/word/comments.xml" ContentType="${CONTENT}.comments+xml"/></Types>`,
    '_rels/.rels': `<Relationships xmlns="${PACKAGE}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `<Relationships xmlns="${PACKAGE}"><Relationship Id="rId1" Type="${REL}/comments" Target="comments.xml"/></Relationships>`,
    'word/document.xml': `<w:document xmlns:w="${WORD}"><w:body>${documentBody(text, errors)}<w:sectPr/></w:body></w:document>`,
    'word/comments.xml': `<w:comments xmlns:w="${WORD}">${errors.map((error, id) => (
      `<w:comment w:id="${id}" w:author="ДелоТекст"><w:p><w:r>${run(`Предложение: ${error.suggestion}. ${error.reason}`)}</w:r></w:p></w:comment>`
    )).join('')}</w:comments>`,
  };
  const parts = Object.fromEntries(Object.entries(files).map(([path, content]) => [path, strToU8(HEADER + content)]));
  return new Blob([zipSync(parts)], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}
