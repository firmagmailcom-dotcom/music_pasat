// Логіка бота. `tg(method, params)` надсилає запит у Telegram, `store.change(userId, fn)` зберігає дані користувача.
import { findSong, looksLikeYoutube, serviceButtons, youtubeId } from './music.mjs';
import { find } from './search.mjs';

const PAGE = 8;
const LIMIT = 2000;
const MENU = { files: '🎵 Мої файли', favs: '❤️ Улюблені', help: 'Як користуватися' };
const keyboard = { keyboard: [[MENU.files, MENU.favs], [MENU.help]].map((r) => r.map((text) => ({ text }))), resize_keyboard: true, is_persistent: true };
const HELP = `<b>Що я вмію</b>

🔗 <b>Знайти пісню.</b> Надішліть посилання з YouTube або YouTube Music. Я покажу назву, виконавця й кнопки, щоб відкрити її у Spotify, Apple Music чи Deezer.

🎵 <b>Зберігати ваші mp3.</b> Надішліть мені аудіофайл, і він залишиться у вашій бібліотеці. Щоб дати йому свою назву, напишіть її в підписі до файлу.

🔎 <b>Кинути пісню.</b> Напишіть назву або виконавця, і я надішлю файл із вашої бібліотеки.

👥 <b>Шукати у вашій групі або каналі.</b> Додайте мене адміністратором із правом видаляти повідомлення (у каналі ще й публікувати). Пишете там назву пісні, а я прибираю ваше повідомлення і кидаю пісню.
Пісні, що були там до мене, перешліть мені сюди.

Вашу бібліотеку бачите лише ви.`;

const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const label = (x) => [x.artist, x.title].filter(Boolean).join(' - ');
const empty = () => ({ files: [], favs: [] });
const emptyChannel = () => ({ title: '', username: '', songs: [], temp: [] });
const CHANNEL_LIMIT = 5000;
const TARGET_TIME = 30 * 60 * 1000;
const isGroup = (chat) => ['group', 'supergroup'].includes(chat.type);
const channelKey = (id) => `channel-${id}`;
const isAudio = (msg) => Boolean(msg.audio) || /^audio\//.test(msg.document?.mime_type ?? '');
/** Посилання на повідомлення в каналі */
const postLink = (chat, id) => (chat.username ? `https://t.me/${chat.username}/${id}` : `https://t.me/c/${String(chat.id).replace(/^-100/, '')}/${id}`);
function songInfo(msg) {
  const a = msg.audio ?? msg.document;
  const name = (a.file_name ?? '').replace(/\.[a-z0-9]{2,4}$/i, '').replace(/_/g, ' ').trim();
  return { artist: cut(a.performer ?? '', 200), title: cut(a.title || name || (msg.caption ?? '').split('\n')[0].trim() || 'Без назви', 200) };
}

