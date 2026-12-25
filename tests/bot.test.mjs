// npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTitle, youtubeId } from '../server/music.mjs';
import { find } from '../server/search.mjs';

const api = await import('../netlify/functions/bot.mjs').catch(() => null);
const skip = api ? false : 'спершу виконайте npm install';
const TOKEN = '1:TEST';

function world({ photoFails = false, down = false, noDelete = false, admins = [7], gone = [] } = {}) {
  let mid = 1000;
  const db = new Map(); let n = 0; const sent = [];
  const open = () => ({
    get: async (k) => { const e = db.get(k); return e ? JSON.parse(e.v) : null; },
    getWithMetadata: async (k) => { const e = db.get(k); return e ? { data: JSON.parse(e.v), etag: e.etag, metadata: {} } : null; },
    setJSON: async (k, v, o) => { const e = db.get(k); if ((o.onlyIfNew && e) || (o.onlyIfMatch && e?.etag !== o.onlyIfMatch)) return { modified: false }; db.set(k, { v: JSON.stringify(v), etag: `"${++n}"` }); return { modified: true }; },
  });
  const fetcher = async (url, init) => {
    if (url.startsWith('https://api.telegram.org/')) {
      const method = url.split('/').pop(); const params = JSON.parse(init.body); sent.push({ method, ...params });
      if (method === 'getMe') return Response.json({ ok: true, result: { username: 'x_bot' } });
      if (method === 'sendPhoto' && photoFails) return Response.json({ ok: false, description: 'bad photo' });
      if (method === 'getChatMember') return Response.json({ ok: true, result: { status: admins.includes(params.user_id) ? 'administrator' : 'left' } });
      if (method === 'deleteMessage' && noDelete) return Response.json({ ok: false, description: 'no rights' });
      if (method === 'copyMessage' && gone.includes(params.message_id)) return Response.json({ ok: false, description: 'Bad Request: message to copy not found' });
      if (['copyMessage', 'sendMessage'].includes(method)) return Response.json({ ok: true, result: { message_id: ++mid } });
      return Response.json({ ok: true, result: true });
    }
    if (down) throw new Error('network');
    if (url.startsWith('https://www.youtube.com/oembed')) return url.includes('missing0000') ? new Response('Not Found', { status: 404 }) : Response.json({ title: 'Rick Astley - Never Gonna Give You Up (Official Video) (4K Remaster)', author_name: 'Rick Astley', thumbnail_url: 'https://i.ytimg.com/vi/x/hqdefault.jpg' });
    if (url.startsWith('https://itunes.apple.com/')) return Response.json({ results: [{ trackName: 'Other', artistName: 'Nobody', trackViewUrl: 'https://no' }, { trackName: 'Never Gonna Give You Up', artistName: 'Rick Astley', trackViewUrl: 'https://music.apple.com/x', artworkUrl100: 'https://a/100x100bb.jpg' }] });
    throw new Error(`unexpected ${url}`);
  };
  const opts = { token: TOKEN, fetcher, open };
  const call = (path, body, headers = {}) => api.handler(new Request(`https://s.test/api/${path}`, { method: 'POST', body: JSON.stringify(body ?? {}), headers }), 'https://s.test', opts);
  let secret;
  const connect = async () => { const r = await (await call('connect')).json(); secret = sent.find((s) => s.method === 'setWebhook').secret_token; sent.length = 0; return r; };
  const update = async (u) => { const from = sent.length; const r = await call('telegram', u, { 'x-telegram-bot-api-secret-token': secret }); assert.equal(r.status, 200); return sent.slice(from); };
  const msg = (extra, user = 7) => update({ message: { message_id: 1, chat: { id: user, type: 'private' }, from: { id: user, first_name: 'A<b>' }, ...extra } });
  const press = (data, user = 7) => update({ callback_query: { id: 'q', data, from: { id: user }, message: { message_id: 5, chat: { id: user } } } });
  const C = { id: -1001234567890, type: 'channel', title: 'Моя музика' };
  const post = (id, extra) => update({ channel_post: { message_id: id, chat: C, ...extra } });
  const join = (rights = {}) => update({ my_chat_member: { chat: C, from: { id: 7 }, new_chat_member: { status: 'administrator', can_post_messages: true, can_delete_messages: true, ...rights } } });
  const forward = (id, u, extra, user) => msg({ ...mp3(u, extra), forward_origin: { type: 'channel', chat: C, message_id: id } }, user);
  return { call, connect, msg, press, sent, post, join, forward, update, C };
}
const mp3 = (u, extra = {}) => ({ audio: { file_id: `F${u}`, file_unique_id: u, title: `Song ${u}`, performer: 'Гурт', ...extra } });
const last = (list) => list.at(-1);

