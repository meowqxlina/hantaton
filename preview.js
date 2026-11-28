let fit = true;
const root = document.getElementById('content');

function resizePage() {
  const sheet = root.querySelector('section.docx');
  if (!sheet) return;
  const scale = Math.min(1, (document.documentElement.clientWidth - 12) / (sheet.offsetWidth + 32));
  root.style.zoom = fit ? String(Math.max(0.2, scale)) : '1';
}

window.addEventListener('resize', resizePage);
window.addEventListener('message', async (event) => {
  if (event.source === parent && event.data?.kind === 'zoom-docx') {
    fit = event.data.fit === true;
    resizePage();
    return;
  }
  if (event.source !== parent || event.data?.kind !== 'render-docx' || !(event.data.bytes instanceof ArrayBuffer)) return;
  const { token, bytes } = event.data;
  try {
    await window.docx.renderAsync(bytes, root, undefined, { renderAltChunks: false, useBase64URL: true, ignoreLastRenderedPageBreak: false });
    resizePage();
    for (const link of root.querySelectorAll('a')) link.removeAttribute('href');
    parent.postMessage({ token, rendered: true }, event.origin);
  } catch {
    parent.postMessage({ token, rendered: false }, event.origin);
  }
});
