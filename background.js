import { inspectTab, awaitTab, sourceBlob } from './avito.js';
import { barcodeFormat, makeBarcode } from './barcode.js';
import { startOrderGuide, startAccountGuide } from './field-guide.js';
import { FIELDS, INTERVALS, ORDERS_URL, ORDER_QUANTITY, Problem, avitoOrderUrl, formatOrder, orderKey, orderQuantity, resolveSeller, validDestination, validateMapping, withBarcodeNote } from './model.js';
import { clearHistory, getConfig, getRecord, getState, log, putRecord, records, recoverRecords, resetPublishedOrders, saveConfig, setState } from './storage.js';
import { deliver, discoverGroups, telegram } from './telegram.js';

const ALARM = 'order-check';
let locked = false;

async function exclusively(action) {
  if (locked) throw new Problem('busy', 'Проверка уже идёт. Дождись её завершения.');
  locked = true;
  try {
    return await action();
  } finally {
    locked = false;
  }
}

async function schedule() {
  const config = await getConfig();
  if (!config.enabled) {
    await chrome.alarms.clear(ALARM);
    return;
  }
  const alarm = await chrome.alarms.get(ALARM);
  if (!alarm || alarm.periodInMinutes !== config.interval) {
    await chrome.alarms.clear(ALARM);
    const jitter = Math.random() * Math.min(20, config.interval * 6) * 1000;
    await chrome.alarms.create(ALARM, { when: Date.now() + config.interval * 60000 + jitter, periodInMinutes: config.interval });
  }
}

async function interrupt() {
  const current = await getConfig();
  if (current.enabled) await saveConfig({ ...current, enabled: false });
  await chrome.alarms.clear(ALARM);
}

async function closeTab(id, state) {
  if (!state.ownedTabs.includes(id)) return;
  try {
    await chrome.tabs.remove(id);
  } catch {
    // The browser or the owner may already have closed this tab.
  }
  state.ownedTabs = state.ownedTabs.filter((value) => value !== id);
  await setState(state);
}

async function closeAbandoned(state) {
  for (const id of [...state.ownedTabs]) {
    const tab = await chrome.tabs.get(id).catch(() => null);
    if (tab && (avitoOrderUrl(tab.url) || tab.url?.startsWith('https://www.avito.ru/orders?'))) await closeTab(id, state);
  }
  state.ownedTabs = [];
  await setState(state);
}

async function withTab(url, state, task, expected) {
  const tab = await chrome.tabs.create({ url, active: false });
  state.ownedTabs.push(tab.id);
  try {
    await setState(state);
    return await task(await awaitTab(tab.id, expected));
  } finally {
    await closeTab(tab.id, state);
  }
}

function validateSeller(config, seller, actual) {
  if (resolveSeller(config, actual).id !== seller.id) {
    throw new Problem('account', 'Имя аккаунта Авито не совпало с выбранным продавцом. Проверь профиль и схему полей.', { stop: true });
  }
}

function paginationUrl(link) {
  const url = new URL(link, ORDERS_URL);
  const known = new URL(ORDERS_URL);
  if (url.origin !== known.origin || url.pathname !== '/orders'
    || url.searchParams.getAll('action[]').join() !== 'sell'
    || url.searchParams.getAll('status[]').join() !== 'waiting_shipment') {
    throw new Problem('list', 'Ссылка следующей страницы не сохранила фильтр «Ожидают отправки».', { stop: true });
  }
  return url.href;
}

async function getOrders(config, seller, state) {
  const seen = new Set();
  const found = new Map();
  let url = ORDERS_URL;
  while (url && seen.size < 30) {
    if (seen.has(url)) throw new Problem('list', 'Следующая страница повторяет уже проверенную.', { stop: true });
    seen.add(url);
    const result = await withTab(url, state, (tab) => inspectTab(tab, 'list', config.selectors));
    const actual = resolveSeller(config, result.account);
    if (seller && actual.id !== seller.id) throw new Problem('account', 'Профиль Авито изменился во время проверки. Отправка остановлена.', { stop: true });
    seller = actual;
    for (const row of result.orders) {
      const match = avitoOrderUrl(row.url);
      if (match) found.set(match.id, { ...row, ...match });
    }
    if (result.orders.length && !found.size) throw new Problem('list', 'Найдены карточки без допустимых номеров заказов.', { stop: true });
    url = result.next ? paginationUrl(result.next) : '';
  }
  if (url) throw new Problem('list', 'Список превысил предел одной проверки. Сверь настройку пагинации.', { stop: true });
  return { seller, orders: [...found.values()] };
}