test('розпізнає посилання', () => {
  const id = 'dQw4w9WgXcQ';
  for (const s of [`https://www.youtube.com/watch?v=${id}&list=RD1&t=3s`, `https://youtu.be/${id}?si=abc`, `https://music.youtube.com/watch?v=${id}&si=x`, `дивись youtube.com/shorts/${id} !`, `https://m.youtube.com/watch?app=desktop&v=${id}`]) assert.equal(youtubeId(s), id, s);
  for (const s of ['https://music.youtube.com/playlist?list=PL1', `https://evil.com/youtu.be/${id}`, `https://notyoutube.com/watch?v=${id}`, 'привіт']) assert.equal(youtubeId(s), null, s);
});
test('розбирає назву', () => {
  assert.deepEqual(parseTitle('Rick Astley - Never Gonna Give You Up (Official Video) (4K Remaster)', 'Rick Astley'), { artist: 'Rick Astley', title: 'Never Gonna Give You Up' });
  assert.deepEqual(parseTitle('Never Gonna Give You Up', 'Rick Astley - Topic'), { artist: 'Rick Astley', title: 'Never Gonna Give You Up' });
  assert.deepEqual(parseTitle('Обійми (Live)', 'Океан Ельзи'), { artist: 'Океан Ельзи', title: 'Обійми (Live)' });
});
test('чужі запити не проходять, без токена є пояснення', { skip }, async () => {
  const w = world(); assert.deepEqual(await w.connect(), { ok: true, username: 'x_bot' });
  assert.equal((await w.call('telegram', { message: {} })).status, 403);
  assert.equal((await w.call('telegram', {}, { 'x-telegram-bot-api-secret-token': 'a'.repeat(64) })).status, 403);
  const r = await api.handler(new Request('https://s.test/api/connect', { method: 'POST' }), 'https://s.test', { token: '' });
  assert.equal((await r.json()).reason, 'no-token');
});
test('посилання → картка → улюблені → прибрати', { skip }, async () => {
  const w = world(); await w.connect();
  const card = last(await w.msg({ text: 'https://youtu.be/dQw4w9WgXcQ' }));
  assert.equal(card.method, 'sendPhoto'); assert.equal(card.photo, 'https://a/600x600bb.jpg');
  assert.equal(card.reply_markup.inline_keyboard[0][1].url, 'https://music.apple.com/x');
  await w.press('s:dQw4w9WgXcQ'); await w.press('s:dQw4w9WgXcQ');
  const list = last(await w.msg({ text: '❤️ Улюблені' }));
  assert.match(list.text, /: 1$/); assert.equal(list.reply_markup.inline_keyboard[0][0].callback_data, 'o:dQw4w9WgXcQ');
  assert.ok((await w.press('o:dQw4w9WgXcQ')).some((s) => s.method === 'sendPhoto'));
  await w.press('u:dQw4w9WgXcQ');
  assert.match(last(await w.msg({ text: '/favorites' })).text, /порожньо/);
});
test('mp3: зберегти, знайти, перейменувати, видалити; чужа бібліотека закрита', { skip }, async () => {
  const w = world(); await w.connect();
  assert.match(last(await w.msg(mp3('a1'))).text, /Збережено: <b>Гурт - Song a1/);
  assert.match(last(await w.msg(mp3('a1'))).text, /уже є/);
  await w.msg(mp3('b2', { title: undefined, performer: undefined, file_name: 'Моя_пісня.mp3' }));
  const f = last(await w.msg({ text: 'моя ПІСНЯ' })); assert.deepEqual([f.method, f.audio], ['sendAudio', 'Fb2']);
  await w.msg({ ...mp3('a1'), caption: 'Весілля <3' });
  assert.equal(last(await w.msg({ text: 'весілля' })).audio, 'Fa1');
  assert.match(last(await w.msg({ text: 'весілля' }, 8)).text, /Не знайшов/);
  const id = f.reply_markup.inline_keyboard[0][0].callback_data;
  await w.press(id, 8); assert.equal(last(await w.msg({ text: 'пісня' })).audio, 'Fb2');
  await w.press(id); assert.match(last(await w.msg({ text: 'пісня' })).text, /Не знайшов/);
});
test('альбом із 12 файлів одночасно, сторінки, ліміт кнопок', { skip }, async () => {
  const w = world(); await w.connect();
  for (let i = 0; i < 12; i += 4) await Promise.all([0, 1, 2, 3].map((k) => w.msg(mp3(`z${i + k}`, { title: 'Довга назва '.repeat(20) + (i + k) }))));
  const list = last(await w.msg({ text: '/files' })); assert.match(list.text, /: 12, сторінка 1 з 2/); assert.equal(list.reply_markup.inline_keyboard.length, 9);
  const next = (await w.press('l:files:1'))[0]; assert.equal(next.method, 'editMessageText'); assert.equal(next.reply_markup.inline_keyboard.length, 5);
  for (const r of list.reply_markup.inline_keyboard.flat()) assert.ok(Buffer.byteLength(r.callback_data) <= 64);
});
test('помилки пояснюються, а не мовчать', { skip }, async () => {
  const w = world({ photoFails: true }); await w.connect();
  assert.equal(last(await w.msg({ text: 'https://youtu.be/dQw4w9WgXcQ' })).method, 'sendMessage');
  assert.match(last(await w.msg({ text: 'https://youtu.be/missing0000' })).text, /видалене або закрите/);
  assert.match(last(await w.msg({ text: 'https://music.youtube.com/playlist?list=PL1' })).text, /не на одну пісню/);
  assert.match(last(await w.msg({ text: 'https://open.spotify.com/x' })).text, /лише посилання/);
  assert.match(last(await w.msg({ sticker: {} })).text, /Надішліть/);
  assert.match(last(await w.msg({ text: '/start' })).text, /A&lt;b&gt;/);
  const d = world({ down: true }); await d.connect();
  assert.match(last(await d.msg({ text: 'https://youtu.be/dQw4w9WgXcQ' })).text, /Щось пішло не так/);
});

