import { readDocument } from './documents.mjs';
import { annotatedParts, buildIndex, labels, review } from './review.mjs';

const get = (id) => document.getElementById(id);
const input = get('document');
const history = [];
const originalFiles = new WeakMap();
const demoText = 'О проведении мероприятий\n\nПросим направить акты,протоколы и документы по населённому пункту Зайцефа Речка.\n';
const tabs = ['preview', 'table'];
let current = null;
let index = null;
let busy = false;
let filter = '';
let activeMark = null;
let lastMark = null;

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
  get('file-name').textContent = input.files[0]?.name ?? 'или перетащите его сюда';
  get('check').disabled = busy || !index || !input.files.length;
  get('demo').disabled = busy || !index;
  const saved = current && history.includes(current);
  get('save').disabled = busy || !current || saved;
  get('save-label').textContent = saved ? 'Сохранено в чатах' : 'Сохранить в чаты';
  get('new').disabled = busy || !(current || input.files.length);
  get('clear').disabled = busy || !(current || history.length || input.files.length);
  get('word').disabled = busy || !current;
  get('json').disabled = busy || !current;
  for (const button of get('history').querySelectorAll('button')) button.disabled = busy;
}

function switchTab(name, focus = false) {
  hideTooltip();
  for (const key of tabs) {
    const selected = key === name;
    const tab = get(`tab-${key}`);
    tab.setAttribute('aria-selected', selected);
    tab.tabIndex = selected ? 0 : -1;
    get(`panel-${key}`).hidden = !selected;
    if (selected && focus) tab.focus();
  }
}

function recommendation(error) {
  return error.type === 'punctuation' ? 'Добавить пробел после запятой' : error.suggestion;
}

function hideTooltip() {
  activeMark?.removeAttribute('aria-describedby');
  activeMark = null;
  get('tooltip').hidden = true;
}

function positionTooltip() {
  if (!activeMark) return;
  const tooltip = get('tooltip');
  const { left, top, bottom } = activeMark.getBoundingClientRect();
  if (bottom < 0 || top > innerHeight) { hideTooltip(); return; }
  tooltip.style.left = `${Math.max(8, Math.min(left, innerWidth - tooltip.offsetWidth - 8))}px`;
  tooltip.style.top = `${top > tooltip.offsetHeight + 8 ? top - tooltip.offsetHeight - 6 : bottom + 6}px`;
}

function showTooltip(mark, error) {
  hideTooltip();
  activeMark = mark;
  lastMark = mark;
  const tooltip = get('tooltip');
  tooltip.replaceChildren(node('strong', recommendation(error)), node('small', error.reason));
  tooltip.hidden = false;
  mark.setAttribute('aria-describedby', 'tooltip');
  positionTooltip();
}

function renderFindings() {
  hideTooltip();
  lastMark = null;
  const selected = current.errors.filter(({ type }) => !filter || filter === type);
  get('no-findings').hidden = selected.length > 0;
  get('table-wrap').hidden = selected.length === 0;
  get('findings').replaceChildren(...selected.map((error) => {
    const row = node('tr');
    const badge = node('span', labels[error.type]);
    badge.className = `badge ${error.type}`;
    const type = node('td');
    type.append(badge);
    const reason = node('td', error.reason);
    reason.append(node('br'), node('small', error.source));
    row.append(type, node('td', error.original), node('td', recommendation(error)), reason);
    return row;
  }));
  const contents = document.createDocumentFragment();
  let count = 0;
  for (const part of annotatedParts(current.text, selected)) {
    if (!part.finding) {
      contents.append(part.text);
      continue;
    }
    const mark = node('mark', part.text);
    mark.className = part.finding.type;
    mark.tabIndex = 0;
    mark.addEventListener('pointerenter', () => showTooltip(mark, part.finding));
    mark.addEventListener('pointerleave', () => { if (document.activeElement !== mark) hideTooltip(); });
    mark.addEventListener('focus', () => showTooltip(mark, part.finding));
    mark.addEventListener('blur', hideTooltip);
    mark.addEventListener('click', () => showTooltip(mark, part.finding));
    contents.append(mark);
    count += 1;
  }
  get('finding-nav').hidden = count === 0;
  get('preview').replaceChildren(contents);
}

function renderFilters(report) {
  filter = '';
  const categories = [...new Set(report.errors.map(({ type }) => type))];
  get('filters').hidden = categories.length === 0;
  const buttons = ['', ...categories].map((type) => {
    const button = node('button', type ? labels[type] : 'Все');
    button.type = 'button';
    button.className = type ? `badge ${type}` : '';
    button.setAttribute('aria-pressed', !type);
    button.onclick = () => {
      filter = type;
      for (const item of buttons) item.setAttribute('aria-pressed', item === button);
      renderFindings();
    };
    return button;
  });
  get('filter-options').replaceChildren(...buttons);
}

