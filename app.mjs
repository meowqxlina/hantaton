import { readDocument } from './documents.mjs';
import { annotatedParts, buildIndex, labels, review } from './review.mjs';
import { batchFiles, critical, legallyRelevant, queueCsv, queueOrder } from './batch.mjs';

const get = (id) => document.getElementById(id);
const input = get('document');
const folder = get('folder');
const history = [];
const originalFiles = new WeakMap();
const decisions = new WeakMap();
const demoText = 'О проведении мероприятий\n\nПросим направить акты,протоколы и документы по населённому пункту Зайцефа Речка.\n';
const tabs = ['preview', 'table'];
const configuredApi = document.querySelector('meta[name="delotext-api-origin"]')?.content.trim();
const apiBase = configuredApi && /^https:\/\/[^/?#@]+$/u.test(configuredApi) ? `${configuredApi}/` : './';
let current = null;
let index = null;
let busy = false;
let filter = '';
let activeMark = null;
let lastFinding;
let queue = [];
let aiAvailable = false;
let previewToken = 0;
let previewTimeout;
let wordReader = null;

const selection = () => [...(folder.files.length ? folder.files : input.files)];
const chosen = (error) => decisions.get(current)?.get(error) ?? '';
const overlaps = (left, right) => left.start < right.end && right.start < left.end;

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
  folder.disabled = busy;
  const files = selection();
  get('file-name').textContent = files.length > 1 ? `Выбрано файлов: ${files.length}` : files[0]?.name ?? 'или перетащите их сюда';
  get('check').disabled = busy || !index || !files.length;
  get('demo').disabled = busy || !index;
  get('ai').disabled = busy;
  get('lite-key').disabled = busy;
  get('direct-ai-key').hidden = aiAvailable || !get('ai').checked;
  const saved = current && history.includes(current);
  get('save').disabled = busy || !current || saved;
  get('save-label').textContent = saved ? 'Сохранено в чатах' : 'Сохранить в чаты';
  get('new').disabled = busy || !(current || files.length);
  get('clear').disabled = busy || !(current || history.length || files.length || queue.length || get('lite-key').value);
  get('word').disabled = busy || !current || /\.pdf$/i.test(current.name) || !current.errors.some((error) => chosen(error) === 'accepted');
  get('csv').disabled = busy || !queue.length;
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
  return error.type === 'punctuation' && error.original === ',' && error.suggestion === ', ' ? 'Добавить пробел после запятой' : error.suggestion;
}

function context(error, corrected = false) {
  const text = current.text;
  const before = (text.slice(Math.max(0, error.start - 110), error.start).split('\n').at(-1).match(/(?:\S+\s*){1,3}$/u) ?? [''])[0];
  const after = (text.slice(error.end, error.end + 110).split('\n')[0].match(/^(?:\s*\S+){1,3}/u) ?? [''])[0];
  const target = node('mark', corrected ? error.suggestion : error.original);
  return [before, target, after];
}

function findingLink(error) {
  const link = node('button');
  link.type = 'button';
  link.className = 'finding-link';
  link.title = 'Показать место в документе';
  link.append(...context(error));
  link.onclick = () => jumpToFinding(error);
  return link;
}

function sourceOf(error) {
  return [error.source, error.reference].filter(Boolean).join(' · ');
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
  lastFinding = error;
  const tooltip = get('tooltip');
  tooltip.replaceChildren(node('strong', recommendation(error)), node('small', error.reason));
  tooltip.hidden = false;
  mark.setAttribute('aria-describedby', 'tooltip');
  positionTooltip();
}

function selectedErrors() {
  return current.errors.filter((error) => (!filter || filter === error.type) && (!get('legal').checked || legallyRelevant(error)));
}

function applyChoice(errors, value, focused) {
  const state = decisions.get(current);
  let conflicts = 0;
  for (const error of errors) {
    if (value === 'accepted' && [...state].some(([other, decision]) => other !== error && decision === value && overlaps(other, error))) {
      conflicts += 1;
      continue;
    }
    state.set(error, value);
  }
  renderCards(selectedErrors());
  if (focused) get('cards').querySelector(`[data-choice="${focused}"]`)?.focus();
  controls();
  get('export-note').textContent = conflicts ? `Пересекающиеся правки пропущены: ${conflicts}. Сначала отмените принятую правку.` : exportInfo(current);
}