export function createBot({ tg, store, fetcher = fetch }) {
  const say = (chat, text, buttons) => tg('sendMessage', {
    chat_id: chat, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: buttons ? { inline_keyboard: buttons } : chat > 0 ? keyboard : undefined,
  });
  const load = async (user) => (await store.read(user)) ?? empty();

  function songCard(song, saved) {
    return {
      text: `<b>${esc(cut(song.title, 300))}</b>\n${esc(cut(song.artist, 200))}`,
      buttons: [...serviceButtons(label(song), song), [saved ? { text: 'Прибрати з улюблених', callback_data: `u:${song.id}` } : { text: '❤️ В улюблені', callback_data: `s:${song.id}` }]],
    };
  }
  async function sendSong(chat, song, saved) {
    const { text, buttons } = songCard(song, saved);
    if (song.cover) {
      try {
        return await tg('sendPhoto', { chat_id: chat, photo: song.cover, caption: text, parse_mode: 'HTML', reply_markup: { inline_keyboard: buttons } });
      } catch { /* обкладинка не завантажилася, надішлемо текстом */ }
    }
    return say(chat, text, buttons);
  }
  /** Надіслати збережений файл. Аудіо, яке прийшло документом, Telegram віддає лише документом. */
  async function sendStored(chat, fileId, button) {
    const params = { chat_id: chat, disable_notification: chat < 0, reply_markup: { inline_keyboard: button ? [[button]] : [] } };
    try {
      return await tg('sendAudio', { ...params, audio: fileId });
    } catch (err) {
      if (!/type of file|of type document/i.test(err.message)) throw err;
      return tg('sendDocument', { ...params, document: fileId });
    }
  }
  const sendFile = (chat, f) => sendStored(chat, f.fileId, { text: 'Видалити з бібліотеки', callback_data: `d:${f.id}` });

  function listView(kind, items, page) {
    const pages = Math.max(1, Math.ceil(items.length / PAGE));
    const n = Math.min(Math.max(0, page), pages - 1);
    const buttons = items.slice(n * PAGE, n * PAGE + PAGE).map((x) => [{ text: cut(label(x), 60), callback_data: `${kind === 'files' ? 'f' : 'o'}:${x.id}` }]);
    if (pages > 1) buttons.push([...(n ? [{ text: '← Назад', callback_data: `l:${kind}:${n - 1}` }] : []), ...(n < pages - 1 ? [{ text: 'Далі →', callback_data: `l:${kind}:${n + 1}` }] : [])]);
    return { text: `<b>${kind === 'files' ? 'Мої файли' : 'Улюблені'}</b>: ${items.length}${pages > 1 ? `, сторінка ${n + 1} з ${pages}` : ''}`, buttons };
  }
  async function showList(chat, user, kind) {
    const items = (await load(user))[kind];
    if (!items.length) return say(chat, kind === 'files' ? 'Тут поки порожньо. Надішліть мені mp3, і я його збережу.' : 'Тут поки порожньо. Надішліть посилання з YouTube і натисніть «В улюблені».');
    const v = listView(kind, items, 0);
    return say(chat, v.text, v.buttons);
  }

  async function saveFile(chat, user, msg) {
    const a = msg.audio ?? msg.document;
    const custom = (msg.caption ?? '').trim();
    const file = custom ? { artist: '', title: custom } : songInfo(msg);
    const result = await store.change(user, empty, (d) => {
      const old = d.files.find((f) => f.unique === a.file_unique_id);
      if (old) { if (custom) Object.assign(old, file); return custom ? 'renamed' : 'same'; }
      if (d.files.length >= LIMIT) return 'full';
      d.files.unshift({ id: crypto.randomUUID().slice(0, 12), unique: a.file_unique_id, fileId: a.file_id, artist: cut(file.artist, 200), title: cut(file.title, 200) });
      return 'saved';
    });
    const text = { saved: 'Збережено', renamed: 'Назву змінено', same: 'Цей файл уже є в бібліотеці', full: `У бібліотеці вже ${LIMIT} файлів, це максимум. Видаліть щось непотрібне` }[result];
    return say(chat, result === 'full' ? text : `${text}: <b>${esc(label(file))}</b>`);
  }

  // ---------- Канал і група ----------
  const remove = (chat, id) => tg('deleteMessage', { chat_id: chat, message_id: id }).then(() => true, () => false);
  const memberStatus = async (chat, user) => (await tg('getChatMember', { chat_id: chat, user_id: user }).catch(() => null))?.status;
  const isAdmin = async (chat, user) => ['creator', 'administrator'].includes(await memberStatus(chat, user));

  /** Запам’ятати, під яким номером пісня лежить у каналі. */
  function remember(chat, messageId, msg) {
    const unique = (msg.audio ?? msg.document).file_unique_id;
    return store.change(channelKey(chat.id), emptyChannel, (d) => {
      Object.assign(d, { title: chat.title ?? d.title, username: chat.username ?? '' });
      const old = d.songs.find((s) => s.id === messageId || s.unique === unique);
      const song = { id: Math.max(messageId, old?.id ?? 0), unique, ...songInfo(msg) };
      if (old) Object.assign(old, song);
      else if (d.songs.length < CHANNEL_LIMIT) d.songs.unshift(song);
      return d.songs.length;
    });
  }
  /** Запам’ятати пісню групи. Зберігаємо сам файл: у групі повідомлення можуть зникнути. */
  function rememberInGroup(chat, msg) {
    const a = msg.audio ?? msg.document;
    return store.change(channelKey(chat.id), emptyChannel, (d) => {
      d.group = true;
      if (chat.title) d.title = chat.title;
      const old = d.songs.find((s) => s.unique === a.file_unique_id);
      if (old) Object.assign(old, songInfo(msg), { fileId: a.file_id });
      else if (d.songs.length < CHANNEL_LIMIT) d.songs.unshift({ id: crypto.randomUUID().slice(0, 12), unique: a.file_unique_id, fileId: a.file_id, ...songInfo(msg) });
      return d.songs.length;
    });
  }
  const forget = (channel, id) => store.change(channelKey(channel), emptyChannel, (d) => { d.songs = d.songs.filter((s) => s.id !== id); });
  /** Скопіювати пісню з каналу. false, якщо її звідти вже видалили. */
  async function copySong(channel, song, to) {
    if (song.fileId) return (await sendStored(to, song.fileId, to === channel.id ? { text: 'Прибрати з пошуку', callback_data: `r:${song.id}` } : null)).message_id;
    try {
      const sent = await tg('copyMessage', { chat_id: to, from_chat_id: channel.id, message_id: song.id, disable_notification: true, reply_markup: { inline_keyboard: [[{ text: 'Показати в каналі', url: postLink(channel, song.id) }]] } });
      return sent.message_id;
    } catch (err) {
      if (!/message to copy not found|message_id_invalid|can't be copied/i.test(err.message)) throw err;
      await forget(channel.id, song.id);
      return false;
    }
  }

  async function onChannelPost(msg, edited) {
    const chat = msg.chat;
    if (isAudio(msg)) return remember(chat, msg.message_id, msg);
    if (!edited) await searchInChat(msg);
  }
  /** Група стала супергрупою, і Telegram дав їй новий номер. */
  async function onMigrate(from, to) {
    const old = await store.read(channelKey(from));
    if (!old) return;
    await store.change(channelKey(to), emptyChannel, (d) => {
      Object.assign(d, { group: true, title: d.title || old.title, owner: d.owner ?? old.owner });
      d.songs.push(...old.songs.filter((s) => !d.songs.some((x) => x.unique === s.unique)));
    });
    if (old.owner) await store.change(old.owner, empty, (d) => {
      d.channels = [...new Set((d.channels ?? []).map((id) => (id === from ? to : id)))];
      if (d.target?.id === from) d.target.id = to;
    });
  }
  async function onGroupMessage(msg) {
    if (msg.migrate_to_chat_id) return onMigrate(msg.chat.id, msg.migrate_to_chat_id);
    if (isAudio(msg)) return rememberInGroup(msg.chat, msg);
    if (!msg.reply_to_message && !msg.via_bot) await searchInChat(msg);
  }

  /** Людина написала в каналі чи групі назву пісні. */
  async function searchInChat(msg) {
    const chat = msg.chat;
    const place = isGroup(chat) ? 'групи' : 'каналу';
    const text = (msg.text ?? '').trim();
    // Довгі повідомлення, повідомлення з посиланнями чи кількома рядками не чіпаємо: це не пошук
    if (!text || text.length > 100 || text.includes('\n') || text.startsWith('/') || msg.forward_origin || msg.entities?.some((e) => ['url', 'text_link'].includes(e.type))) return;

    const d = (await store.read(channelKey(chat.id))) ?? emptyChannel();
    const temp = [];
    let hits = find(d.songs, text, label);
    let found = false;
    while (hits.length === 1 && !found) {
      const id = await copySong(chat, hits[0], chat.id);
      if (id) { temp.push(id); found = true; } else { d.songs = d.songs.filter((s) => s !== hits[0]); hits = find(d.songs, text, label); }
    }
    const notice = async (t, buttons = []) => temp.push((await tg('sendMessage', { chat_id: chat.id, text: t, disable_notification: true, link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: buttons } })).message_id);
    if (!found && hits.length) {
      await notice(`Знайшов: ${hits.length}. ${hits.length > PAGE ? 'Показую перші, уточніть назву' : 'Натисніть потрібну'}`, hits.slice(0, PAGE).map((s) => [{ text: cut(label(s), 60), ...(s.fileId ? { callback_data: `g:${s.id}` } : { url: postLink(chat, s.id) }) }]));
      found = true;
    }
    if (found) {
      if (!(await remove(chat.id, msg.message_id))) await notice(`Не можу прибрати ваше повідомлення. Дайте мені в налаштуваннях ${place} право «Видалення повідомлень».`);
    } else {
      await notice(d.songs.length ? `Не знайшов «${text}» серед пісень ${place} (${d.songs.length}).` : `Я ще не знаю пісень ${isGroup(chat) ? 'цієї групи' : 'цього каналу'}. Перешліть їх мені в особисті повідомлення.`, [[{ text: 'Прибрати', callback_data: `x:${msg.message_id}:${msg.from?.id ?? ''}` }]]);
    }
    // Попередній результат пошуку прибираємо, щоб чат не засмічувався копіями
    const before = await store.change(channelKey(chat.id), emptyChannel, (x) => { const old = x.temp ?? []; x.temp = temp; return old; });
    await Promise.all(before.map((id) => remove(chat.id, id)));
  }

  const linkChannel = (user, id) => store.change(user, empty, (d) => { d.channels = [...new Set([id, ...(d.channels ?? [])])].slice(0, 20); });

  const setTarget = (user, id) => store.change(user, empty, (d) => { d.target = id ? { id, until: Date.now() + TARGET_TIME } : null; });
  const doneButton = [[{ text: 'Готово, більше не додавати', callback_data: 't:0' }]];

  /** Бота додали в групу або змінили йому права. */
  async function onGroupMembership(u) {
    const me = u.new_chat_member;
    if (me.status === 'member') return say(u.chat.id, 'Зробіть мене адміністратором групи з правом «Видалення повідомлень». Без цього я не бачу, що ви пишете.');
    if (me.status !== 'administrator') return;
    await store.change(channelKey(u.chat.id), emptyChannel, (d) => { Object.assign(d, { group: true, title: u.chat.title, owner: u.from.id }); });
    await linkChannel(u.from.id, u.chat.id);
    await setTarget(u.from.id, u.chat.id);
    const title = esc(u.chat.title);
    await say(u.from.id, me.can_delete_messages
      ? `Групу «${title}» підключено. Перешліть мені сюди старі пісні з неї, і я додам їх у пошук групи. Нові запам’ятаю сам. Потім пишіть у групі назву.`
      : `Мене додано в групу «${title}», але бракує права «Видалення повідомлень».`, me.can_delete_messages ? doneButton : undefined).catch(() => {});
  }

  /** Бота додали в канал або змінили йому права. */
  async function onMembership(u) {
    if (isGroup(u.chat)) return onGroupMembership(u);
    if (u.chat.type !== 'channel') return;
    const me = u.new_chat_member;
    if (me.status !== 'administrator') return;
    await store.change(channelKey(u.chat.id), emptyChannel, (d) => { Object.assign(d, { title: u.chat.title, username: u.chat.username ?? '' }); });
    await linkChannel(u.from.id, u.chat.id);
    const missing = [!me.can_post_messages && '«Публікація повідомлень»', !me.can_delete_messages && '«Видалення повідомлень»'].filter(Boolean);
    const text = missing.length ? `Мене додано в канал «${esc(u.chat.title)}», але бракує прав: ${missing.join(' і ')}.` : `Канал «${esc(u.chat.title)}» підключено. Нові пісні я запам’ятаю сам, а старі перешліть мені сюди. Потім пишіть у каналі назву.`;
    await say(u.from.id, text).catch(() => {});
  }

  /** Пісня, переслана з каналу в особисті. Повертає true, якщо вона стосується підключеного каналу. */
  async function onForward(chat, user, msg) {
    const o = msg.forward_origin;
    if (o?.type !== 'channel' || !(await store.read(channelKey(o.chat.id))) || !(await isAdmin(o.chat.id, user))) return false;
    const total = await remember(o.chat, o.message_id, msg);
    // Пересилають одразу десятки пісень, тому відповідаємо не на кожну
    const speak = await store.change(user, empty, (d) => {
      d.channels = [...new Set([o.chat.id, ...(d.channels ?? [])])].slice(0, 20);
      const quiet = Date.now() - (d.said ?? 0) < 8000;
      if (!quiet) d.said = Date.now();
      return !quiet;
    });
    if (speak) await say(chat, `Запам’ятовую пісні з каналу «${esc(o.chat.title)}». Уже є: ${total}. Скільки вийшло в кінці, покаже /channels`);
    return true;
  }
  /** Пісня для групи, яку людина зараз наповнює. */
  async function onGroupUpload(chat, user, msg) {
    const target = (await load(user)).target;
    if (!target || target.until < Date.now() || !(await isAdmin(target.id, user))) return false;
    const total = await rememberInGroup({ id: target.id }, msg);
    const speak = await store.change(user, empty, (d) => {
      if (d.target?.id === target.id) d.target.until = Date.now() + TARGET_TIME;
      const quiet = Date.now() - (d.said ?? 0) < 8000;
      if (!quiet) d.said = Date.now();
      return !quiet;
    });
    if (speak) await say(chat, `Додаю пісні в пошук групи. Уже є: ${total}. Скільки вийшло в кінці, покаже /channels`, doneButton);
    return true;
  }
  async function showChannels(chat, user) {
    const lines = [];
    const buttons = [];
    for (const id of (await load(user)).channels ?? []) {
      const c = await store.read(channelKey(id));
      if (!c || !(await isAdmin(id, user))) continue;
      lines.push(`«${esc(c.title)}»: пісень ${c.songs.length}`);
      if (c.group) buttons.push([{ text: cut(`Додати пісні в «${c.title}»`, 60), callback_data: `t:${id}` }]);
    }
    return say(chat, lines.length ? `<b>Ваші групи й канали</b>\n${lines.join('\n')}` : 'Груп і каналів поки немає. Додайте мене в групу або канал адміністратором із правом видаляти повідомлення.', buttons.length ? buttons : undefined);
  }

  async function search(chat, user, text) {
    const d = await load(user);
    const files = find(d.files, text, label);
    if (!files.length) {
      for (const id of d.channels ?? []) {
        const c = await store.read(channelKey(id));
        const hits = c ? find(c.songs, text, label) : [];
        if (!hits.length || ['left', 'kicked', undefined].includes(await memberStatus(id, user))) continue;
        if (hits.length === 1 && (await copySong({ id, username: c.username }, hits[0], chat))) return;
        if (hits.length > 1) return say(chat, `Знайшов у «${esc(c.title)}»: ${hits.length}. ${hits.length > PAGE ? 'Показую перші, уточніть назву.' : 'Яку надіслати?'}`, hits.slice(0, PAGE).map((s) => [{ text: cut(label(s), 60), callback_data: `c:${id}:${s.id}` }]));
      }
    }
    if (files.length === 1) return sendFile(chat, files[0]);
    if (files.length) return say(chat, `Знайшов у бібліотеці: ${files.length}. ${files.length > PAGE ? 'Показую перші, уточніть назву.' : 'Яку надіслати?'}`, files.slice(0, PAGE).map((f) => [{ text: cut(label(f), 60), callback_data: `f:${f.id}` }]));
    return say(chat, `Не знайшов «${esc(cut(text, 100))}» серед ваших пісень. Можна пошукати тут:`, serviceButtons(cut(text, 150)));
  }

  async function onMessage(msg) {
    const chat = msg.chat.id;
    if (isGroup(msg.chat)) return onGroupMessage(msg);
    if (msg.chat.type !== 'private') return;
    const user = msg.from.id;
    if (isAudio(msg)) return (await onForward(chat, user, msg)) || (await onGroupUpload(chat, user, msg)) || saveFile(chat, user, msg);
    const text = (msg.text ?? msg.caption ?? '').trim();
    if (!text) return say(chat, 'Надішліть посилання з YouTube, аудіофайл або назву пісні.');
    if (text === '/start') return say(chat, `Вітаю${msg.from.first_name ? `, ${esc(msg.from.first_name)}` : ''}!\n\n${HELP}`);
    if (text === '/help' || text === MENU.help) return say(chat, HELP);
    if (text === '/files' || text === MENU.files) return showList(chat, user, 'files');
    if (text === '/favorites' || text === MENU.favs) return showList(chat, user, 'favs');
    if (text === '/channels') return showChannels(chat, user);
    const id = youtubeId(text);
    if (id) {
      await tg('sendChatAction', { chat_id: chat, action: 'typing' }).catch(() => {});
      const song = await findSong(id, fetcher);
      if (!song) return say(chat, 'Не можу відкрити це відео. Можливо, воно видалене або закрите.');
      return sendSong(chat, song, (await load(user)).favs.some((x) => x.id === id));
    }
    if (looksLikeYoutube(text)) return say(chat, 'Це посилання не на одну пісню. Надішліть посилання на конкретне відео або трек, не на плейлист чи канал.');
    if (/^https?:\/\//i.test(text)) return say(chat, 'Я розумію лише посилання з YouTube та YouTube Music.');
    if (text.startsWith('/')) return say(chat, HELP);
    return search(chat, user, text);
  }

  async function onButton(q) {
    const chat = q.message?.chat.id;
    const user = q.from.id;
    const [action, a, b] = (q.data ?? '').split(':');
    const answer = (text) => tg('answerCallbackQuery', { callback_query_id: q.id, ...(text ? { text } : {}) }).catch(() => {});
    if (!chat) return answer('Це повідомлення застаріле');
    const redraw = (buttons) => tg('editMessageReplyMarkup', { chat_id: chat, message_id: q.message.message_id, reply_markup: { inline_keyboard: buttons } }).catch(() => {});

    if (action === 's') {
      const song = await findSong(a, fetcher);
      if (!song) return answer('Це відео вже недоступне');
      const ok = await store.change(user, empty, (d) => {
        if (d.favs.some((x) => x.id === a)) return true;
        if (d.favs.length >= LIMIT) return false;
        d.favs.unshift(song);
        return true;
      });
      if (!ok) return answer('Список улюблених заповнений');
      await redraw(songCard(song, true).buttons);
      return answer('Додано в улюблені');
    }
    if (action === 'u') {
      const song = await store.change(user, empty, (d) => { const i = d.favs.findIndex((x) => x.id === a); return i < 0 ? null : d.favs.splice(i, 1)[0]; });
      if (song) await redraw(songCard(song, false).buttons);
      return answer('Прибрано з улюблених');
    }
    if (action === 'o') {
      const song = (await load(user)).favs.find((x) => x.id === a);
      if (!song) return answer('Цієї пісні вже немає в списку');
      await sendSong(chat, song, true);
      return answer();
    }
    if (action === 'f') {
      const file = (await load(user)).files.find((x) => x.id === a);
      if (!file) return answer('Цього файлу вже немає в бібліотеці');
      await sendFile(chat, file);
      return answer();
    }
    if (action === 'd') {
      await store.change(user, empty, (d) => { d.files = d.files.filter((x) => x.id !== a); });
      await redraw([]);
      return answer('Видалено з бібліотеки. Повідомлення з піснею лишається в чаті');
    }
    if (action === 'x') {
      if (String(user) !== b && !(await isAdmin(chat, user))) return answer('Це може зробити адміністратор або той, хто шукав');
      await Promise.all([remove(chat, Number(a)), remove(chat, q.message.message_id)]);
      return answer();
    }
    if (action === 'g') {
      const song = (await store.read(channelKey(chat)))?.songs.find((s) => s.id === a);
      if (!song) return answer('Цієї пісні вже немає');
      const id = await copySong({ id: chat }, song, chat);
      await store.change(channelKey(chat), emptyChannel, (d) => { d.temp = [...(d.temp ?? []).filter((x) => x !== q.message.message_id), id]; });
      await remove(chat, q.message.message_id);
      return answer();
    }
    if (action === 'r') {
      if (!(await isAdmin(chat, user))) return answer('Це може зробити лише адміністратор групи');
      await forget(chat, a);
      await remove(chat, q.message.message_id);
      return answer('Прибрано з пошуку');
    }
    if (action === 't') {
      const id = Number(a);
      if (id && !(await isAdmin(id, user))) return answer('Це може зробити лише адміністратор групи');
      await setTarget(user, id);
      await say(chat, id ? 'Перешліть мені пісні, і я додам їх у пошук групи.' : 'Готово. Тепер ваші файли знову йдуть в особисту бібліотеку.', id ? doneButton : undefined);
      return answer();
    }
    if (action === 'c') {
      const c = await store.read(channelKey(a));
      const song = c?.songs.find((s) => String(s.id) === b);
      if (!song || ['left', 'kicked', undefined].includes(await memberStatus(a, user))) return answer('Цієї пісні вже немає');
      return answer((await copySong({ id: Number(a), username: c.username }, song, chat)) ? undefined : 'Цю пісню видалили з каналу');
    }
    if (action === 'l' && ['files', 'favs'].includes(a)) {
      const v = listView(a, (await load(user))[a], Number(b) || 0);
      await tg('editMessageText', { chat_id: chat, message_id: q.message.message_id, text: v.text, parse_mode: 'HTML', reply_markup: { inline_keyboard: v.buttons } }).catch(() => {});
    }
    return answer();
  }

  return async function handle(update) {
    const chat = update.message?.chat.id ?? update.callback_query?.message?.chat.id;
    try {
      if (update.message) await onMessage(update.message);
      else if (update.channel_post) await onChannelPost(update.channel_post);
      else if (update.edited_channel_post) await onChannelPost(update.edited_channel_post, true);
      else if (update.my_chat_member) await onMembership(update.my_chat_member);
      else if (update.callback_query) await onButton(update.callback_query);
    } catch (err) {
      console.error(err);
      if (update.callback_query) await tg('answerCallbackQuery', { callback_query_id: update.callback_query.id, text: 'Щось пішло не так. Спробуйте ще раз' }).catch(() => {});
      else if (chat) await say(chat, 'Щось пішло не так. Спробуйте ще раз за хвилину.').catch(() => {});
    }
  };
}