function processFields(detail, entry, config, seller, requireDelivery = true) {
  validateSeller(config, seller, detail.account);
  if (detail.status && !/^(?:отправьте заказ(?: (?:через|в) .+)?|ожидает отправки|жд[её]т отправки|нужно отправить|пора отправить|соберите заказ)$/iu.test(detail.status)) {
    throw new Problem('data', 'Карточка больше не подтверждает, что заказ ожидает отправки.');
  }
  const items = detail.items.map(({ title, quantity }) => {
    const count = orderQuantity(quantity);
    if (count === null) throw new Problem('data', 'Количество товара не распознано. Сверь селектор количества.');
    const sizes = [...title.matchAll(/(?:EUR|EU|RUS|RU|размер)\s*[:.]?\s*(?:\d{2,3}(?:[–-]\d{2,3})?|(?:X{0,3}[SL]|M))/giu)].map(([value]) => value);
    return { title, quantity: count, sizes };
  });
  const carrierText = detail.carrier || entry.carrier || '';
  const strippedCarrier = carrierText.replace(/^отправьте заказ (?:через|в)\s+(?:пункт(?: выдачи| при[её]ма)?\s+)?/iu, '').trim();
  const carrier = /^почты россии$/iu.test(strippedCarrier) ? 'Почта России'
    : /^авито$/iu.test(strippedCarrier) ? 'Авито' : strippedCarrier;
  const tracking = (detail.tracking || entry.tracking || '').replace(/^(?:назовите (?:этот )?номер|номер отправления)\s*:\s*/iu, '');
  const date = detail.date.replace(/^от\s+/iu, '');
  const result = { ...detail, ...entry, items, date, carrier, tracking, orderNumber: (detail.orderNumber || '').replace(/^\s*(?:заказ\s*)?(?:№|номер)\s*/iu, '').trim() };
  delete result.barcode;
  if (requireDelivery && !result.carrier) throw new Problem('data', 'Транспортная компания не найдена.');
  return result;
}

const safeError = (error) => error instanceof Problem ? error.message : 'Операцию прервал браузер. Сверь страницу, настройки и журнал расширения.';

async function messageDigest(message) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(message));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function barcodeForOrder(order, source, config, dry) {
  try {
    return await sourceBlob(source, config, order.id);
  } catch (error) {
    if (!(error instanceof Problem) || error.stage !== 'barcode') throw error;
    const format = barcodeFormat(order.carrier, order.tracking);
    if (!format) throw new Problem('barcode', 'Нет оригинального кода или подходящего номера отправления. Проверь данные заказа.');
    const verified = format.verified || config.approvedBarcodes.includes(format.key);
    return {
      ...await makeBarcode(order.id, format), verified,
      candidate: verified ? null : { key: format.key, carrier: format.carrier, charset: format.charset, length: format.value.length },
    };
  }
}

