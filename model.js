export const ORDERS_URL = 'https://www.avito.ru/orders?source=sidebar&action%5B%5D=sell&status%5B%5D=waiting_shipment';
export const INTERVALS = [1, 3, 5, 10, 15, 30];
export const ORDER_QUANTITY = /^(?:(?:[xх×]\s*)?(\d+)(?:\s*шт\.?)?|(\d+)\s*[xх×]\s*\d(?:[\d \u00a0\u202f]*\d)?(?:[.,]\d{1,2})?\s*(?:₽|руб\.?))$/iu;

export function orderQuantity(value) {
  const match = ORDER_QUANTITY.exec(value.trim());
  const quantity = Number(match?.[1] ?? match?.[2]);
  return Number.isSafeInteger(quantity) && quantity > 0 ? quantity : null;
}

export const FIELDS = [
  'empty', 'profile', 'listCarrier', 'listTracking', 'listNext',
  'ready', 'account', 'status', 'buyer', 'date', 'time', 'orderNumber', 'items', 'title', 'quantity',
  'carrier', 'tracking', 'barcode', 'barcodeTrigger',
];
const SHIPMENT_LABEL = 'Номер отправления:';
export const DEFAULT_TEMPLATE = '📦 {seller}\n\nЗаказ №{id} от {date}\nПокупатель: {buyer}\n🚚 ТК: {carrier}\n\n{items}\n\nАвито: {url}';
export const DEFAULTS = {
  sellers: [
    { id: 'default-x', code: 'X', name: 'XLady', enabled: true },
    { id: 'default-h', code: 'H', name: 'Наряжайкина', avitoName: 'Надежда Наряжайкина', enabled: true },
  ],
  sellerId: 'default-x', interval: 5, enabled: false, mode: 'preview',
  token: '', chatId: '-1005742892676', threadId: '7', template: DEFAULT_TEMPLATE, selectors: {}, assetOrigin: '', approvedBarcodes: [],
};

export class Problem extends Error {
  constructor(stage, message, { stop = false, uncertain = false, retryAfter = 0 } = {}) {
    super(message);
    Object.assign(this, { stage, stop, uncertain, retryAfter });
  }
}

export function sellerFor(config) {
  const seller = config.sellers.find((entry) => entry.id === config.sellerId && entry.enabled);
  if (!seller) throw new Problem('settings', 'Выбери действующего продавца в настройках.', { stop: true });
  return seller;
}

