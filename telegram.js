import { messageParts, Problem, messageEntities, validDestination } from './model.js';

const isWrite = (method) => ['sendDocument', 'sendMessage', 'sendPhoto'].includes(method);

export async function discoverGroups(token, fetcher = fetch) {
  if (!/^\d{5,20}:[A-Za-z0-9_-]{20,}$/.test(token)) throw new Problem('telegram', 'Сначала введи токен бота.');
  let response;
  try {
    response = await fetcher('https://api.telegram.org/bot' + token + '/getUpdates', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ limit: 100, timeout: 0, allowed_updates: ['message'] }),
      signal: AbortSignal.timeout(12000), redirect: 'error',
    });
  } catch {
    throw new Problem('telegram', 'Не удалось получить ответ от Telegram.');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !Array.isArray(data?.result)) {
    const text = response.status === 409
      ? 'Этот бот уже подключён к webhook или другому сборщику. Используй отдельного бота или введи номера вручную.'
      : 'Telegram отклонил запрос. Проверь токен.';
    throw new Problem('telegram', text);
  }
  const routes = new Map();
  for (const { message } of data.result.reverse()) {
    const chat = message?.chat;
    if (!chat || !['group', 'supergroup'].includes(chat.type) || !/^\/avito_connect(?:@[a-z\d_]+)?\s*$/i.test(message.text || '')) continue;
    const route = { chatId: String(chat.id), threadId: message.is_topic_message ? String(message.message_thread_id) : '', label: chat.title || 'Группа' };
    const key = route.chatId + ':' + route.threadId;
    if (!routes.has(key)) routes.set(key, route);
  }
  return [...routes.values()].slice(0, 10);
}

export async function telegram(config, method, data, fetcher = fetch) {
  validDestination(config);
  const form = new FormData();
  form.set('chat_id', config.chatId);
  if (config.threadId) form.set('message_thread_id', config.threadId);
  for (const [key, value] of Object.entries(data)) {
    if (value instanceof Blob) form.set(key, value, data.fileName);
    else if (key !== 'fileName') form.set(key, typeof value === 'string' ? value : JSON.stringify(value));
  }

  let response;
  let result;
  try {
    response = await fetcher('https://api.telegram.org/bot' + config.token + '/' + method, {
      method: 'POST', body: form, signal: AbortSignal.timeout(20000), redirect: 'error',
    });
    result = await response.json();
  } catch {
    throw new Problem('telegram', 'Ответ Telegram потерян или недоступен. Проверь тему перед повтором.', { uncertain: isWrite(method) });
  }
  if (response.ok && result?.ok && Number.isInteger(result.result?.message_id)) return result.result.message_id;

  const known = response.status < 500 && result?.ok === false;
  const code = result?.error_code || response.status;
  const retryAfter = code === 429 ? Math.max(1000, (Number(result?.parameters?.retry_after) || 30) * 1000) : 0;
  let text = 'Telegram отклонил публикацию. Проверь Chat ID, тему и права бота.';
  if (code === 401) text = 'Telegram не принял токен бота.';
  if (code === 429) text = 'Telegram ограничил частоту отправки. Повтор после паузы.';
  throw new Problem('telegram', text, {
    stop: [400, 401, 403, 404].includes(code), uncertain: !known && isWrite(method), retryAfter,
  });
}

export async function deliver(record, asset, message, context) {
  if (record.status === 'sent' && record.documentId) return record;
  const { config, write, request = telegram } = context;
  const legacy = !record.deliveryStyle && Boolean(record.documentId);
  const style = record.deliveryStyle || (legacy ? 'legacy_document' : 'single_document');
  const frozenMessage = (record.deliveryStyle || legacy) && record.frozenMessage || message;
  if (style === 'single_document' && frozenMessage.length > 1024) {
    throw new Problem('data', 'Описание заказа длиннее 1024 символов. Сократи шаблон или передай этот заказ вручную, чтобы не разбивать его на сообщения.');
  }
  const { caption, replies } = style === 'single_document' ? { caption: frozenMessage, replies: [] } : messageParts(frozenMessage, { legacy: style === 'legacy_document' });
  const entities = messageEntities(caption);
  const route = [config.chatId, config.threadId].join(':');
  if (record.route && record.route !== route) {
    throw new Problem('settings', 'Тема изменилась после начала отправки. Проверь, куда попала первая часть.', { stop: true });
  }
  Object.assign(record, { route, frozenMessage, deliveryStyle: style, status: 'processing', error: '' });

  async function send(method, data, finish) {
    record.inFlight = true;
    await write(record);
    let id;
    try {
      id = await request(config, method, data);
    } catch (error) {
      record.inFlight = false;
      record.status = error.uncertain ? 'unknown' : 'send_error';
      record.error = error.message;
      await write(record);
      throw error;
    }
    finish(id);
    record.inFlight = false;
    await write(record);
  }

  if (!record.documentId) {
    if (style === 'document' && !record.captionId) {
      await send('sendMessage', { text: caption, entities, link_preview_options: { is_disabled: true } }, (id) => {
        record.captionId = id;
      });
    }
    const document = { document: asset.blob, fileName: asset.name, disable_content_type_detection: true };
    const media = style === 'photo' ? {
      photo: asset.blob, fileName: asset.name, caption, caption_entities: entities, show_caption_above_media: true,
    } : style === 'single_document' ? { ...document, caption, caption_entities: entities } : {
      ...document, reply_parameters: { message_id: record.captionId },
    };
    await send(style === 'photo' ? 'sendPhoto' : 'sendDocument', media, (id) => {
      record.documentId = id;
      record.replyCount = 0;
      if (!replies.length) record.status = 'sent';
    });
  }
  for (let index = record.replyCount || 0; index < replies.length; index += 1) {
    await send('sendMessage', {
      text: replies[index], entities: messageEntities(replies[index]), reply_parameters: { message_id: record.documentId },
      link_preview_options: { is_disabled: true },
    }, () => {
      record.replyCount = index + 1;
      if (record.replyCount === replies.length) record.status = 'sent';
    });
  }
  if (record.status !== 'sent') {
    record.status = 'sent';
    await write(record);
  }
  return record;
}
