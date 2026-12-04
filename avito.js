import { avitoOrderUrl, ORDERS_URL, Problem } from './model.js';

export const ORDER_LINK = 'a[href*="/orders/"][href*="source=orders_list"]';

export async function readPage({ kind, map, orderLink, timeout = 12000, expectedId }) {
  const clean = (value) => (value ?? '').replace(/\s+/gu, ' ').trim();
  const shown = (element) => element?.getClientRects().length && getComputedStyle(element).visibility !== 'hidden';
  const all = (root, selector) => selector ? [...root.querySelectorAll(selector)].filter(shown) : [];
  const first = (root, selector) => all(root, selector)[0];
  const text = (root, selector) => clean(first(root, selector)?.innerText);
  const accountText = (selector) => {
    const nodes = all(document, selector);
    if (nodes.length !== 1) return '';
    const name = clean(nodes[0].innerText);
    return name && name.length <= 100 ? name : '';
  };
  const account = () => accountText(isOrdersPath() ? (map.profile || map.account) : (map.account || map.profile));
  const isOrdersPath = () => location.pathname.replace(/\/$/, '') === '/orders';
  const exactShipmentFilter = () => isOrdersPath()
    && new URLSearchParams(location.search).getAll('status[]').join() === 'waiting_shipment'
    && new URLSearchParams(location.search).getAll('action[]').join() === 'sell';
  const isOrdersList = () => isOrdersPath()
    && (exactShipmentFilter() || Boolean(first(document, '[data-marker="filters-switcher-sell"]')));
  const rowOf = (anchor) => anchor.closest('[data-marker="order-row"]') ?? anchor;
  const rowStatus = (anchor) => text(rowOf(anchor), '[data-marker="order-status"]');
  const needsShipment = (status) => /^отправьте заказ$/iu.test(status);
  const onOrder = () => location.pathname.replace(/\/$/, '') === '/orders/' + expectedId;

  function problem() {
    if (location.origin !== 'https://www.avito.ru') return 'Открылась другая страница. Проверь вход в Авито.';
    if (/капч|подтвердите, что вы не робот|проверка браузера/iu.test(document.title)
      || [...document.querySelectorAll('h1,h2')].some((heading) => /подтвердите, что вы не робот|проверка браузера|введите символы с картинки/iu.test(heading.innerText))) {
      return 'Авито запросил проверку браузера. Пройди её в обычной вкладке и запусти проверку снова.';
    }
    if (/\/(?:login|auth)(?:\/|$)/i.test(location.pathname)
      || [...document.querySelectorAll('h1')].some((heading) => /^вход на авито$/iu.test(clean(heading.innerText)))) {
      return 'Нужно заново войти в Авито в этом профиле браузера.';
    }
    if (/доступ ограничен|проблемы с доступом|доступ заблокирован/iu.test(document.title)) {
      return 'Авито ограничил доступ. Проверь сайт в обычной вкладке.';
    }
    return '';
  }

  function waitUntil(check, duration = timeout) {
    return new Promise((resolve) => {
      const finish = (result) => {
        clearTimeout(deadline);
        clearInterval(poll);
        observer.disconnect();
        resolve(result);
      };
      const run = () => {
        const error = problem();
        if (error) return finish({ error, stop: true });
        try {
          const result = check();
          if (result) finish(result);
        } catch {
          finish({ error: 'Ошибка CSS-селектора или изменилась структура страницы.', stop: true });
        }
      };
      const observer = new MutationObserver(run);
      observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
      const deadline = setTimeout(() => finish(null), duration);
      const poll = setInterval(run, 450);
      run();
    });
  }

  function links() {
    if (!isOrdersList()) return null;
    const filtered = exactShipmentFilter();
    const anchors = all(document, orderLink);
    if (!anchors.length) {
      const empty = first(document, map.empty);
      if (filtered && empty && !document.querySelector('[aria-busy="true"], [role="progressbar"]')) return { orders: [], account: account() };
      return null;
    }
    const orders = [];
    for (const anchor of anchors) {
      const status = rowStatus(anchor);
      if (status ? !needsShipment(status) : !filtered) continue;
      const row = rowOf(anchor);
      const lines = (row.innerText ?? '').split('\n').map(clean).filter(Boolean);
      const carrierIndex = lines.findIndex((line) => /^(?:почта россии|авито)$/iu.test(line));
      const knownCarrier = lines[carrierIndex] ?? '';
      const knownNumber = lines[carrierIndex + 1] ?? '';
      const digitCount = /^авито$/iu.test(knownCarrier) ? 10 : 14;
      const foundTracking = Boolean(knownCarrier) && /^\d+$/.test(knownNumber.replace(/\s/gu, ''))
        && knownNumber.replace(/\s/gu, '').length === digitCount;
      orders.push({
        url: anchor.href,
        carrier: text(row, map.listCarrier) || (foundTracking ? knownCarrier : ''),
        tracking: text(row, map.listTracking) || (foundTracking ? knownNumber : ''),
      });
    }
    if (!orders.length && !filtered) return null;
    return { orders, account: account(), next: first(document, map.listNext)?.href || '' };
  }

  // Prefer semantic sections of the rendered order, not a path learned from a single layout.
  const linesOf = (node) => (node?.innerText || '').split(/\n+/u).map(clean).filter(Boolean);
  const leafMatches = (root, re) => {
    const nodes = [...root.querySelectorAll('div,span,p,a,h1,h2,h3,h4,b,strong,li,dt,dd')].filter(shown);
    return nodes.filter(n => re.test(clean(n.innerText)) && ![...n.children].some(c => shown(c) && re.test(clean(c.innerText))));
  };
  const heading = (label) => leafMatches(document, new RegExp('^' + label + '$', 'iu'));
  const unique = (values) => [...new Set(values.filter(Boolean))];
  const single = (values) => { const v = unique(values); return v.length === 1 ? v[0] : ''; };
  const qtyRe = /^(?:[xх×]\s*)?(\d+)\s*шт\.?$|^(\d+)\s*[xх×]\s*\d(?:[\d \u00a0\u202f]*\d)?(?:[.,]\d{1,2})?\s*(?:₽|руб\.?)$/iu;
  const qtyValue = value => { const m = qtyRe.exec(clean(value)); return m ? Number(m[1] || m[2]) : null; };
  const dateRe = /^от\s+(\d{1,2}\s+(?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)(?:\s+\d{4}(?:\s*г\.?)?)?)$/iu;
  const orderRe = /^заказ\s*№\s*([\w-]+)$/iu;
  const trackRe = /^(?:назовите (?:этот )?номер(?: или покажите штрихкод)?|номер отправления|трек[- ]?номер)\s*:\s*([a-zа-яё0-9][a-zа-яё0-9 -]{2,60})$/iu;
  const carrierRe = /^отправьте заказ (?:через|в)\s+(?:пункт(?: выдачи| при[её]ма)?\s+)?(.+)$/iu;
  const totalRe = /^(\d+)\s+товар(?:а|ов)?(?:\s|$)/iu;
  function localSection(labels, predicate) {
    for (const label of labels) {
      for (let node = label.parentElement; node && node !== document.body; node = node.parentElement) {
        const ls = linesOf(node);
        if (ls.some(l => /^(?:стоимость|важно знать|что-то пошло не так\?|покупатель|заказ)$/iu.test(l) && l.toLowerCase() !== clean(label.innerText).toLowerCase())) break;
        if (predicate(node, ls)) return node;
      }
    }
    return null;
  }
  function semanticItems(section) {
    // Each price/quantity line belongs to a separate position, even when titles are identical.
    const quantities = leafMatches(section, qtyRe);
    const results = [];
    for (const q of quantities) {
      let title = '';
      for (let parent = q.parentElement; parent && section.contains(parent); parent = parent.parentElement) {
        if (quantities.filter(n => parent.contains(n)).length !== 1) break;
        const range = document.createRange();
        range.setStart(parent, 0); range.setEndBefore(q);
        const ls = linesOf(parent);
        const qi = ls.findIndex(l => qtyValue(l) !== null);
        const before = (qi >= 0 ? ls.slice(0,qi) : range.toString().split(/\n+/u).map(clean)).filter(l => l && !/^(?:заказ|чат|товар|товары)$/iu.test(l));
        if (before.length && before.every(l => !/^(?:\d+[.,]?\d*\s*₽|стоимость|покупатель)$/iu.test(l))) {
          title = before.join(' '); break;
        }
        if (parent === section) break;
      }
      if (!title) return [];
      results.push({title, quantity: clean(q.innerText)});
    }
    return results;
  }
  let missingDetail = [];
  function detail() {
    if (!onOrder()) return null;
    const ls = linesOf(document.body);
    const orderHeadings = heading('заказ');
    const semanticLayout = orderHeadings.length > 0 && (heading('покупатель').length > 0 || heading('стоимость').length > 0);
    const orderSection = localSection(orderHeadings, n => leafMatches(n, qtyRe).length > 0);
    const buyerSection = localSection(heading('покупатель'), (n, lines) => lines.some(l => !/^покупатель$/iu.test(l) && /\p{L}/u.test(l)));
    const totalSection = localSection(heading('стоимость'), (n, lines) => lines.some(l => totalRe.test(l)));
    const expectedCount = totalSection ? Number(single(linesOf(totalSection).map(l => totalRe.exec(l)?.[1]))) : 0;
    const semanticBuyer = buyerSection ? (linesOf(buyerSection).find(l => !/^покупатель$/iu.test(l) && /\p{L}/u.test(l)) || '').replace(/\s+\d[.,]\d+\s*(?:·.*)?$/u, '').trim() : '';
    const carriers = ls.map(l => carrierRe.exec(l)?.[1]);
    const status = single(ls.filter(l => carrierRe.test(l))) || (!semanticLayout ? single(ls.filter(l => /^отправьте заказ$/iu.test(l))) || text(document, map.status) : '');
    const carrier = single(carriers) || (!semanticLayout ? text(document, map.carrier) : '');
    const tracking = single([...ls.map(l => trackRe.exec(l)?.[1]), ...ls.map((l,i) => /:\s*$/u.test(l) ? trackRe.exec(l + ' ' + (ls[i+1] || ''))?.[1] : '')]) || (!semanticLayout ? text(document, map.tracking) : '');
    const orderNumber = single(ls.map(l => orderRe.exec(l)?.[1])) || (!semanticLayout ? text(document, map.orderNumber) : '');
    const date = single(ls.map(l => dateRe.exec(l)?.[1])) || (!semanticLayout ? text(document, map.date) : '');
    const items = orderSection ? semanticItems(orderSection) : semanticLayout ? [] : all(document, map.items).map(row => ({title: text(row, map.title),quantity: text(row,map.quantity)}));
    const result = { account: account(), status, buyer: semanticBuyer || (!semanticLayout ? text(document, map.buyer) : ''), date, orderNumber, carrier, tracking, items };
    missingDetail = [];
    if (!result.buyer) missingDetail.push('имя покупателя');
    if (!result.date) missingDetail.push('дата заказа');
    if (semanticLayout && !orderNumber) missingDetail.push('номер заказа');
    if (semanticLayout && (!carrier || !status)) missingDetail.push('перевозчик / статус отправки');
    if (!items.length || items.some(i => !i.title || !i.quantity)) missingDetail.push('состав заказа (название и количество каждой позиции)');
    const sum = items.reduce((n, i) => n + (qtyValue(i.quantity) || (/^\d+$/u.test(i.quantity) ? Number(i.quantity) : 0)), 0);
    if (expectedCount && sum !== expectedCount) missingDetail.push('количество: найдено ' + sum + ', в блоке «Стоимость» указано ' + expectedCount);
    if (orderNumber && /^\d+$/u.test(orderNumber) && orderNumber !== expectedId) missingDetail.push('номер заказа не совпадает с открытой карточкой');
    // On the observed Avito layout wait for the total, so a partially rendered multi-item order is not sent.
    if (semanticLayout && !expectedCount) missingDetail.push('итоговое количество в блоке «Стоимость»');
    return missingDetail.length ? null : result;
  }

  async function asset(element) {
    if (!element) return null;
    if (element instanceof HTMLCanvasElement) {
      try {
        if (element.width * element.height > 12000000) return null;
        return { source: element.toDataURL('image/png'), kind: 'canvas' };
      } catch {
        return null;
      }
    }
    if (element instanceof SVGSVGElement) {
      const copy = element.cloneNode(true);
      if (copy.querySelector('foreignObject, script, style, image') || copy.outerHTML.match(/\bon\w+\s*=|(?:href\s*=\s*['"])(?!#)|url\((?!#)/iu)) return null;
      copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      const svg = new XMLSerializer().serializeToString(copy);
      return { source: 'data:image/svg+xml,' + encodeURIComponent(svg), kind: 'svg' };
    }
    if (element instanceof HTMLImageElement && element.complete && element.naturalWidth) {
      const source = element.currentSrc || element.src;
      if (!source.startsWith('blob:')) return { source, kind: 'image' };
      try {
        const blob = await (await fetch(source, { signal: AbortSignal.timeout(6000) })).blob();
        if (blob.size > 8000000) return null;
        const bits = await new Promise((resolve) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(reader.result);
          reader.readAsDataURL(blob);
        });
        return { source: bits, kind: 'image' };
      } catch {
        return null;
      }
    }
    if (element instanceof HTMLAnchorElement && element.href) {
      return { source: element.href, kind: 'file' };
    }
    return null;
  }

  function clickableBarcode() {
    const trigger = first(document, map.barcodeTrigger);
    const label = clean(trigger?.innerText || trigger?.getAttribute('aria-label'));
    if (!(trigger instanceof HTMLButtonElement) || trigger.closest('form')) return null;
    if (!/^(?:(?:показать|открыть) )?(?:штрихкод|штрих-код|qr[- ]?код|код отправления|этикетку|этикетка)$/iu.test(label)) return null;
    return trigger;
  }

  if (kind === 'account') return problem() ? { error: problem(), stop: true } : { account: account() };
  if (kind === 'list') {
    return await waitUntil(links) ?? { error: 'Список заказов не подтвердился: нет карточек или проверенного признака пустого списка.' };
  }
  if (kind === 'detail') {
    let previous = '', since = 0;
    const result = await waitUntil(() => {
      const value = detail();
      if (!value) { previous = ''; return null; }
      const signature = JSON.stringify(value);
      if (signature !== previous) { previous = signature; since = Date.now(); }
      return Date.now() - since >= 700 ? value : null;
    });
    if (!result) return { error: 'Не удалось прочитать заказ: ' + (missingDetail.join('; ') || 'карточка не загрузилась') + '. Отправка этого заказа остановлена.' };
    if (result.error) return result;
    if (!map.barcode) return { ...result, barcode: null };
    let barcode = await asset(first(document, map.barcode));
    if (!barcode) {
      clickableBarcode()?.click();
      const available = await waitUntil(() => {
        const element = first(document, map.barcode);
        if (element instanceof HTMLImageElement && !element.naturalWidth) return null;
        return element && { element };
      }, 4500);
      if (available?.error) return available;
      barcode = await asset(available?.element);
    }
    if (!barcode?.source || barcode.source.length > 11000000) barcode = null;
    return { ...result, barcode };
  }
  if (kind === 'rect') {
    const element = first(document, map.barcode);
    if (!element || !onOrder()) return null;
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height, vw: window.innerWidth, vh: window.innerHeight };
  }

  const allowedElements = 'a,article,button,canvas,dialog,dl,dt,dd,form,h1,h2,h3,img,input,label,li,ol,section,summary,svg,table,td,tr,ul,[data-marker],[role]';
  const ignorePattern = /token|cookie|secret|password|phone|паспорт|card-number/i;
  const safeMarker = (value) => {
    if (!value || value.length > 70 || !/^[a-zA-Z/_.:-]+[a-zA-Z0-9/_.:-]*$/.test(value) || ignorePattern.test(value)) return '';
    return value.replace(/\d{3,}/g, '<id>');
  };
  function selectorHint(node) {
    const parts = [];
    for (let cursor = node; cursor && cursor !== document.body; cursor = cursor.parentElement) {
      const marker = safeMarker(cursor.getAttribute('data-marker'));
      if (marker && !marker.includes('<id>')) {
        const selector = '[data-marker=' + JSON.stringify(marker) + ']';
        parts.unshift(selector);
        if (document.querySelectorAll(selector).length === 1) return parts.join(' > ');
        parts.shift();
      }
      const tag = cursor.tagName.toLowerCase();
      const siblings = [...(cursor.parentElement?.children ?? [])].filter((sibling) => sibling.tagName === cursor.tagName);
      parts.unshift(tag + (siblings.length > 1 ? ':nth-of-type(' + (siblings.indexOf(cursor) + 1) + ')' : ''));
    }
    return ['body', ...parts].join(' > ');
  }
  const labels = /^(?:заказ|покупатель|товар|товары|состав заказа|история заказа|название|количество|доставка|номер отправления|дата заказа|этикетка|(?:показать |открыть )?(?:штрихкод|штрих-код|qr-код|код отправления))$/iu;
  const visible = [...document.querySelectorAll(allowedElements)].filter(shown);
  const dialogNodes = visible.filter((node) => node.closest('dialog, [role="dialog"]'));
  const structure = [...new Set([...dialogNodes, ...visible])].slice(0, 500).map((node) => {
    const tag = node.tagName.toLowerCase();
    const marker = safeMarker(node.getAttribute('data-marker'));
    const role = safeMarker(node.getAttribute('role'));
    const parent = node.parentElement?.closest('[data-marker], section, article, dialog');
    const label = clean(node.innerText || node.getAttribute('aria-label'));
    const potentialAsset = ['img', 'svg', 'canvas'].includes(tag);
    const dimensions = potentialAsset ? [node.clientWidth, node.clientHeight] : undefined;
    const assetType = tag === 'img' ? (/^data:/i.test(node.currentSrc) ? 'data' : /^blob:/i.test(node.currentSrc) ? 'blob' : 'url') : undefined;
    let shape;
    if (tag === 'a') {
      const url = new URL(node.href, location.href);
      if (/^\/orders\/[^/]+\/?$/.test(url.pathname)) shape = 'order-link';
      if (/\.pdf$/i.test(url.pathname)) shape = 'pdf-link';
    }
    return {
      tag, marker: marker || undefined, role: role || undefined,
      parent: safeMarker(parent?.getAttribute('data-marker')) || parent?.tagName.toLowerCase(),
      label: labels.test(label) ? label : undefined, dimensions, assetType, shape,
      hint: marker || potentialAsset || labels.test(label) ? selectorHint(node) : undefined,
    };
  });
  return {
    version: 1,
    page: exactShipmentFilter() ? 'waiting-shipment' : isOrdersList() ? 'orders-list' : (/^\/orders\/[^/]+/.test(location.pathname) ? 'order' : 'other'),
    linkCount: all(document, orderLink).length,
    shipmentRowCount: all(document, orderLink).filter((anchor) => needsShipment(rowStatus(anchor))).length,
    structureLimited: visible.length > 500,
    busy: Boolean(document.querySelector('[aria-busy="true"], [role="progressbar"]')),
    accessProblem: Boolean(problem()),
    structure,
  };
}

export async function inspectTab(tab, kind, map, extra = {}) {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId: tab.id }, injectImmediately: true, func: readPage, args: [{ kind, map, orderLink: ORDER_LINK, ...extra }],
  });
  if (result?.error) throw new Problem(kind === 'detail' ? 'data' : kind, result.error, { stop: result.stop });
  return result;
}