async function run({ dry = true, baseline = false, auto = false, only = '', manual = false, manualAll = false, expectedSeller = '' } = {}) {
  const config = await getConfig();
  if (auto && !config.enabled) return null;
  const state = await getState();
  if (!dry && !baseline) {
    validDestination(config);
    if (!state.telegramVerified) throw new Problem('settings', 'Сначала отправь тест в нужную тему Telegram из настроек.');
  }

  await closeAbandoned(state);
  await recoverRecords();
  const previous = state.last;
  const stats = { started: Date.now(), finished: 0, listChecked: false, active: 0, new: 0, published: 0, sent: 0, errors: 0, message: '' };
  state.last = stats;
  await setState(state);
  const preview = [];
  try {
    const { seller, orders: active } = await getOrders(config, null, state);
    if (expectedSeller && seller.id !== expectedSeller) throw new Problem('account', 'Профиль сменился. Повтори предпросмотр.', { stop: true });
    if (!dry && !baseline && !manual && !reviewed(state, config, seller)) throw new Problem('account', 'Для профиля «' + seller.name + '» сначала сделай успешный предпросмотр всех активных заказов.', { stop: true });
    state.lastSeller = seller.id;
    // Old releases could use the wrong seller key. Never repeat an already sent or uncertain ID under a different name.
    const priorRecords = await records();
    const conflicts = new Map(priorRecords.filter(r => r.sellerId !== seller.id && (['sent','unknown'].includes(r.status) || r.documentId || r.captionId)).map(r => [r.id, r]));
    stats.active = active.length;
    stats.listChecked = true;
    const existing = await Promise.all(active.map(({id}) => getRecord(orderKey(seller, id))));
    stats.published = existing.filter(r => r?.status === 'sent').length;
    stats.conflicts = active.filter(r => conflicts.has(r.id)).length;
    stats.unknown = existing.filter(r => r?.status === 'unknown').length;
    stats.new = existing.filter(r => !r || !['sent', 'unknown'].includes(r.status)).length;
    if (manual && !active.some(({ id }) => id === only)) {
      stats.message = 'Выбранного заказа больше нет в списке ожидающих отправки.';
      stats.errors = 1;
      return { stats, preview };
    }
    if (baseline) {
      state.baseline[seller.id] = active.map(({ id }) => id);
      stats.message = 'Начальный список запомнен.';
      return { stats, preview };
    }
    const ignored = new Set(state.baseline[seller.id] || []);
    if (!dry && !only && previous?.resumeAt > Date.now()) {
      stats.resumeAt = previous.resumeAt;
      stats.message = 'Пауза перед повторной попыткой.';
      return { stats, preview };
    }
    if (dry) state.barcodeCandidates = [];
    for (const entry of active) {
      if (only && entry.id !== only) continue;
      if (conflicts.has(entry.id) && !dry) {
        stats.errors++;
        await log('account', 'Заказ №' + entry.id + ' уже есть в истории другого продавца. Проверь Telegram; повтор заблокирован.');
        continue;
      }
      const key = orderKey(seller, entry.id);
      const old = await getRecord(key);
      if (!dry && !only && ((!manualAll && ignored.has(entry.id)) || ['unknown', 'sent'].includes(old?.status) || (!manualAll && old?.retryAt > Date.now()))) continue;
      if (manual && ['unknown', 'sent'].includes(old?.status)) {
        stats.message = old.status === 'sent' ? 'Этот заказ уже отправлен в Telegram.' : 'Сверь этот заказ в Telegram. Результат прошлой отправки неизвестен.';
        return { stats, preview };
      }
      if (!dry && !manual && !manualAll && !(await getConfig()).enabled) break;
      const record = {
        key, seller: seller.name, sellerId: seller.id, id: entry.id, url: entry.url,
        ...old, status: 'processing', error: '',
      };
      if (!dry) await putRecord(record);
      try {
        const detail = await withTab(entry.url, state, (tab) => inspectTab(tab, 'detail', config.selectors, { expectedId: entry.id }), entry.id);
        const order = processFields(detail, entry, config, seller);
        let message = formatOrder(order, seller, config.template);
        if (!dry) {
          record.order = order;
          record.status = 'data';
          await putRecord(record);
        }
        let asset;
        try {
          if (!record.documentId || dry) asset = await barcodeForOrder(order, detail.barcode, config, dry);
        } catch (error) {
          if (dry) preview.push({ id: entry.id, message, error: safeError(error) });
          throw error;
        }
        message = withBarcodeNote(message, asset);
        if (manual && state.manualPreview.messageDigest !== await messageDigest(message)) {
          throw new Problem('data', 'Данные заказа изменились после предпросмотра. Снова открой предпросмотр перед отправкой.');
        }
        if (dry) {
          const readerView = await assetDataUrl(asset.blob);
          preview.push({
            id: entry.id, message, artifact: readerView, fileName: asset.name,
            generated: asset.generated, candidate: asset.candidate,
          });
          if (asset.candidate && !state.barcodeCandidates.includes(asset.candidate.key)) {
            state.barcodeCandidates.push(asset.candidate.key);
          }
        } else {
          if (auto && !(await getConfig()).enabled) break;
          await deliver(record, asset, message, { config, write: putRecord });
          stats.sent += 1;
          stats.published += 1;
          stats.new = Math.max(0, stats.new - 1);
        }
      } catch (error) {
        stats.errors += 1;
        const stage = error.stage || 'data';
        await log(stage, safeError(error));
        if (dry && !preview.some((result) => result.id === entry.id)) preview.push({ id: entry.id, error: safeError(error) });
        if (!dry) {
          if (error.uncertain) stats.unknown = (stats.unknown || 0) + 1;
          record.status = error.uncertain ? 'unknown' : stage === 'barcode' ? 'barcode_error' : stage === 'telegram' ? 'send_error' : 'data_error';
          record.error = safeError(error);
          record.attempts = (record.attempts || 0) + 1;
          record.retryAt = Date.now() + (error.retryAfter || Math.min(3600000, 30000 * 2 ** Math.min(record.attempts, 7)));
          await putRecord(record);
          if (error.retryAfter) {
            stats.resumeAt = record.retryAt;
            break;
          }
        }
        if (error.stop) throw error;
      }
    }
    if (dry) {
      if (active.length && preview.length === active.length && preview.every((entry) => entry.artifact && !entry.error)) rememberReview(state, config, seller);
      else if (active.length && state.reviewedProfiles) delete state.reviewedProfiles[seller.id];
    }
    stats.message = !dry && stats.conflicts ? 'Есть заказы в истории другого продавца. Повторная публикация заблокирована; смотри диагностику.' : manual && stats.sent ? 'Выбранный заказ отправлен в Telegram.'
      : manual ? 'Заказ не отправлен. Подробности в истории.' : dry ? 'Проверка без отправки завершена.' : 'Проверка завершена.';
  } catch (error) {
    stats.message = safeError(error);
    stats.errors += 1;
    await log(error.stage || 'run', stats.message);
    if (!dry && error.stop) await interrupt();
    if (!dry && !error.stop) {
      stats.failure = (previous?.failure || 0) + 1;
      stats.resumeAt = Date.now() + Math.min(3600000, 15000 * 2 ** Math.min(stats.failure, 7));
    }
    if (baseline) throw error;
  } finally {
    stats.finished = Date.now();
    state.last = stats;
    await setState(state);
  }
  return { stats, preview };
}

