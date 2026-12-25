// Розпізнавання посилань YouTube і пошук пісні в музичних сервісах. Музику звідси бот не скачує.

const HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'];
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/** Дістати код відео з будь-якого посилання YouTube або YouTube Music у тексті. */
export function youtubeId(text) {
  for (const raw of String(text).match(/(?<![\w./-])(?:https?:\/\/)?(?:[a-z]+\.)?youtu(?:be\.com|\.be)\/\S+/gi) ?? []) {
    let url;
    try { url = new URL(/^https?:/i.test(raw) ? raw : `https://${raw}`); } catch { continue; }
    if (!HOSTS.includes(url.hostname.toLowerCase())) continue;
    const [first, second] = url.pathname.split('/').filter(Boolean);
    const id = url.hostname.toLowerCase() === 'youtu.be' ? first : ['shorts', 'live', 'embed'].includes(first) ? second : url.searchParams.get('v');
    if (VIDEO_ID.test(id ?? '')) return id;
  }
  return null;
}
export const looksLikeYoutube = (text) => /youtu(be\.com|\.be)/i.test(text);

/** «Rick Astley - Never Gonna Give You Up (Official Video)» → виконавець і назва. */
export function parseTitle(title, author) {
  const junk = /\s*[([][^)\]]*(official|video|audio|lyric|visuali[sz]er|remaster|\bhd\b|\bhq\b|\b4k\b|кліп|клип|прем[’'ʼ]?єра|премьера|текст)[^)\]]*[)\]]/gi;
  const clean = String(title).replace(junk, '').replace(/\s+/g, ' ').trim() || String(title).trim();
  const channel = String(author ?? '').replace(/\s+-\s+Topic$/i, '').replace(/VEVO$/, '').trim();
  const parts = clean.split(/\s+[-–—]\s+/);
  if (/\s-\sTopic$/i.test(author ?? '') || parts.length < 2) return { artist: channel, title: clean };
  return { artist: parts[0], title: parts.slice(1).join(' - ') };
}

const fold = (s) => String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

async function getJson(url, fetcher) {
  const res = await fetcher(url, { signal: AbortSignal.timeout(3500) });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return res.json();
}

/** Назва, виконавець та обкладинка за кодом відео. null, якщо відео немає або воно закрите. */
export async function findSong(id, fetcher = fetch) {
  let info;
  try {
    info = await getJson(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`, fetcher);
  } catch (err) {
    if (err.status) return null;
    throw err;
  }
  const song = { id, ...parseTitle(info.title, info.author_name), cover: info.thumbnail_url ?? '', apple: '' };
  // Точне посилання Apple Music, якщо назва й виконавець справді збіглися
  try {
    const { results = [] } = await getJson(`https://itunes.apple.com/search?media=music&entity=song&limit=5&term=${encodeURIComponent(`${song.artist} ${song.title}`)}`, fetcher);
    const same = (a, b) => a && b && (a.includes(b) || b.includes(a));
    const hit = results.find((r) => same(fold(r.trackName), fold(song.title)) && same(fold(r.artistName), fold(song.artist)));
    if (hit) {
      song.apple = hit.trackViewUrl;
      if (hit.artworkUrl100) song.cover = hit.artworkUrl100.replace('100x100', '600x600');
    }
  } catch { /* без Apple Music просто дамо пошук */ }
  return song;
}

/** Кнопки «відкрити в…» */
export function serviceButtons(query, { id, apple } = {}) {
  const q = encodeURIComponent(query);
  return [
    [{ text: 'Spotify', url: `https://open.spotify.com/search/${q}` }, { text: 'Apple Music', url: apple || `https://music.apple.com/search?term=${q}` }],
    [{ text: 'Deezer', url: `https://www.deezer.com/search/${q}` }, { text: 'YouTube Music', url: id ? `https://music.youtube.com/watch?v=${id}` : `https://music.youtube.com/search?q=${q}` }],
  ];
}