function renderCards(items) {
  const list = items.map((error) => {
    const card = node('article');
    const state = chosen(error);
    card.className = `error-card ${error.type} ${state}`;
    const badge = node('strong', labels[error.type]);
    badge.className = 'badge';
    const suggestion = node('p');
    suggestion.className = 'suggestion';
    suggestion.append(...context(error, true));
    const label = node('small', sourceOf(error));
    const action = node('div');
    action.className = 'card-actions';
    const number = current.errors.indexOf(error);
    for (const [key, title] of [['accepted', 'Принять'], ['rejected', 'Отклонить'], ['category', 'Принять все этого типа']]) {
      const button = node('button', title);
      const buttonId = `${number}-${key}`;
      button.dataset.choice = buttonId;
      if (key !== 'category') button.setAttribute('aria-pressed', state === key);
      button.onclick = () => key === 'category'
        ? applyChoice(current.errors.filter((item) => item.type === error.type && chosen(item) !== 'rejected'), 'accepted', buttonId)
        : applyChoice([error], state === key ? '' : key, buttonId);
      action.append(button);
    }
    card.append(badge, findingLink(error), suggestion, node('p', error.reason), label, action);
    card.addEventListener('click', (event) => {
      if (!event.target.closest('button')) jumpToFinding(error);
    });
    return card;
  });
  get('cards').replaceChildren(...(list.length ? list : [node('p', 'Нет замечаний по выбранным правилам.')]));
}

function readerNotice(message = '', failed = false) {
  get('reader-notice').hidden = !message;
  get('reader-message').textContent = message;
  get('retry-preview').hidden = !failed;
}

function freshFrame() {
  const previous = get('word-preview');
  const frame = previous.cloneNode(false);
  frame.removeAttribute('src');
  frame.hidden = true;
  previous.replaceWith(frame);
  return frame;
}

function cancelWordPreview() {
  previewToken += 1;
  clearTimeout(previewTimeout);
  wordReader = null;
  if (get('word-preview').hasAttribute('src')) freshFrame();
  get('compatible-preview').hidden = true;
  get('compatible-preview').replaceChildren();
  get('preview').hidden = false;
  get('zoom').hidden = true;
  get('zoom').setAttribute('aria-pressed', 'false');
  readerNotice();
}

async function readerFailed() {
  const { report, selected, pending } = wordReader;
  cancelWordPreview();
  const token = previewToken;
  wordReader = { token, pending };
  readerNotice('Открываем DOCX в режиме совместимости…');
  try {
    const { compatiblePreview } = await import('./word-compatible.mjs');
    const { page, marks } = await compatiblePreview(originalFiles.get(report), report, selected);
    if (token !== previewToken) return;
    const container = get('compatible-preview');
    container.replaceChildren(page);
    container.hidden = false;
    get('preview').hidden = true;
    wordReader.marks = marks;
    wordReader.rendered = true;
    readerNotice('DOCX открыт в режиме совместимости. Таблицы и основное форматирование доступны. Разбивка на страницы, рисунки и колонтитулы могут отличаться.', true);
    if (wordReader.pending) jumpToFinding(wordReader.pending);
  } catch {
    if (token !== previewToken) return;
    const finding = wordReader.pending;
    wordReader = null;
    readerNotice('Этот DOCX удалось прочитать только как текст.', true);
    if (finding) showPlainFinding(finding);
  }
}

async function renderWordPreview(report, selected) {
  cancelWordPreview();
  const file = originalFiles.get(report);
  if (!file || !/\.docx$/i.test(report.name)) return;
  const token = previewToken;
  wordReader = { token, report, selected };
  readerNotice('Подготавливаем предпросмотр Word…');
  previewTimeout = setTimeout(() => { if (token === previewToken) readerFailed(); }, 12000);
  try {
    const { patchWord } = await import('./word.mjs');
    const suggested = await patchWord(file, report, selected, true);
    const bytes = await suggested.file.arrayBuffer();
    if (token !== previewToken) return;
    wordReader.bytes = bytes;
    wordReader.bookmarks = suggested.bookmarks;
    freshFrame().src = `./preview.html?v=word-compat-1#${token}`;
  } catch {
    if (token === previewToken) readerFailed();
  }
}