async function assetDataUrl(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let index = 0; index < bytes.length; index += 16000) binary += String.fromCharCode(...bytes.slice(index, index + 16000));
  return 'data:' + blob.type + ';base64,' + btoa(binary);
}

async function activeOrderTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const entry = avitoOrderUrl(tab?.url);
  if (!entry || !tab?.url) throw new Problem('mapping', 'Открой отдельную карточку заказа на Авито.');
  return { tab, entry };
}

async function previewCurrent(config) {
  const { tab, entry } = await activeOrderTab();

  const state = await getState();
  const detail = await inspectTab(tab, 'detail', config.selectors, { expectedId: entry.id });
  const seller = resolveSeller(config, detail.account);
  state.lastSeller = seller.id;
  if (!detail.carrier || !detail.tracking) {
    try {
      const { orders } = await getOrders(config, seller, state);
      Object.assign(entry, orders.find(({ id }) => id === entry.id));
    } catch (error) {
      if (error.stage === 'account' || error.stop) throw error;
      await log(error.stage || 'list', safeError(error));
    }
  }
  const order = processFields(detail, entry, config, seller, false);
  const item = { id: order.id, message: formatOrder(order, seller, config.template) };
  if (order.carrier) {
    try {
      const asset = await barcodeForOrder(order, detail.barcode, config, true);
      Object.assign(item, {
        artifact: await assetDataUrl(asset.blob), fileName: asset.name, generated: asset.generated, candidate: asset.candidate,
      });
      item.message = withBarcodeNote(item.message, asset);
      if (asset.candidate) state.barcodeCandidates = [asset.candidate.key];
    } catch (error) {
      item.error = safeError(error);
    }
  } else {
    item.error = 'Состав прочитан. Не найдена транспортная компания.';
  }
  if (item.artifact) {
    state.manualPreview = {
      id: order.id, sellerId: seller.id, selectors: JSON.stringify(config.selectors), messageDigest: await messageDigest(item.message),
    };
    item.canSend = true;
  } else {
    delete state.manualPreview;
  }
  await setState(state);
  return { preview: [item], stats: { message: 'Предпросмотр без отправки готов.', errors: item.error ? 1 : 0 } };
}