function showResult(report) {
  current = report;
  get('result').hidden = !report;
  hideTooltip();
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
    get('export-note').textContent = originalFiles.has(report) ? 'DOCX с исходным оформлением и комментариями.' : 'Текстовая копия с комментариями.';
    switchTab('preview');
    renderFilters(report);
    renderFindings();
    get('result-title').focus();
  } else {
    for (const id of ['document-name', 'metrics', 'preview', 'findings', 'filter-options', 'export-note']) get(id).replaceChildren();
  }
  renderHistory();
}

function renderHistory() {
  get('empty-history').hidden = history.length > 0;
  get('history').replaceChildren(...history.map((report) => {
    const item = node('li');
    const open = node('button', report.name);
    if (report === current) open.setAttribute('aria-current', 'true');
    open.onclick = () => {
      input.value = '';
      status();
      showResult(report);
    };
    const remove = node('button');
    remove.innerHTML = '<svg aria-hidden="true"><use href="#i-close"/></svg>';
    remove.setAttribute('aria-label', `Удалить проверку «${report.name}» из чатов`);
    remove.onclick = () => {
      history.splice(history.indexOf(report), 1);
      if (report === current) {
        input.value = '';
        showResult(null);
      } else {
        renderHistory();
      }
      (get('history').querySelector('button') ?? input).focus();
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
    const report = { name: file.name, ...result, errors, mode: 'private', elapsed: (performance.now() - start) / 1000 };
    if (/\.docx$/i.test(file.name)) originalFiles.set(report, file);
    showResult(report);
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

function resetResult() {
  input.value = '';
  showResult(null);
  status();
  get('upload-title').scrollIntoView({ block: 'nearest' });
  input.focus({ preventScroll: true });
}

function moveToFinding(step) {
  const marks = [...get('preview').querySelectorAll('mark')];
  const currentIndex = marks.indexOf(lastMark);
  const next = currentIndex === -1 && step < 0 ? marks.length - 1 : (currentIndex + step + marks.length) % marks.length;
  marks[next]?.focus();
}

for (const name of tabs) {
  const tab = get(`tab-${name}`);
  tab.onclick = () => switchTab(name);
  tab.onkeydown = (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const target = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1) : tabs.find((key) => key !== name);
    switchTab(target, true);
  };
}
get('previous').onclick = () => moveToFinding(-1);
get('next').onclick = () => moveToFinding(1);
window.addEventListener('resize', positionTooltip);
window.addEventListener('scroll', positionTooltip, { passive: true });
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') hideTooltip(); });

input.onchange = () => { status(); controls(); };
const drop = get('file-box');
drop.ondragover = (event) => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  if (!busy) drop.classList.add('dragging');
};
drop.ondragleave = (event) => { if (!drop.contains(event.relatedTarget)) drop.classList.remove('dragging'); };
drop.ondrop = (event) => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  drop.classList.remove('dragging');
  if (busy) return;
  if (event.dataTransfer.files.length !== 1) { status('Выберите один документ.', true); return; }
  input.files = event.dataTransfer.files;
  input.onchange();
};
get('upload-form').onsubmit = (event) => { event.preventDefault(); run(input.files[0]); };
get('demo').onclick = () => run(new File([demoText], 'Тестовое письмо.txt'));
get('save').onclick = () => {
  if (!current || history.includes(current)) return;
  history.unshift(current);
  if (history.length > 10) history.pop();
  renderHistory();
};
get('new').onclick = resetResult;
get('clear').onclick = () => { history.length = 0; resetResult(); };
get('json').onclick = () => download(new Blob([JSON.stringify(current, null, 2)], { type: 'application/json' }), 'json');
get('word').onclick = async () => {
  busy = true;
  controls();
  try {
    const { createWord, annotateWord } = await import('./word.mjs');
    const file = originalFiles.get(current);
    let output;
    if (file) {
      try {
        output = await annotateWord(file, current);
      } catch {
        get('export-note').textContent = 'Word выгружен как текстовая копия: исходное оформление этого файла сохранить не удалось.';
      }
    }
    download(output ?? createWord(current), 'docx');
  } catch {
    status('Не удалось сформировать Word с комментариями. Замечания доступны в JSON.', true);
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
  status('Не удалось загрузить справочники. Обновите страницу.', true);
}
