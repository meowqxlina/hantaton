let fit = true;
const root = document.getElementById('content');
const token = Number(location.hash.slice(1));
let focusTimer;
let outlined;

function resizePage() {
  const sheet = root.querySelector('section.docx');
  if (!sheet) return;
  const scale = Math.min(1, (document.documentElement.clientWidth - 12) / (sheet.offsetWidth + 32));
  root.style.zoom = fit ? String(Math.max(0.2, scale)) : '1';
}

window.addEventListener('resize', resizePage);

function jump(name) {
  const start = document.getElementById(`${name}_a`);
  const end = document.getElementById(`${name}_b`);
  if (!start || !end) return false;
  start.scrollIntoView({ block: 'center', inline: 'nearest' });
  clearTimeout(focusTimer);
  outlined?.classList.remove('jump-outline');
  if (CSS.highlights && typeof Highlight === 'function') {
    const range = document.createRange();
    range.setStartAfter(start);
    range.setEndBefore(end);
    CSS.highlights.set('dt-target', new Highlight(range));
    focusTimer = setTimeout(() => CSS.highlights.delete('dt-target'), 1500);
  } else {
    outlined = start.nextElementSibling ?? start.parentElement;
    outlined.classList.add('jump-outline');
    focusTimer = setTimeout(() => outlined.classList.remove('jump-outline'), 1500);
  }
  return true;
}

window.addEventListener('message', async (event) => {
  if (event.source === parent && event.data?.kind === 'zoom-docx') {
    fit = event.data.fit === true;
    resizePage();
    return;
  }
  if (event.source === parent && event.data?.kind === 'jump-docx' && event.data.token === token) {
    if (!jump(event.data.name)) parent.postMessage({ kind: 'jump-failed', token }, event.origin);
    return;
  }
  if (event.source !== parent || event.data?.kind !== 'render-docx' || !(event.data.bytes instanceof ArrayBuffer)) return;
  if (event.data.token !== token) return;
  try {
    await window.docx.renderAsync(event.data.bytes, root, undefined, { renderAltChunks: false, useBase64URL: true, ignoreLastRenderedPageBreak: false });
    resizePage();
    for (const link of root.querySelectorAll('a')) link.removeAttribute('href');
    parent.postMessage({ kind: 'reader-result', token, rendered: true }, event.origin);
  } catch {
    parent.postMessage({ kind: 'reader-result', token, rendered: false }, event.origin);
  }
});

parent.postMessage({ kind: 'reader-ready', token }, '*');