async function saveOrderGuide(request, sender) {
  const state = await getState();
  const entry = avitoOrderUrl(sender.url);
  const guide = state.orderGuide;
  if (!entry || !guide || guide.tabId !== sender.tab?.id || guide.orderId !== entry.id
    || guide.nonce !== request.nonce || Date.now() > guide.expires) {
    throw new Problem('mapping', 'Срок разметки истёк. Открой её снова из расширения.');
  }
  const config = await getConfig();
  const savedFields = ['buyer', 'date', 'orderNumber', 'items', 'title', 'quantity', 'carrier', 'tracking', 'barcode', 'barcodeTrigger'];
  const fromGuide = Object.entries(request.mapping ?? {});
  if (fromGuide.some(([key]) => !savedFields.includes(key))) throw new Problem('mapping', 'Разметка содержит неизвестное поле.');
  validateMapping(request.mapping);
  const selectors = { ...config.selectors };
  for (const key of savedFields) delete selectors[key];
  const next = normalizedConfig({ selectors: { ...selectors, ...request.mapping } }, config);
  await saveConfig(next);
  delete state.orderGuide;
  await setState(state);
  await schedule();
  return true;
}

async function crop(tab, map) {
  const id = avitoOrderUrl(tab.url)?.id;
  if (!id) throw new Problem('barcode', 'Открой карточку заказа и покажи штрихкод.');
  const rect = await inspectTab(tab, 'rect', map, { expectedId: id });
  if (!rect || rect.width < 40 || rect.height < 30 || rect.x < 0 || rect.y < 0
    || rect.x + rect.width > rect.vw || rect.y + rect.height > rect.vh) {
    throw new Problem('barcode', 'Весь штрихкод должен быть видим во вкладке. Прокрути страницу и повтори.');
  }
  const [active] = await chrome.tabs.query({ windowId: tab.windowId, active: true });
  if (active?.id !== tab.id) throw new Problem('barcode', 'Вернись на вкладку со штрихкодом.');
  const screenshot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  const [after] = await chrome.tabs.query({ windowId: tab.windowId, active: true });
  if (after?.id !== tab.id || after.url !== tab.url) throw new Problem('barcode', 'Вкладка переключилась во время снимка. Повтори.');
  const bitmap = await createImageBitmap(await (await fetch(screenshot)).blob());
  try {
    const sx = bitmap.width / rect.vw;
    const sy = bitmap.height / rect.vh;
    const width = Math.ceil(rect.width * sx);
    const height = Math.ceil(rect.height * sy);
    const padding = Math.max(12, Math.ceil(width * 0.06));
    const canvas = new OffscreenCanvas(width + padding * 2, height + padding * 2);
    const context = canvas.getContext('2d');
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingEnabled = false;
    context.drawImage(bitmap, Math.floor(rect.x * sx), Math.floor(rect.y * sy), width, height, padding, padding, width, height);
    return { id, fileName: 'Штрихкод-' + id + '-снимок.png', artifact: await assetDataUrl(await canvas.convertToBlob()) };
  } finally {
    bitmap.close();
  }
}

