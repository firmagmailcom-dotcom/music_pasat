// Приймає повідомлення від Telegram і підключає бота. Дані зберігаються у Netlify Blobs.
import { createHash, timingSafeEqual } from 'node:crypto';
import { getStore } from '@netlify/blobs';
import { createBot } from '../../server/bot.mjs';

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const secretFor = (token) => createHash('sha256').update(`webhook:${token}`).digest('hex');
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function telegram(token, fetcher = fetch) {
  return async (method, params = {}) => {
    const res = await fetcher(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params), signal: AbortSignal.timeout(6000),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(`Telegram ${method}: ${data.description}`);
    return data.result;
  };
}

/** Кожен користувач має власний запис. Паралельні зміни не затирають одна одну. */
export function userStore(open = getStore) {
  const db = open({ name: 'music-bot', consistency: 'strong' });
  const key = (id) => (typeof id === 'string' ? id : `user-${id}`);
  return {
    read: (user) => db.get(key(user), { type: 'json' }),
    async change(user, empty, fn) {
      for (let attempt = 0; attempt < 8; attempt++) {
        const found = await db.getWithMetadata(key(user), { type: 'json' });
        const data = found?.data ?? empty();
        const result = fn(data);
        const { modified } = await db.setJSON(key(user), data, found ? { onlyIfMatch: found.etag } : { onlyIfNew: true });
        if (modified) return result;
      }
      throw new Error('Не вдалося зберегти: забагато одночасних змін');
    },
  };
}

export async function handler(req, siteUrl, { token, fetcher = fetch, open } = {}) {
  const path = new URL(req.url).pathname;
  if (!token) return json({ ok: false, reason: 'no-token' }, path.endsWith('/telegram') ? 503 : 200);
  const tg = telegram(token, fetcher);

  if (path.endsWith('/telegram') && req.method === 'POST') {
    if (!same(req.headers.get('x-telegram-bot-api-secret-token') ?? '', secretFor(token))) return json({ ok: false }, 403);
    await createBot({ tg, store: userStore(open), fetcher })(await req.json());
    return json({ ok: true });
  }
  if (path.endsWith('/connect') && req.method === 'POST') {
    try {
      const me = await tg('getMe');
      await tg('setWebhook', { url: `${siteUrl}/api/telegram`, secret_token: secretFor(token), allowed_updates: ['message', 'callback_query', 'channel_post', 'edited_channel_post', 'my_chat_member'], max_connections: 4 });
      await tg('setMyCommands', { commands: [{ command: 'files', description: 'Мої файли' }, { command: 'favorites', description: 'Улюблені' }, { command: 'channels', description: 'Мої канали' }, { command: 'help', description: 'Як користуватися' }] });
      return json({ ok: true, username: me.username });
    } catch (err) {
      console.error(err);
      return json({ ok: false, reason: /Unauthorized|Not Found/i.test(err.message) ? 'bad-token' : 'telegram' });
    }
  }
  return json({ ok: false }, 404);
}

export default (req, context) => handler(req, context.site?.url ?? process.env.URL ?? new URL(req.url).origin, { token: (process.env.TELEGRAM_BOT_TOKEN ?? '').trim() });

export const config = { path: ['/api/telegram', '/api/connect'] };
