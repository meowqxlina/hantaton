export const labels = {
  spelling: 'Орфография',
  punctuation: 'Пунктуация',
  fio: 'ФИО',
  position: 'Должность',
  toponym: 'Топоним',
  organization: 'Организация',
};

const normalize = (text) => text.toLowerCase().replaceAll('ё', 'е').replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim();

// RapidFuzz ratio is normalized Indel similarity, based on the longest common subsequence.
function similarity(left, right) {
  if (left === right) return 100;
  if (200 * Math.min(left.length, right.length) / (left.length + right.length) < 85) return 0;
  const row = new Uint16Array(right.length + 1);
  for (const character of left) {
    let diagonal = 0;
    for (let j = 1; j <= right.length; j += 1) {
      const above = row[j];
      row[j] = character === right[j - 1] ? diagonal + 1 : Math.max(above, row[j - 1]);
      diagonal = above;
    }
  }
  return 200 * row[right.length] / (left.length + right.length);
}

export function buildIndex(references) {
  const groups = new Map();
  for (const [type, entries] of Object.entries(references)) {
    for (const { canonical, aliases } of entries) {
      for (const alias of new Set([canonical, ...aliases])) {
        const key = normalize(alias);
        const count = key.split(' ').length;
        if (count < 2) continue;
        if (!groups.has(count)) groups.set(count, []);
        groups.get(count).push({ key, alias, canonical, type });
      }
    }
  }
  return groups;
}

export function review(text, index) {
  const errors = [...text.matchAll(/([А-Яа-яЁё]+),(?=[А-Яа-яЁё])/g)].map((match) => {
    const start = match.index + match[1].length;
    return {
      start, end: start + 1, original: ',', suggestion: ', ', type: 'punctuation',
      reason: 'После запятой между словами нужен пробел.', source: 'Локальное правило',
    };
  });
  const words = [...text.matchAll(/[А-Яа-яЁёA-Za-z]+(?:[-–][А-Яа-яЁёA-Za-z]+)*/g)];
  for (let i = 0; i < words.length; i += 1) {
    if (!/^[А-ЯЁA-Z]/.test(words[i][0])) continue;
    const start = words[i].index;
    for (const [count, choices] of index) {
      const last = words[i + count - 1];
      if (!last) continue;
      const end = last.index + last[0].length;
      const original = text.slice(start, end);
      if (original.includes('\n') || !/^[\p{L}\s–—-]+$/u.test(original)) continue;
      const normalized = normalize(original);
      if (choices.some(({ key }) => key === normalized)) continue;
      const ranked = new Map();
      for (const candidate of choices) {
        const score = similarity(normalized, candidate.key);
        if (score < 85) continue;
        const identity = normalize(candidate.canonical);
        if (score > (ranked.get(identity)?.score ?? 0)) ranked.set(identity, { ...candidate, score });
      }
      const [best, alternative] = [...ranked.values()].sort((a, b) => b.score - a.score);
      if (!best || best.score < 92 || (alternative && best.score - alternative.score < 5)) continue;
      errors.push({
        start, end, original, suggestion: best.alias, type: best.type,
        reason: 'Возможное расхождение со справочником. Проверьте контекст и падеж.',
        source: 'Региональный справочник', reference: best.canonical,
      });
    }
  }
  return errors.sort((a, b) => a.start - b.start || a.end - b.end);
}

// The full report keeps overlapping findings. The text view uses non-overlapping ranges.
export function* annotatedParts(text, findings) {
  let offset = 0;
  for (const finding of findings) {
    if (finding.start < offset) continue;
    if (finding.start > offset) yield { text: text.slice(offset, finding.start) };
    yield { text: text.slice(finding.start, finding.end), finding };
    offset = finding.end;
  }
  if (offset < text.length) yield { text: text.slice(offset) };
}