function normalizedConfig(input, old) {
  const config = { ...old, ...input, enabled: false };
  if (!INTERVALS.includes(config.interval)) throw new Problem('settings', 'Выбери интервал из списка.');
  if (!Array.isArray(config.sellers) || new Set(config.sellers.map((entry) => entry.id)).size !== config.sellers.length
    || new Set(config.sellers.map((entry) => entry.code.toUpperCase())).size !== config.sellers.length
    || config.sellers.some((entry) => !/^[\w-]{1,60}$/.test(entry.id) || !/^[\p{L}]{1,6}$/u.test(entry.code) || !entry.name.trim() || entry.name.length > 100)) {
    throw new Problem('settings', 'У продавцов должны быть разные буквенные коды и непустые имена.');
  }
  if (!config.sellers.some(s => s.enabled)) throw new Problem('settings', 'Нужен хотя бы один включённый продавец.');
  const mapping = config.selectors;
  if (!mapping || Array.isArray(mapping) || typeof mapping !== 'object'
    || Object.entries(mapping).some(([field, value]) => !FIELDS.includes(field) || typeof value !== 'string' || value.length > 350)) {
    throw new Problem('settings', 'Схема полей должна содержать только поддерживаемые CSS-селекторы.');
  }
  if (config.assetOrigin && !/^https:\/\/[a-z\d][a-z\d.-]+$/i.test(config.assetOrigin)) {
    throw new Problem('settings', 'Укажи только HTTPS-домен оригиналов, без пути.');
  }
  if (typeof config.template !== 'string' || !config.template || config.template.length > 8000) {
    throw new Problem('settings', 'Проверь длину шаблона сообщения.');
  }
  return config;
}

function reviewed(state, config, seller) {
  return state.reviewedProfiles?.[seller.id] === JSON.stringify(['semantic-019', config.selectors, seller.avitoName || seller.name, seller.name]);
}
function rememberReview(state, config, seller) {
  state.reviewedProfiles = { ...state.reviewedProfiles, [seller.id]: JSON.stringify(['semantic-019', config.selectors, seller.avitoName || seller.name, seller.name]) };
}
async function currentSeller(config) {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.url?.startsWith('https://www.avito.ru/orders')) throw new Problem('account', 'Открой список заказов или карточку на Авито для проверки продавца.', { stop: true });
  const { account } = await inspectTab(tab, 'account', config.selectors);
  return resolveSeller(config, account);
}

async function status() {
  const config = await getConfig();
  const [{ last }, alarm, history, { diagnostic = [] }] = await Promise.all([
    getState(), chrome.alarms.get(ALARM), records(), chrome.storage.local.get('diagnostic'),
  ]);
  const state = await getState();
  let seller, sellerProblem;
  try { seller = await currentSeller(config); } catch (e) { sellerProblem = safeError(e); }
  return { enabled: config.enabled, mode: config.mode, seller: seller?.name || 'Продавец не определён', sellerProblem, last, next: alarm?.scheduledTime, busy: locked, telegramVerified: Boolean(state.telegramVerified), mappingReviewed: Boolean(seller && reviewed(state, config, seller)), history, diagnostic };
}