test('пошук прощає помилки та різні абетки', () => {
  const L = ['Океан Ельзи - Обійми', 'Skryabin - Старі фотографії', 'BoomBox - Вахтерам', 'The Hardkiss - Журавлі', 'Калуш - Штомбер вомбер', 'Океан Ельзи - Без бою'];
  const f = (q) => find(L, q, (x) => x);
  assert.deepEqual(f('обійми'), [L[0]]); assert.deepEqual(f('обийми'), [L[0]]); assert.deepEqual(f('okean elzy obiymy'), [L[0]]);
  assert.deepEqual(f('скрябін'), [L[1]]); assert.deepEqual(f('старі фотогрфії'), [L[1]]); assert.deepEqual(f('бумбокс'), [L[2]]);
  assert.deepEqual(f('хардкіс'), [L[3]]); assert.deepEqual(f('kalush'), [L[4]]); assert.equal(f('океан').length, 2);
  for (const q of ['', '!', 'а', 'привіт', 'щось зовсім інше']) assert.deepEqual(f(q), [], q);
});
const names = (list) => list.map((s) => s.method);
test('канал: пише назву → повідомлення зникає, пісня зʼявляється, стара копія прибирається', { skip }, async () => {
  const w = world(); await w.connect();
  assert.match(last(await w.join()).text, /підключено/);
  await w.post(10, mp3('a', { title: 'Обійми', performer: 'Океан Ельзи' }));
  await w.forward(3, 'b', { title: 'Вахтерам', performer: 'Бумбокс' });
  const one = await w.post(20, { text: 'обийми' });
  const copy = one.find((s) => s.method === 'copyMessage'); assert.deepEqual([copy.message_id, copy.chat_id, copy.from_chat_id], [10, w.C.id, w.C.id]);
  assert.equal(copy.reply_markup.inline_keyboard[0][0].url, 'https://t.me/c/1234567890/10');
  assert.deepEqual(one.filter((s) => s.method === 'deleteMessage').map((s) => s.message_id), [20]);
  const two = await w.post(21, { text: 'Вахтерам' });
  assert.equal(two.find((s) => s.method === 'copyMessage').message_id, 3);
  const del = two.filter((s) => s.method === 'deleteMessage').map((s) => s.message_id); assert.equal(del.length, 2); assert.ok(del.includes(21) && del.some((x) => x > 1000));
  assert.match(last(await w.msg({ text: '/channels' })).text, /пісень 2/);
  assert.equal(last(await w.msg({ text: 'обійми' })).method, 'copyMessage');
  assert.match(last(await w.msg({ text: 'обійми' }, 8)).text, /Не знайшов/);
});
test('канал: звичайні пости не чіпає, не знайшов — лишає, кілька — кнопки', { skip }, async () => {
  const w = world(); await w.connect(); await w.join();
  await w.post(10, mp3('a', { title: 'Перша', performer: 'Гурт' })); await w.post(11, mp3('b', { title: 'Друга', performer: 'Гурт' }));
  for (const text of ['Гурт '.repeat(30), 'Гурт\nконцерт', '/гурт']) assert.deepEqual(await w.post(20, { text }), []);
  assert.deepEqual(await w.post(20, { text: 'Гурт x.com', entities: [{ type: 'url' }] }), []);
  const many = await w.post(21, { text: 'гурт' }); const m = many.find((s) => s.method === 'sendMessage');
  assert.deepEqual(m.reply_markup.inline_keyboard.map((r) => r[0].url), ['https://t.me/c/1234567890/11', 'https://t.me/c/1234567890/10']);
  const none = await w.post(22, { text: 'нема такої' });
  assert.ok(!none.some((s) => s.method === 'deleteMessage' && s.message_id === 22)); assert.match(none[0].text, /Не знайшов/);
  const press = (user) => w.update({ callback_query: { id: 'q', data: 'x:22', from: { id: user }, message: { message_id: 1002, chat: w.C } } });
  assert.ok(!names(await press(8)).includes('deleteMessage')); assert.equal(names(await press(7)).filter((x) => x === 'deleteMessage').length, 2);
});
test('канал: видалена пісня, бракує прав, чужа людина', { skip }, async () => {
  const w = world({ gone: [10], noDelete: true }); await w.connect();
  assert.match(last(await w.join({ can_delete_messages: false })).text, /бракує прав: «Видалення/);
  await w.post(10, mp3('a', { title: 'Стара' })); assert.match(last((await w.post(20, { text: 'стара' })).filter((s) => s.method === 'sendMessage')).text, /ще не знаю/);
  await w.post(12, mp3('c', { title: 'Нова' })); assert.ok((await w.post(21, { text: 'нова' })).some((s) => /Не можу прибрати/.test(s.text ?? '')));
  const saved = await w.forward(30, 'z', { title: 'Чужа' }, 8); assert.match(last(saved).text, /Збережено/);
  assert.match(last(await w.msg({ text: '/channels' })).text, /пісень 1/);
});
test('переслано багато пісень: усі запам’ятав, відповів один раз', { skip }, async () => {
  const w = world(); await w.connect(); await w.join(); w.sent.length = 0;
  for (let i = 0; i < 40; i += 4) await Promise.all([0, 1, 2, 3].map((k) => w.forward(100 + i + k, `m${i + k}`, { title: `Трек ${i + k}` })));
  assert.equal(w.sent.filter((s) => s.method === 'sendMessage').length, 1);
  assert.match(last(await w.msg({ text: '/channels' })).text, /пісень 40/);
});