// Navigation completion includes images, ads and other resources that are not needed to read orders.
// Check the committed document as soon as its DOM is available; never read the previous page.
export async function awaitTab(id, expected, { timeout = 45000, poll = 350 } = {}) {
  const deadline = Date.now() + timeout;
  const expectedPath = expected ? '/orders/' + expected : '/orders';
  let phase = 'переход ещё не подтверждён браузером';
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(id).catch(() => null);
    if (!tab) throw new Problem('loading', 'Вкладка Авито была закрыта до чтения данных.');
    let url;
    try { url = new URL(tab.url); } catch { /* No committed URL yet. */ }
    if (url?.protocol === 'chrome-error:') {
      throw new Problem('loading', 'Браузер показал ошибку загрузки Авито. Открой раздел заказов вручную и проверь доступ.', { stop: true });
    }
    if (url?.origin === 'https://www.avito.ru') {
      if (/\/(?:login|auth)(?:\/|$)/i.test(url.pathname)) {
        throw new Problem('login', 'Открой Авито и проверь авторизацию в этом профиле браузера.', { stop: true });
      }
      if (url.pathname.replace(/\/$/, '') === expectedPath) {
        phase = 'адрес открыт, но документ ещё недоступен';
        try {
          const [{ result }] = await chrome.scripting.executeScript({
            target: { tabId: id }, injectImmediately: true,
            func: () => ({ origin: location.origin, path: location.pathname.replace(/\/$/, ''), ready: document.readyState, body: Boolean(document.body) }),
          });
          if (result?.origin === url.origin && result.path === expectedPath && result.body && ['interactive', 'complete'].includes(result.ready)) return tab;
          phase = 'адрес открыт, DOM ещё загружается';
        } catch { phase = 'адрес открыт, браузер пока не разрешил чтение документа'; }
      } else if (tab.status === 'complete' && !tab.pendingUrl) {
        throw new Problem('loading', 'Авито открыло другую страницу вместо ' + (expected ? 'карточки заказа' : 'списка заказов') + '. Проверь вход и страницу заказов.', { stop: true });
      }
    } else if (url && !['about:', 'chrome:', 'browser:'].includes(url.protocol) && tab.status === 'complete' && !tab.pendingUrl) {
      throw new Problem('login', 'Открылась другая страница. Проверь вход в Авито.', { stop: true });
    }
    await new Promise((resolve) => setTimeout(resolve, poll));
  }
  throw new Problem('loading', 'Не удалось открыть ' + (expected ? 'карточку заказа' : 'список заказов') + ': ' + phase + '. Проверь эту страницу вручную.');
}

