const MAX_UPLOAD = 10 * 1024 * 1024;
const MAX_UNPACKED = 50 * 1024 * 1024;
const MAX_TEXT = 40000;
const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const STRICT_WORD = 'http://purl.oclc.org/ooxml/wordprocessingml/main';

export function parseWordXml(bytes) {
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^<\?xml\s[^?]*\?>/, '');
  if (source.includes('<!DOCTYPE')) throw new Error('Некорректный XML в DOCX.');
  const parsed = new DOMParser().parseFromString(source, 'application/xml');
  if (parsed.getElementsByTagNameNS('*', 'parsererror').length) throw new Error('Некорректный XML в DOCX.');
  return parsed;
}

function estimated(text) {
  return { text, pages: Math.max(1, Math.ceil(text.length / 1800)), pages_estimated: true };
}

function readText(bytes) {
  if (bytes.includes(0)) throw new Error('Ожидается TXT в кодировке UTF-8 или Windows-1251.');
  try {
    return estimated(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return estimated(new TextDecoder('windows-1251').decode(bytes));
  }
}

export function* paragraphTokens(paragraph, namespace) {
  for (const child of paragraph.getElementsByTagNameNS(namespace, '*')) {
    let parent = child.parentElement;
    while (parent && !(parent.namespaceURI === namespace && parent.localName === 'p')) parent = parent.parentElement;
    if (parent !== paragraph) continue;
    if (child.localName === 't') yield { element: child, text: child.textContent };
    if (child.localName === 'tab') yield { element: child, text: '\t' };
    if (child.localName === 'br' || child.localName === 'cr') yield { element: child, text: '\n' };
  }
}

export function wordParagraphs(doc) {
  const namespace = doc.documentElement.namespaceURI;
  const body = doc.getElementsByTagNameNS(namespace, 'body')[0];
  if (![WORD, STRICT_WORD].includes(namespace) || !body) throw new Error('Некорректный DOCX.');
  return [...body.getElementsByTagNameNS(namespace, 'p')].filter((paragraph) => {
    for (let parent = paragraph.parentElement; parent !== body; parent = parent.parentElement) {
      if (parent.namespaceURI === namespace && parent.localName === 'p') return false;
    }
    return true;
  });
}

export async function readWordPackage(bytes, allParts = false) {
  const { unzipSync } = await import('./vendor/fflate.mjs');
  let count = 0;
  let total = 0;
  let parts;
  try {
    parts = unzipSync(bytes, { filter({ name, originalSize }) {
      count += 1;
      total += originalSize;
      const path = name.toLowerCase();
      if (count > 2000 || total > MAX_UNPACKED) throw new Error('Слишком большой внутренний объём DOCX.');
      if (path.includes('vbaproject') || path.startsWith('word/embeddings/')) {
        throw new Error('Документы с макросами и вложенными объектами не поддерживаются.');
      }
      return allParts || ['[Content_Types].xml', 'word/document.xml', 'docProps/app.xml'].includes(name);
    } });
  } catch (error) {
    if (error.code === undefined && error instanceof Error) throw error;
    throw new Error('Не удалось открыть DOCX. Проверьте, что файл не повреждён и не защищён паролем.');
  }
  if (!parts['[Content_Types].xml'] || !parts['word/document.xml']) throw new Error('Некорректный DOCX.');
  return parts;
}

async function readWord(bytes) {
  const parts = await readWordPackage(bytes);
  const doc = parseWordXml(parts['word/document.xml']);
  const namespace = doc.documentElement.namespaceURI;
  const text = wordParagraphs(doc).map((paragraph) => [...paragraphTokens(paragraph, namespace)].map((token) => token.text).join('')).join('\n');
  const properties = parts['docProps/app.xml'];
  const pages = properties && Number(parseWordXml(properties).getElementsByTagNameNS('*', 'Pages')[0]?.textContent);
  return Number.isSafeInteger(pages) && pages > 0 ? { text, pages, pages_estimated: false } : estimated(text);
}

async function readPdf(bytes) {
  if (!new TextDecoder().decode(bytes.subarray(0, 5)).startsWith('%PDF-')) throw new Error('Некорректный PDF.');
  const pdfjs = await import('./vendor/pdfjs/pdf.mjs');
  const asset = (path) => new URL(`./vendor/pdfjs/${path}`, import.meta.url).href;
  pdfjs.GlobalWorkerOptions.workerSrc = asset('pdf.worker.mjs');
  const task = pdfjs.getDocument({
    data: bytes, isEvalSupported: false, enableXfa: false, disableFontFace: true,
    cMapUrl: asset('cmaps/'), cMapPacked: true, standardFontDataUrl: asset('standard_fonts/'), useWasm: false,
  });
  try {
    const document = await task.promise;
    if (document.numPages > 40) throw new Error('PDF содержит более 40 страниц.');
    const pages = [];
    let length = 0;
    for (let number = 1; number <= document.numPages; number += 1) {
      const page = await document.getPage(number);
      const content = await page.getTextContent();
      const text = content.items.map((item) => (item.str ?? '') + (item.hasEOL ? '\n' : '')).join('').trimEnd();
      length += text.length + Number(number > 1);
      if (length > MAX_TEXT) throw new Error('Документ превышает 40 000 символов.');
      pages.push(text);
      page.cleanup();
    }
    return { text: pages.join('\n'), pages: document.numPages, pages_estimated: false };
  } catch (error) {
    if (error.name === 'PasswordException') throw new Error('PDF защищён паролем.');
    if (error.name === 'InvalidPDFException') throw new Error('Не удалось прочитать PDF. Проверьте, что файл не повреждён.');
    throw error;
  } finally {
    await task.destroy();
  }
}

export async function readDocument(file) {
  if (file.size === 0 || file.size > MAX_UPLOAD) throw new Error('Файл пуст или превышает 10 МБ.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const extension = file.name.match(/\.(txt|docx|pdf)$/i)?.[1].toLowerCase();
  let result;
  switch (extension) {
    case 'txt': result = readText(bytes); break;
    case 'docx': result = await readWord(bytes); break;
    case 'pdf': result = await readPdf(bytes); break;
    default: throw new Error('Выберите файл DOCX, PDF или TXT.');
  }
  result.text = result.text.replace(/\r\n?/g, '\n');
  if (!result.text.trim()) throw new Error('Текст не обнаружен. Для сканированных PDF требуется распознавание (OCR).');
  if (result.text.length > MAX_TEXT) throw new Error('Документ превышает 40 000 символов.');
  return result;
}
