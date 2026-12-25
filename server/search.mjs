// Пошук за назвою: прощає помилки й не зважає, кирилицею чи латиницею написано.
const MAP = { а: 'a', б: 'b', в: 'v', г: 'h', ґ: 'g', д: 'd', е: 'e', є: 'e', ё: 'e', э: 'e', ж: 'zh', з: 'z', и: 'i', і: 'i', ї: 'i', й: 'i', ы: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sh', ю: 'iu', я: 'ia', ь: '', ъ: '' };

/** «Океан Ельзи» і «Okean Elzy» → однакові слова. */
export function words(text) {
  return String(text).toLowerCase().replace(/[’'ʼ`]/g, '').replace(/[а-яёєіїґ]/g, (c) => MAP[c] ?? c)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ł/g, 'l')
    .replace(/oo/g, 'u').replace(/kh/g, 'h').replace(/x/g, 'ks').replace(/w/g, 'v').replace(/[yj]/g, 'i').replace(/c(?!h)/g, 'k').replace(/g/g, 'h')
    .replace(/(.)\1+/g, '$1').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}
function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
const exact = (q, w) => w.startsWith(q) || (q.length >= 4 && w.includes(q));
const close = (q, w) => exact(q, w) || (q.length >= 4 && distance(q, w) <= (q.length >= 7 ? 2 : 1));

/** Спершу точні збіги, а якщо їх немає, то схожі. */
export function find(items, query, label) {
  const q = words(query);
  if (!q.length || q.join('').length < 2) return [];
  const list = items.map((x) => ({ x, w: words(label(x)) }));
  for (const test of [exact, close]) {
    const hits = list.filter(({ w }) => q.every((a) => w.some((b) => test(a, b))));
    if (hits.length) {
      const full = hits.filter(({ w }) => w.join(' ') === q.join(' '));
      return (full.length ? full : hits).map(({ x }) => x);
    }
  }
  return [];
}