export function normalizeAccount(value) {
  return String(value || '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/gu, ' ').trim();
}

export function resolveSeller(config, actual) {
  const name = normalizeAccount(actual);
  const matches = name ? config.sellers.filter(s => s.enabled && normalizeAccount(s.avitoName || s.name) === name) : [];
  if (matches.length !== 1) throw new Problem('account', name
    ? 'Профиль Авито «' + actual + '» не сопоставлен однозначно с продавцом. Проверь имя в настройках.'
    : 'Имя профиля Авито не найдено. Открой заказ или список заказов и нажми «Разметить имя продавца».', { stop: true });
  return matches[0];
}

export function avitoOrderUrl(value) {
  try {
    const url = new URL(value, ORDERS_URL);
    if (url.origin !== 'https://www.avito.ru') return null;
    const match = url.pathname.match(/^\/orders\/([\w-]{1,100})\/?$/);
    return match ? { id: match[1], url: url.origin + '/orders/' + match[1] + '?source=orders_list' } : null;
  } catch {
    return null;
  }
}

export function orderKey(seller, id) {
  return seller.id + '::' + id;
}

export function validDestination(config) {
  if (!/^\d{5,20}:[A-Za-z0-9_-]{20,}$/.test(config.token) || !/^-\d{1,20}$/.test(config.chatId)) {
    throw new Problem('settings', 'Укажи токен бота и числовой Chat ID группы со знаком минус.', { stop: true });
  }
  if (config.threadId && (!/^\d{1,13}$/.test(config.threadId) || Number(config.threadId) < 1)) {
    throw new Problem('settings', 'Укажи положительный номер темы или оставь поле пустым.', { stop: true });
  }
}

export function validateMapping(map) {
  const required = ['buyer', 'date', 'items', 'title', 'quantity'];
  if (required.some((key) => !map[key])) {
    throw new Problem('mapping', 'Требуется схема полей карточки. Запусти диагностику реального заказа.', { stop: true });
  }
}

export function formatDate(date) {
  return date.replace(/(?:,?\s*(?:в\s+)?)?\b(?:[01]?\d|2[0-3]):[0-5]\d\b/gu, '').replace(/^[,\s]+|[,\s]+$/gu, '').replace(/\s{2,}/gu, ' ');
}

// Keep the exact size spelling/order from the listing. Never infer a conversion.
const SIZE_NUMBER = String.raw`(?:\d{2,3}(?:[–—-]\d{2,3})?|(?:X{0,4}[SL]|M|XXS|XXXL))`;
const SIZE_LABEL = String.raw`(?:EUR|EU|RUS|RU|ЕВРО|ЕВР|РОС|РФ|ЕВ|РУ|Р)\.?`;
const LABELED_SIZE = String.raw`(?:${SIZE_LABEL}\s*[:.]?\s*${SIZE_NUMBER}|${SIZE_NUMBER}\s*${SIZE_LABEL})`;
const SIZE_PAIR = new RegExp(String.raw`(?<![\p{L}\p{N}])${LABELED_SIZE}\s*[/|]\s*(?:${LABELED_SIZE}|${SIZE_NUMBER})(?![\p{L}\p{N}])`, 'iu');
const SIZE_SINGLE = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${LABELED_SIZE}|размер\s*[:.]?\s*${SIZE_NUMBER})(?![\p{L}\p{N}])`, 'giu');

export function listingSize(title) {
  const clean = String(title || '').replace(/\s+/gu, ' ').trim();
  const pair = clean.match(SIZE_PAIR);
  if (pair) return pair[0];
  const singles = [...clean.matchAll(SIZE_SINGLE)].map(match => match[0]);
  return singles.length ? singles.join(' / ') : clean;
}

export function orderHeadline(order) {
  return order.items.map(item => listingSize(item.title) + ' — ' + item.quantity + ' ШТ.').join('\n');
}

export function isHeadlineLine(line) {
  return / — \d+ ШТ\.$/u.test(line);
}

export function formatOrder(order, seller, template) {
  const values = {
    seller: seller.name, id: order.orderNumber || (order.id + ' (ID ссылки)'), date: formatDate(order.date),
    buyer: order.buyer, carrier: order.carrier, tracking: order.tracking, url: order.url,
    items: order.items.map((item) => '• ' + item.title + ' — ' + item.quantity + ' шт.').join('\n'),
  };
  if (!template.startsWith('{seller}') && !template.startsWith('📦 {seller}')) {
    throw new Problem('settings', 'Начни шаблон с {seller} или 📦 {seller}.', { stop: true });
  }
  for (const key of Object.keys(values).filter((key) => key !== 'tracking')) {
    if (!template.includes('{' + key + '}')) {
      throw new Problem('settings', 'В шаблоне отсутствует поле {' + key + '}.', { stop: true });
    }
  }
  // The tracking line is appended separately, including for templates saved before 0.1.3.
  const body = template
    .replace(/^[ \t]*(?:(?:номер отправления|номер штрихкода|штрихкод)[ \t]*:[ \t]*)?\{tracking\}[ \t]*(?:\r?\n|$)/gimu, '')
    .replace(/\{(seller|id|date|buyer|carrier|tracking|url|items)\}/g, (_, key) => values[key])
    .trimEnd();
  const message = orderHeadline(order) + '\n\n' + body;
  return values.tracking ? message + '\n\n' + SHIPMENT_LABEL + ' ' + values.tracking : message;
}

// Only the confirmed formats are treated as verified. Other carriers still receive a usable
// Code 128 candidate, with a clear warning in both the preview and the Telegram caption.
export function withBarcodeNote(message, asset) {
  if (!asset?.generated || asset.verified) return message;
  const warning = '⚠️ Штрихкод создан из номера. Формат ТК ещё не проверен: сверь с оригиналом перед отправкой.';
  const line = shipmentLine(message);
  return line ? message.slice(0, -line.length).trimEnd() + '\n\n' + warning + '\n\n' + line : message + '\n\n' + warning;
}

export function shipmentLine(message) {
  const last = message.slice(message.lastIndexOf('\n') + 1);
  return last.startsWith(SHIPMENT_LABEL + ' ') ? last : '';
}

// Telegram expects UTF-16 offsets; JS string indices use UTF-16 too.
export function messageEntities(text) {
  const entities = [];
  const add = (offset, length) => { if (length > 0) entities.push({ type: 'bold', offset, length }); };
  let offset = 0;
  for (const line of text.split('\n')) {
    if (isHeadlineLine(line)) {
      add(offset, line.length);
      offset += line.length + 1;
      continue;
    }
    const buyer = /^(?:Покупатель|Заказчик):[ \t]*(.+)$/iu.exec(line);
    if (buyer) add(offset + line.length - buyer[1].length, buyer[1].length);
    const quantity = /^• .+? — (\d+ шт\.)$/u.exec(line);
    if (quantity) add(offset + line.length - quantity[1].length, quantity[1].length);
    if (line.startsWith(SHIPMENT_LABEL + ' ')) add(offset, line.length);
    offset += line.length + 1;
  }
  return entities;
}


export function messageParts(message, { legacy = false } = {}) {
  if (message.length <= 980) return { caption: message, replies: [] };
  const line = legacy ? '' : shipmentLine(message);
  const body = line ? message.slice(0, -line.length).trimEnd() : message;
  const points = Array.from(body);
  const replies = [];
  let chunk = '';
  for (const point of points) {
    if (chunk.length + point.length > 3900) {
      replies.push(chunk);
      chunk = '';
    }
    chunk += point;
  }
  if (chunk) replies.push(chunk);
  const [firstLine] = body.split('\n', 1);
  const caption = firstLine.slice(0, 700) + '\nПолный состав заказа — в ответе под штрихкодом.';
  return { caption: line ? caption + '\n\n' + line : caption, replies };
}

export function publicProgress(record) {
  return { ...record, pending: Boolean(record.inFlight) };
}

export function recoverDelivery(record) {
  if (!record.inFlight) return record;
  return { ...record, inFlight: false, status: 'unknown', error: 'Браузер прервал отправку. Сверь тему Telegram перед повтором.' };
}