window.addEventListener('message', (event) => {
  const frame = get('word-preview');
  if (event.source !== frame.contentWindow || event.origin !== 'null' || !wordReader || event.data?.token !== wordReader.token) return;
  if (event.data.kind === 'reader-ready') {
    const bytes = wordReader.bytes;
    if (!bytes) return;
    wordReader.bytes = null;
    frame.contentWindow.postMessage({ kind: 'render-docx', token: wordReader.token, bytes }, '*', [bytes]);
    return;
  }
  if (event.data.kind === 'jump-failed') {
    get('jump-message').textContent = 'В Word не удалось выделить это место. Оно видно в контексте замечания.';
    return;
  }
  if (event.data.kind !== 'reader-result') return;
  clearTimeout(previewTimeout);
  if (!event.data.rendered) { readerFailed(); return; }
  wordReader.rendered = true;
  frame.hidden = false;
  get('preview').hidden = true;
  get('zoom').hidden = false;
  readerNotice();
  if (wordReader.pending) jumpToFinding(wordReader.pending);
});

function showPlainFinding(error) {
  const mark = get('preview').querySelector(`[data-finding="${current.errors.indexOf(error)}"]`);
  if (mark) mark.focus();
  else get('jump-message').textContent = 'Выбранное замечание пересекается с другим выделением. Фрагмент указан в карточке.';
}

function jumpToFinding(error) {
  lastFinding = error;
  get('jump-message').textContent = '';
  const fromTable = get('tab-table').getAttribute('aria-selected') === 'true';
  switchTab('preview', fromTable);
  if (!wordReader) { showPlainFinding(error); return; }
  if (!wordReader.rendered) { wordReader.pending = error; return; }
  wordReader.pending = null;
  if (wordReader.marks) {
    const mark = wordReader.marks.get(error);
    if (mark) {
      mark.focus({ preventScroll: true });
      mark.scrollIntoView({ block: 'center', inline: 'nearest' });
    } else {
      get('jump-message').textContent = 'Этот фрагмент указан в карточке замечания.';
    }
    return;
  }
  const name = wordReader.bookmarks.get(error);
  if (!name) {
    get('jump-message').textContent = 'У замечания нет видимой привязки в Word. Фрагмент указан в карточке.';
    return;
  }
  const frame = get('word-preview');
  frame.scrollIntoView({ block: 'nearest' });
  frame.contentWindow.postMessage({ kind: 'jump-docx', token: wordReader.token, name }, '*');
}