export async function sourceBlob(source, config, orderId) {
  const origin = new URL(ORDERS_URL).origin;
  if (!source?.source) throw new Problem('barcode', 'Оригинальный штрихкод пока не найден.');
  const url = new URL(source.source, origin);
  let response;
  try {
    if (url.protocol === 'data:') {
      if (!/^data:image\/(?:png|svg\+xml|jpeg|webp);/i.test(url.href) && !/^data:image\/svg\+xml,/i.test(url.href)) {
        throw new Problem('barcode', 'Тип встроенного файла штрихкода не поддерживается.');
      }
    } else if (url.protocol !== 'https:' || ![origin, config.assetOrigin].includes(url.origin)
      || (url.origin === origin && !/\.(?:png|svg|jpe?g|webp|pdf)$/i.test(url.pathname) && source.kind === 'file')) {
      throw new Problem('barcode', 'Файл использует неподтверждённый адрес или отдельный сервер. Сверь диагностику.');
    }
    response = await fetch(url.href, { redirect: 'error', credentials: url.origin === origin ? 'include' : 'omit', signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error();
  } catch (error) {
    if (error instanceof Problem) throw error;
    throw new Problem('barcode', 'Оригинальный файл штрихкода не загрузился. Повтори проверку после сверки страницы.');
  }
  const blob = await response.blob();
  const extensions = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'application/pdf': 'pdf' };
  const suffix = extensions[blob.type.split(';')[0]];
  if (!suffix || !blob.size || blob.size > 20000000) throw new Problem('barcode', 'Файл штрихкода имеет неподтверждённый формат или размер.');
  return { blob, name: 'Штрихкод-' + orderId + '.' + suffix };
}