async function handle(request) {
  const config = await getConfig();
  switch (request.type) {
    case 'status': return status();
    case 'config': return config;
    case 'discover': return discoverGroups(request.token);
    case 'save': return exclusively(async () => {
      const next = normalizedConfig(request.config, config);
      const state = await getState();
      await saveConfig(next);
      await setState({ ...state, telegramVerified: request.config.token === config.token && request.config.chatId === config.chatId && request.config.threadId === config.threadId ? state.telegramVerified : false });
      await schedule();
      return true;
    });
    case 'telegram': return exclusively(async () => {
      await telegram(config, 'sendMessage', { text: '✅ Тест подключения\nРасширение Авито → Telegram работает.' });
      const state = await getState();
      await setState({ ...state, telegramVerified: true });
      return true;
    });
    case 'run': return exclusively(async () => {
      const state = await getState();
      if (!state.telegramVerified) {
        throw new Problem('settings', 'Сначала проверь Telegram и сделай предпросмотр заказа с кодом.');
      }
      return run({ dry: false, manualAll: true });
    });
    case 'preview': return exclusively(() => run());
    case 'previewCurrent': return exclusively(() => previewCurrent(config));
    case 'sendCurrent': return exclusively(async () => {
      validDestination(config);
      const { entry } = await activeOrderTab();
      const state = await getState();
      const seller = await currentSeller(config);
      if (!state.telegramVerified) throw new Problem('settings', 'Сначала отправь тест в нужную тему Telegram из настроек.');
      if (request.id !== entry.id || state.manualPreview?.id !== entry.id || state.manualPreview.sellerId !== seller.id
        || state.manualPreview.selectors !== JSON.stringify(config.selectors)) {
        throw new Problem('data', 'Сначала открой предпросмотр этой карточки и сверь заказ.');
      }
      return run({ dry: false, only: entry.id, manual: true, expectedSeller: seller.id });
    });
    case 'accountGuide': return exclusively(async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (!tab?.url?.startsWith('https://www.avito.ru/orders')) throw new Problem('mapping', 'Открой заказ или список заказов Авито.');
      const state = await getState();
      const nonce = crypto.randomUUID();
      state.accountGuide = { tabId: tab.id, nonce, expires: Date.now() + 15 * 60000 };
      await setState(state);
      const [{result}] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:startAccountGuide,args:[nonce,config.sellers.filter(s=>s.enabled).map(s=>s.avitoName || s.name)]});
      if (result?.error) throw new Problem('mapping', result.error);
      return true;
    });
    case 'guide': return exclusively(async () => {
      const { tab, entry } = await activeOrderTab();
      const nonce = crypto.randomUUID();
      const state = await getState();
      state.orderGuide = { tabId: tab.id, orderId: entry.id, nonce, expires: Date.now() + 15 * 60000 };
      await setState(state);
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id }, func: startOrderGuide, args: [nonce, ORDER_QUANTITY.source],
      });
      if (result?.error) throw new Problem('mapping', result.error);
      return true;
    });
    case 'approveBarcode': return exclusively(async () => {
      const state = await getState();
      if (!state.barcodeCandidates?.includes(request.key)) {
        throw new Problem('barcode', 'Сначала получи образец в предпросмотре.');
      }
      const approvedBarcodes = [...new Set([...config.approvedBarcodes, request.key])];
      await saveConfig({ ...config, approvedBarcodes });
      return true;
    });
    case 'enable': return exclusively(async () => {
      validDestination(config);
  
      const state = await getState();
      const { seller } = await getOrders(config, null, state);
      if (!state.telegramVerified || !reviewed(state, config, seller)) {
        throw new Problem('settings', 'Сначала проверь Telegram и выполни успешный предпросмотр всех активных заказов.');
      }
      if (!['all', 'new'].includes(request.first)) throw new Problem('settings', 'Выбери обработку текущих заказов или только новых.');
      if (request.first === 'new') await run({ baseline: true });
      else {
        const latest = await getState();
        delete latest.baseline[seller.id];
        await setState(latest);
      }
      await saveConfig({ ...config, enabled: true, mode: 'live' });
      await schedule();
      return true;
    });
    case 'pause':
      await interrupt();
      return true;
    case 'retry': return exclusively(async () => {
      const verify = await getState();
      if (!verify.telegramVerified) throw new Problem('settings', 'Сначала проверь Telegram.');
      const record = await getRecord(request.key);
      const state = await getState();
      const { seller, orders } = await getOrders(config, null, state);
      if (!reviewed(state, config, seller)) throw new Problem('settings', 'Сначала сделай предпросмотр для этого профиля.');
      if (!record || record.sellerId !== seller.id || record.status === 'sent') {
        throw new Problem('retry', 'Для повтора выбери исходного продавца.');
      }
      const entry = orders.find(({ id }) => id === record.id);
      if (!entry) throw new Problem('retry', 'Заказ больше не ожидает отправки.');
      if (['unknown', 'sent'].includes(record.status) && !request.confirm) throw new Problem('retry', 'Подтверди повтор после проверки темы Telegram.');
      await putRecord({ ...record, inFlight: false, status: 'new' });
      return run({ dry: false, only: record.id, manualAll: true, expectedSeller: seller.id });
    });
    case 'mark': return exclusively(async () => {
      const record = await getRecord(request.key);
      if (!record || record.status !== 'unknown') throw new Problem('retry', 'Эта запись не ожидает ручной сверки.');
      await putRecord({ ...record, status: 'sent', inFlight: false, error: '' });
      return true;
    });
    case 'resetPublished': return exclusively(async () => {
      if (request.confirm !== true) throw new Problem('settings', 'Подтверди сброс отметок об отправке.');
      await interrupt();
      const current = await getConfig();
      const state = await getState();
      await closeAbandoned(state);
      const { seller, orders } = await getOrders(current, null, state);
      const ids = await resetPublishedOrders(seller.id, orders.map(order => order.id));
      if (ids.length) {
        state.baseline[seller.id] = (state.baseline[seller.id] || []).filter(id => !ids.includes(id));
        // Clear obsolete statistics for the displayed batch, not the review or Telegram configuration.
        state.last = null;
        await setState(state);
      }
      return { count: ids.length, seller: seller.name };
    });
    case 'clear': return exclusively(async () => {
      if (config.enabled) throw new Problem('settings', 'Сначала приостанови автоматизацию.');
      await clearHistory();
      return true;
    });
    case 'scan': {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (!tab?.url?.startsWith('https://www.avito.ru/orders')) throw new Problem('mapping', 'Открой список заказов или карточку на Авито.');
      return inspectTab(tab, 'diagnostic', config.selectors);
    }
    case 'crop': {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      return crop(tab, config.selectors);
    }
    default: throw new Problem('request', 'Неизвестная команда расширения.');
  }
}

