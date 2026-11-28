const allowed = /\.(?:docx|pdf|txt)$/i;
const fileLimit = 10 * 1024 * 1024;
const totalLimit = 100 * 1024 * 1024;

export async function batchFiles(selection) {
  if (selection.length > 1 && selection.some((file) => /\.zip$/i.test(file.name))) throw new Error('Загружайте ZIP отдельно от других файлов.');
  let files = [...selection].filter((file) => allowed.test(file.name));
  if (selection.length === 1 && /\.zip$/i.test(selection[0].name)) {
    const archive = selection[0];
    if (archive.size > totalLimit) throw new Error('Архив превышает 100 МБ.');
    const { unzipSync } = await import('./vendor/fflate.mjs');
    let total = 0;
    let entries = 0;
    let count = 0;
    const buffers = unzipSync(new Uint8Array(await archive.arrayBuffer()), { filter({ name, originalSize }) {
      entries += 1;
      if (entries > 2000) throw new Error('В архиве слишком много файлов.');
      if (!allowed.test(name) || /(?:^|\/)(?:\.\.|__MACOSX)(?:\/|$)|[\\:\u0000]/.test(name)) return false;
      total += originalSize;
      count += 1;
      if (count > 60 || total > totalLimit || originalSize > fileLimit) throw new Error('Допустимо до 60 документов, до 10 МБ каждый и до 100 МБ суммарно.');
      return true;
    } });
    files = Object.entries(buffers).map(([name, bytes]) => new File([bytes], name.split('/').pop()));
  }
  if (!files.length) throw new Error('В подборке нет документов DOCX, PDF или TXT.');
  if (files.length > 60 || files.reduce((sum, file) => sum + file.size, 0) > totalLimit) throw new Error('Допустимо до 60 документов и до 100 МБ суммарно.');
  return files;
}

export const critical = ({ type }) => type === 'fio' || type === 'position';
export const legallyRelevant = (error) => critical(error) || ['toponym', 'organization'].includes(error.type);

export function queueOrder(items) {
  return [...items].sort((a, b) => Number(Boolean(b.report)) - Number(Boolean(a.report))
    || (b.report?.errors.filter(critical).length ?? 0) - (a.report?.errors.filter(critical).length ?? 0)
    || (b.report?.errors.filter(legallyRelevant).length ?? 0) - (a.report?.errors.filter(legallyRelevant).length ?? 0));
}

export function queueCsv(items) {
  const rows = [['Документ', 'Статус', 'Режим', 'Замечания', 'ФИО и должности', 'Юридически значимые (проверить)', 'Ошибка обработки']];
  for (const { report, name, error } of items) {
    rows.push([name, report ? 'Проверен' : 'Ошибка', report?.mode === 'ai' ? 'ИИ' : report ? 'Локальный' : '', report?.errors.length ?? '',
      report?.errors.filter(critical).length ?? '', report?.errors.filter(legallyRelevant).length ?? '', error ?? '']);
  }
  const cell = (value) => {
    const text = String(value);
    const safe = /^[\u0000-\u0020]*[=+@-]|^[\t\r\n]/.test(text) ? `'${text}` : text;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  return new Blob(['\uFEFF', rows.map((row) => row.map(cell).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
}