function renderFindings() {
  hideTooltip();
  lastFinding = null;
  get('jump-message').textContent = '';
  const selected = selectedErrors();
  get('no-findings').hidden = selected.length > 0;
  get('table-wrap').hidden = selected.length === 0;
  get('findings').replaceChildren(...selected.map((error) => {
    const row = node('tr');
    const badge = node('span', labels[error.type]);
    badge.className = `badge ${error.type}`;
    const type = node('td');
    type.append(badge);
    row.className = error.type;
    row.addEventListener('click', (event) => { if (!event.target.closest('button')) jumpToFinding(error); });
    const initial = node('td');
    initial.append(findingLink(error));
    const corrected = node('td');
    corrected.className = 'corrected-context';
    const correction = node('span');
    correction.append(...context(error, true));
    corrected.append(correction);
    const cells = [type, initial, corrected, node('td', error.reason), node('td', sourceOf(error))];
    for (const [index, label] of ['Тип', 'В документе', 'Рекомендация', 'Объяснение', 'Источник'].entries()) cells[index].dataset.label = label;
    row.append(...cells);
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
    mark.dataset.finding = current.errors.indexOf(part.finding);
    mark.tabIndex = 0;
    mark.addEventListener('pointerenter', () => showTooltip(mark, part.finding));
    mark.addEventListener('pointerleave', () => { if (document.activeElement !== mark) hideTooltip(); });
    mark.addEventListener('focus', () => showTooltip(mark, part.finding));
    mark.addEventListener('blur', hideTooltip);
    mark.addEventListener('click', () => showTooltip(mark, part.finding));
    contents.append(mark);
    count += 1;
  }
  get('finding-nav').hidden = count === 0 && !/\.docx$/i.test(current.name);
  get('previous').hidden = count === 0;
  get('next').hidden = count === 0;
  get('preview').replaceChildren(contents);
  renderCards(selected);
  renderWordPreview(current, selected);
}

function renderFilters(report) {
  filter = '';
  get('legal').checked = false;
  get('legal-label').hidden = report.errors.length === 0;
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

function exportInfo(report) {
  if (/\.pdf$/i.test(report.name)) return 'Для PDF доступна проверка текста. Для правок с сохранением оформления загрузите исходный DOCX.';
  const count = report.errors.filter((error) => chosen(error) === 'accepted').length;
  return count ? `Принято исправлений: ${count}. Исходный файл сохранится без изменений.` : 'Примите замечания, чтобы скачать исправленный файл.';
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
    get('export-note').textContent = exportInfo(report);
    switchTab('preview');
    renderFilters(report);
    renderFindings();
    get('result-title').focus();
  } else {
    cancelWordPreview();
    for (const id of ['document-name', 'metrics', 'preview', 'findings', 'filter-options', 'export-note', 'cards']) get(id).replaceChildren();
  }
  renderHistory();
}

function passport(report) {
  const summary = node('div');
  summary.className = 'passport';
  const total = report.errors.length;
  const counts = new Map();
  for (const { type } of report.errors) counts.set(type, (counts.get(type) ?? 0) + 1);
  const highest = Math.max(0, ...counts.values());
  const leaders = [...counts].filter(([, count]) => count === highest).map(([type]) => labels[type].toLowerCase());
  const plural = new Intl.PluralRules('ru').select(total);
  const count = `${total} ${({ one: 'замечание', few: 'замечания' })[plural] ?? 'замечаний'}`;
  summary.append(node('strong', count));
  if (total) summary.append(node('small', leaders.length === 1 ? `Чаще всего — ${leaders[0]}.` : leaders.length <= 3
    ? `Примерно поровну: ${leaders.join(', ')}.` : 'Замечания разных типов.'));
  return summary;
}

function renderHistory() {
  get('empty-history').hidden = history.length > 0;
  get('history').replaceChildren(...history.map((report) => {
    const item = node('li');
    const open = node('button', report.name);
    if (report === current) open.setAttribute('aria-current', 'true');
    open.onclick = () => {
      input.value = '';
      folder.value = '';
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
    const info = passport(report);
    info.id = `passport-${history.indexOf(report)}`;
    open.setAttribute('aria-describedby', info.id);
    item.append(open, remove, info);
    return item;
  }));
  controls();
}

async function checkOne(file, useAi, key) {
  const start = performance.now();
  const result = await readDocument(file);
  let errors;
  if (useAi && key) {
    const { reviewWithLiteRouter } = await import('./literouter.mjs');
    errors = await reviewWithLiteRouter(result.text, key, review(result.text, index));
  } else if (useAi) {
    const response = await fetch(`${apiBase}api/review`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: result.text }),
    });
    if (!response.ok) throw new Error('Сервис ИИ не выполнил проверку. Можно повторить в базовом режиме.');
    errors = (await response.json()).errors;
  } else {
    errors = review(result.text, index).map((error) => ({ ...error, source: ({ toponym: 'Справочник топонимов', organization: 'Справочник организаций' })[error.type] ?? error.source }));
  }
  const report = { name: file.name, ...result, errors, mode: useAi ? 'ai' : 'private', elapsed: (performance.now() - start) / 1000 };
  originalFiles.set(report, file);
  decisions.set(report, new Map());
  return report;
}

function updateQueue() {
  get('queue-list').replaceChildren(...queue.map(({ report, name, error }) => {
    const item = node('li');
    if (report) {
      const button = node('button', name);
      button.onclick = () => showResult(report);
      item.append(button, node('small', `Замечаний: ${report.errors.length} · ФИО и должности: ${report.errors.filter(critical).length}`));
    } else {
      item.append(node('strong', name), node('small', error));
    }
    return item;
  }));
}