chrome.runtime.onMessage.addListener((request, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (request.type === 'saveAccountGuide' && sender.url?.startsWith('https://www.avito.ru/orders')) {
    exclusively(async () => {
      const state = await getState();
      const guide = state.accountGuide;
      if (!guide || guide.tabId !== sender.tab?.id || guide.nonce !== request.nonce || Date.now() > guide.expires) throw new Problem('mapping','Разметка устарела. Открой её снова.');
      const config = await getConfig();
      if (typeof request.selector !== 'string' || request.selector.length > 350) throw new Problem('mapping','Не удалось сохранить селектор имени.');
      const field = avitoOrderUrl(sender.url) ? 'account' : 'profile';
      const selectors = { ...config.selectors, [field]: request.selector };
      const { account } = await inspectTab(sender.tab, 'account', selectors);
      const seller = resolveSeller(config, account);
      await saveConfig(normalizedConfig({ selectors }, config));
      delete state.accountGuide;
      delete state.manualPreview;
      await setState(state);
      await schedule();
      return seller.name;
    }).then(value=>respond({value}),error=>respond({error:safeError(error)}));
    return true;
  }
  if (request.type === 'saveOrderGuide' && avitoOrderUrl(sender.url)) {
    exclusively(() => saveOrderGuide(request, sender)).then((value) => respond({ value }), (error) => respond({ error: safeError(error) }));
    return true;
  }
  if (!sender.url?.startsWith(chrome.runtime.getURL(''))) return false;
  handle(request).then((value) => respond({ value }), (error) => respond({ error: safeError(error) }));
  return true;
});
chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === ALARM && !locked) exclusively(() => run({ dry: false, auto: true })).catch(async (error) => {
    if (error.stop || error.stage === 'settings') await interrupt();
    await log(error.stage || 'run', safeError(error));
  });
});
chrome.runtime.onStartup.addListener(() => schedule().catch(() => {}));
chrome.runtime.onInstalled.addListener(({reason}) => {
  (reason === 'update' ? interrupt() : schedule()).catch(() => {});
});
