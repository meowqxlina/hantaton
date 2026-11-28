import { readDocument } from './documents.mjs';
import { annotatedParts, buildIndex, labels, review } from './review.mjs';

const get = (id) => document.getElementById(id);
const input = get('document');
const history = [];
const demoText = 'О проведении мероприятий\n\nПросим направить акты,протоколы и документы по населённому пункту Зайцефа Речка.\n';
let current = null;
let index = null;
let busy = false;

function node(tag, text) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  return element;
}

function status(message = '', error = false) {
  const element = get('status');
  element.textContent = message;
  element.classList.toggle('error', error);
}

function controls() {
  input.disabled = busy;
  get('check').disabled = busy || !index || !input.files.length;
  get('demo').disabled = busy || !index;
  get('save').disabled = busy || !current || history.includes(current);
  get('clear').disabled = busy || !(current || history.length || input.files.length);
  get('word').disabled = busy || !current;
  get('json').disabled = busy || !current;
  for (const button of get('history').querySelectorAll('button')) button.disabled = busy;
}

function renderFindings() {
  const findings = get('findings');
  const preview = get('preview');
  const filter = get('filter').value;
  const selected = current.errors.filter(({ type }) => !filter || filter === type);
  get('no-findings').hidden = selected.length > 0;
  findings.replaceChildren(...selected.map((error) => {
    const item = node('li');
    const title = error.type === 'punctuation' ? 'Добавить пробел после запятой' : `«${error.original}» → «${error.suggestion}»`;
    item.append(node('strong', title), node('p', error.reason), node('small', `${labels[error.type]} · ${error.source}`));
    return item;
  }));
  const contents = document.createDocumentFragment();
  for (const part of annotatedParts(current.text, selected)) {
    if (!part.finding) {
      contents.append(part.text);
      continue;
    }
    const mark = node('mark', part.text);
    mark.title = part.finding.reason;
    contents.append(mark);
  }
  preview.replaceChildren(contents);
}

function showResult(report) {
  current = report;
  get('result').hidden = !report;
  if (report) {
    get('document-name').textContent = report.name;
    const metrics = [
      ['Замечания', report.errors.length],
      [report.pages_estimated ? 'Страницы (оценка)' : 'Страницы', report.pages],
      ['Символы', report.text.length.toLocaleString('ru-RU')],
    ];
    get('metrics').replaceChildren(...metrics.map(([label, value]) => {
      const item = node('div');
      item.append(node('dt', label), node('dd', value));
      return item;
    }));
    const categories = [...new Set(report.errors.map(({ type }) => type))];
    get('filter').replaceChildren(new Option('Все замечания', ''), ...categories.map((type) => new Option(labels[type], type)));
    get('filter-label').hidden = categories.length < 2;
    renderFindings();
    get('result-title').focus();
  } else {
    for (const id of ['document-name', 'metrics', 'preview', 'findings', 'filter']) get(id).replaceChildren();
  }
  controls();
}

function renderHistory() {
  get('empty-history').hidden = history.length > 0;
  get('history').replaceChildren(...history.map((report) => {
    const item = node('li');
    const open = node('button', report.name);
    open.onclick = () => {
      status();
      showResult(report);
    };
    const remove = node('button', '×');
    remove.setAttribute('aria-label', `Удалить проверку «${report.name}» из истории`);
    remove.onclick = () => {
      history.splice(history.indexOf(report), 1);
      renderHistory();
      (get('history').querySelector('button') ?? get('clear')).focus();
    };
    item.append(open, remove);
    return item;
  }));
  controls();
}

async function run(file) {
  if (!file || !index || busy) return;
  busy = true;
  controls();
  status('Проверяем документ…');
  try {
    const start = performance.now();
    const result = await readDocument(file);
    const errors = review(result.text, index);
    showResult({ name: file.name, ...result, errors, mode: 'private', elapsed: (performance.now() - start) / 1000 });
    status();
  } catch (error) {
    status(error instanceof Error ? error.message : 'Не удалось проверить документ.', true);
  } finally {
    busy = false;
    controls();
  }
}

function download(blob, extension) {
  const url = URL.createObjectURL(blob);
  const link = node('a');
  link.href = url;
  link.download = `${current.name.replace(/\.[^.]+$/, '')}_review.${extension}`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

input.onchange = controls;
get('upload-form').onsubmit = (event) => {
  event.preventDefault();
  run(input.files[0]);
};
get('demo').onclick = () => run(new File([demoText], 'Тестовое письмо.txt'));
get('filter').onchange = renderFindings;
get('save').onclick = () => {
  if (!current || history.includes(current)) return;
  history.unshift(current);
  if (history.length > 10) history.pop();
  renderHistory();
};
get('clear').onclick = () => {
  history.length = 0;
  input.value = '';
  showResult(null);
  renderHistory();
  status();
  input.focus();
};
get('json').onclick = () => download(new Blob([JSON.stringify(current, null, 2)], { type: 'application/json' }), 'json');
get('word').onclick = async () => {
  busy = true;
  controls();
  try {
    const { createWord } = await import('./word.mjs');
    download(createWord(current), 'docx');
  } catch {
    status('Не удалось сформировать отчёт Word. Попробуйте скачать JSON.', true);
  } finally {
    busy = false;
    controls();
  }
};

try {
  const response = await fetch('./references.json');
  if (!response.ok) throw new Error();
  index = buildIndex(await response.json());
  controls();
} catch {
  status('Не удалось загрузить справочники. Откройте сайт через HTTP или HTTPS и обновите страницу.', true);
}