async function run(files, demo = false) {
  if (!files.length || !index || busy) return;
  const useAi = !demo && get('ai').checked;
  const key = useAi && !aiAvailable ? get('lite-key').value.trim() : '';
  if (useAi && !aiAvailable && !key) {
    status('Введите ключ LiteRouter для проверки с DeepSeek.', true);
    get('lite-key').focus();
    return;
  }
  busy = true;
  controls();
  status('Подготавливаем документы…');
  try {
    const documents = await batchFiles(files);
    if (documents.length === 1 && (demo || !(/\.zip$/i.test(files[0].name) || folder.files.length))) {
      status('Проверяем документ…');
      showResult(await checkOne(documents[0], useAi, key));
      status();
      return;
    }
    queue = [];
    const progress = get('progress');
    progress.max = documents.length;
    progress.value = 0;
    get('queue').hidden = false;
    updateQueue();
    status();
    for (const file of documents) {
      get('queue-status').textContent = `Проверяем ${queue.length + 1} из ${documents.length}. ${file.name}`;
      try {
        queue.push({ name: file.name, report: await checkOne(file, useAi, key) });
      } catch (error) {
        queue.push({ name: file.name, error: error.message });
      }
      progress.value = queue.length;
    }
    queue = queueOrder(queue);
    updateQueue();
    get('queue-status').textContent = `Проверено: ${queue.filter(({ report }) => report).length} из ${queue.length}. Приоритет у замечаний к ФИО и должностям.`;
    if (queue[0].report) showResult(queue[0].report);
  } catch (error) {
    status(error instanceof Error ? error.message : 'Не удалось проверить документы.', true);
  } finally {
    busy = false;
    controls();
  }
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = node('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function resetResult() {
  input.value = '';
  folder.value = '';
  get('ai').checked = false;
  showResult(null);
  status();
  get('upload-title').scrollIntoView({ block: 'nearest' });
  input.focus({ preventScroll: true });
}

function moveToFinding(step) {
  const findings = selectedErrors();
  const currentIndex = findings.indexOf(lastFinding);
  const next = currentIndex === -1 && step < 0 ? findings.length - 1 : (currentIndex + step + findings.length) % findings.length;
  if (findings[next]) jumpToFinding(findings[next]);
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
get('retry-preview').onclick = () => renderWordPreview(current, selectedErrors());
get('zoom').onclick = () => {
  const button = get('zoom');
  const enable = button.getAttribute('aria-pressed') !== 'true';
  button.setAttribute('aria-pressed', enable);
  get('word-preview').contentWindow.postMessage({ kind: 'zoom-docx', fit: !enable }, '*');
};
window.addEventListener('resize', positionTooltip);
window.addEventListener('scroll', positionTooltip, { passive: true });
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') hideTooltip(); });

input.onchange = () => { folder.value = ''; get('ai').checked = false; status(); controls(); };
folder.onchange = () => { input.value = ''; get('ai').checked = false; status(); controls(); };
get('ai').onchange = controls;
get('lite-key').oninput = controls;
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
  input.files = event.dataTransfer.files;
  input.onchange();
};
get('upload-form').onsubmit = (event) => { event.preventDefault(); run(selection()); };
get('demo').onclick = () => run([new File([demoText], 'Тестовое письмо.txt')], true);
get('legal').onchange = renderFindings;
get('save').onclick = () => {
  if (!current || history.includes(current)) return;
  history.unshift(current);
  if (history.length > 10) history.pop();
  renderHistory();
};
get('new').onclick = resetResult;
get('clear').onclick = () => {
  history.length = 0;
  queue = [];
  get('lite-key').value = '';
  updateQueue();
  get('queue').hidden = true;
  get('queue-status').textContent = '';
  resetResult();
};
get('csv').onclick = () => download(queueCsv(queue), 'ДелоТекст_сводка.csv');
get('word').onclick = async () => {
  busy = true;
  controls();
  try {
    const accepted = current.errors.filter((error) => chosen(error) === 'accepted');
    const file = originalFiles.get(current);
    const base = current.name.replace(/\.[^.]+$/, '');
    if (/\.docx$/i.test(current.name)) {
      const { patchWord } = await import('./word.mjs');
      const output = await patchWord(file, current, accepted);
      if (output.skipped.length === accepted.length) {
        get('export-note').textContent = 'Эти фрагменты защищены структурой Word. Измените их вручную по таблице.';
        return;
      }
      download(output.file, `${base}_исправлено.docx`);
      if (output.skipped.length) get('export-note').textContent = `Применено: ${accepted.length - output.skipped.length}. Сложные фрагменты для ручного исправления: ${output.skipped.length}.`;
    } else {
      let text = current.text;
      for (const error of [...accepted].reverse()) text = text.slice(0, error.start) + error.suggestion + text.slice(error.end);
      download(new Blob([text], { type: 'text/plain;charset=utf-8' }), `${base}_исправлено.txt`);
    }
  } catch {
    get('export-note').textContent = 'Не удалось сохранить исправленный файл. Замечания доступны в таблице.';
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

fetch(`${apiBase}api/status`, { headers: { Accept: 'application/json' } }).then(async (response) => {
  if (!response.ok) return;
  aiAvailable = (await response.json()).available === true;
  if (aiAvailable) get('lite-key').value = '';
  controls();
}).catch(() => {});
