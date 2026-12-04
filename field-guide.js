export function startOrderGuide(nonce, quantityPattern) {
  const panelId = 'avito-telegram-order-guide';
  if (document.getElementById(panelId)) {
    return { error: 'Разметка уже открыта на этой карточке.' };
  }

  const root = document.querySelector('[data-marker="rootComponent"]');
  if (!root) return { error: 'Открой и дождись загрузки карточки заказа.' };

  const steps = [
    { key: 'buyer', text: 'Нажми на имя покупателя.' },
    { key: 'date', text: 'Нажми на дату оформления заказа, отдельно от срока отправки.' },
    { key: 'orderNumber', text: 'Нажми на номер заказа (не номер отправления), если он показан отдельно.', optional: true },
    { key: 'title', text: 'Нажми на название первого товара.' },
    { key: 'quantity', text: 'Нажми на количество под названием товара, например «3 шт.» или «3 × 800 ₽».' },
    { key: 'carrier', text: 'Нажми на название перевозчика, если оно есть в карточке.', optional: true },
    { key: 'tracking', text: 'Нажми на номер отправления, если он есть в карточке.', optional: true },
    { key: 'barcodeTrigger', text: 'Если оригинальный код скрыт, нажми на кнопку «Показать штрихкод» или «QR-код». Если код уже виден, пропусти.', optional: true },
    { key: 'barcode', text: 'Нажми непосредственно на оригинальный штрихкод, QR-код или ссылку на файл этикетки. Если кода нет, пропусти.', optional: true },
  ];
  const picks = {};
  const direct = {};
  const quantityPatternRe = new RegExp(quantityPattern, 'iu');
  let index = 0;
  let sending = false;
  const host = document.createElement('div');
  host.id = panelId;
  const shadow = host.attachShadow({ mode: 'open' });
  const style = new CSSStyleSheet();
  style.replaceSync(`
    :host { position: fixed; z-index: 2147483647; inset: auto 16px 16px auto; width: min(390px, calc(100vw - 32px)); }
    div { background: white; color: #17201c; padding: 14px; border: 2px solid #14654d; border-radius: 12px;
      box-shadow: 0 8px 26px #0003; font: 15px/1.4 system-ui, sans-serif; }
    p { margin: 6px 0 10px; }
    button { font: inherit; margin: 0 8px 0 0; padding: 4px 8px; cursor: pointer; }
    small { display: block; min-height: 18px; color: #932a25; margin-top: 6px; }
  `);
  shadow.adoptedStyleSheets = [style];

  function element(parent, tag, title) {
    const node = document.createElement(tag);
    node.textContent = title;
    parent.append(node);
    return node;
  }
  const panel = element(shadow, 'div', '');
  const heading = element(panel, 'strong', 'Разметка полей заказа');
  const prompt = element(panel, 'p', '');
  const skip = element(panel, 'button', 'Пропустить');
  const back = element(panel, 'button', 'Назад');
  const cancel = element(panel, 'button', 'Закрыть');
  const status = element(panel, 'small', '');
  status.setAttribute('role', 'status');
  document.body.append(host);

  function markerSelector(node) {
    const marker = node.getAttribute('data-marker');
    if (!marker || !/^[a-zA-Z/_.:-]+[a-zA-Z0-9/_.:-]*$/.test(marker) || /\d{3,}/.test(marker)) return '';
    return '[data-marker=' + JSON.stringify(marker) + ']';
  }

  function path(node, container, ignoreLastPosition = false) {
    const parts = [];
    for (let cursor = node; cursor && cursor !== container; cursor = cursor.parentElement) {
      const marker = markerSelector(cursor);
      if (marker && !ignoreLastPosition && container.querySelectorAll(marker).length === 1) {
        return [marker, ...parts].join(' > ');
      }
      const tag = cursor.localName;
      const siblings = [...cursor.parentElement.children].filter((child) => child.localName === tag);
      const onlyTag = cursor === node && ignoreLastPosition;
      const position = siblings.length > 1 && !onlyTag ? ':nth-of-type(' + (siblings.indexOf(cursor) + 1) + ')' : '';
      parts.unshift(tag + position);
    }
    const prefix = container === root ? '[data-marker="rootComponent"]' : container === document.body ? 'body' : ':scope';
    return [prefix, ...parts].join(' > ');
  }

  function commonRow(title, quantity) {
    for (let node = title.parentElement; node && node !== root; node = node.parentElement) {
      if (node !== quantity && node.contains(quantity)) return node;
    }
    return null;
  }

  function quantityElement(clicked) {
    let numberOnly = null;
    for (let node = clicked; node && node !== root && !node.contains(picks.title); node = node.parentElement) {
      const match = quantityPatternRe.exec(node.innerText?.trim() || '');
      const quantity = Number(match?.[1] ?? match?.[2]);
      if (!Number.isSafeInteger(quantity) || quantity <= 0) continue;
      if (match[2]) return node;
      numberOnly ??= node;
    }
    return numberOnly;
  }

  function readMapping() {
    const row = commonRow(picks.title, picks.quantity);
    if (!row || row.querySelectorAll('h1,h2,h3').length > 1) {
      throw new Error('Название и количество должны быть из одной позиции заказа. Вернись к количеству и выбери число рядом с названием.');
    }
    const title = path(picks.title, row);
    const quantity = path(picks.quantity, row);
    const rowMarker = markerSelector(row);
    const rows = rowMarker ? '[data-marker="rootComponent"] ' + rowMarker : path(row, root, true);
    const matches = [...document.querySelectorAll(rows)];
    const candidateRows = matches.filter((element) => element.querySelector(title) && element.querySelector(quantity));
    if (!candidateRows.includes(row)) throw new Error('Проверь, что название и количество выбраны внутри одного товара.');
    const relative = (selector) => selector.replace(/^:scope\s*/, '');
    const items = candidateRows.length === matches.length ? rows : rows + ':has(' + relative(title) + '):has(' + relative(quantity) + ')';
    const mapping = { items, title, quantity };
    for (const key of ['buyer', 'date', 'orderNumber', 'carrier', 'tracking', 'barcode', 'barcodeTrigger']) {
      if (direct[key]) mapping[key] = direct[key];
      else if (picks[key]) mapping[key] = path(picks[key], root.contains(picks[key]) ? root : document.body);
    }
    if (Object.values(mapping).some((selector) => selector.length > 350)) {
      throw new Error('Путь до поля слишком длинный. Выбери соседний крупный блок с тем же значением.');
    }
    return mapping;
  }

  function render() {
    const step = steps[index];
    heading.textContent = step ? 'Разметка полей · ' + (index + 1) + '/' + steps.length : 'Поля заказа';
    prompt.textContent = step?.text ?? 'Сохраняем схему полей…';
    skip.hidden = !step?.optional;
    back.hidden = index === 0;
  }

  function close() {
    document.removeEventListener('click', click, true);
    document.removeEventListener('keydown', onKey, true);
    host.remove();
  }
  function onKey(event) {
    if (event.key === 'Escape') close();
  }

  async function next() {
    status.textContent = '';
    index += 1;
    render();
    if (index < steps.length) return;
    sending = true;
    try {
      const result = await chrome.runtime.sendMessage({ type: 'saveOrderGuide', nonce, mapping: readMapping() });
      if (result?.error) throw new Error(result.error);
      if (result?.value !== true) throw new Error('Не удалось сохранить поля. Открой разметку снова.');
      heading.textContent = 'Поля сохранены';
      prompt.textContent = 'Открой расширение и нажми «Предпросмотр этой карточки».';
      document.removeEventListener('click', click, true);
      back.hidden = true;
      skip.hidden = true;
    } catch (error) {
      index = steps.findIndex(step => step.key === 'quantity');
      render();
      status.textContent = error.message;
    } finally {
      sending = false;
    }
  }

  function click(event) {
    if (event.composedPath().includes(host)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (sending || !steps[index]) return;
    const target = event.target;
    const { key } = steps[index];
    if (key === 'barcodeTrigger') {
      const button = target.closest('button');
      const label = (button?.innerText || button?.getAttribute('aria-label') || '').replace(/\s+/gu, ' ').trim();
      if (!button || button.closest('form') || !/^(?:(?:показать|открыть) )?(?:штрихкод|штрих-код|qr[- ]?код|код отправления|этикетку|этикетка)$/iu.test(label)) {
        status.textContent = 'Выбери только кнопку показа кода, не кнопку отправки заказа.'; return;
      }
      direct[key] = path(button, root.contains(button) ? root : document.body);
      // Let the exact whitelisted button open its own modal once, without the guide intercepting it.
      document.removeEventListener('click', click, true);
      try { button.click(); } finally { document.addEventListener('click', click, true); }
      next(); return;
    }
    if (key === 'barcode') {
      const asset = target.closest('img,canvas,svg,a[href]');
      if (!asset || asset.closest('#' + panelId)) { status.textContent = 'Выбери изображение самого кода или ссылку на оригинальную этикетку.'; return; }
      direct[key] = path(asset, root.contains(asset) ? root : document.body); next(); return;
    }
    if (!(target instanceof HTMLElement) || !root.contains(target)) {
      status.textContent = 'Нажми на значение внутри карточки заказа.';
      return;
    }
    const text = target.innerText?.trim() || '';
    if (!text || text.length > 200 || text.split('\n').filter(Boolean).length > 2) {
      status.textContent = 'Нажми прямо на строку с нужным значением.';
      return;
    }
    if (key === 'date' && !/\d/u.test(text)) {
      status.textContent = 'В дате оформления должна быть цифра.';
      return;
    }
    const field = key === 'quantity' ? quantityElement(target) : target;
    if (!field) {
      status.textContent = 'Выбери количество у самого товара в блоке «Заказ», например строку «3 × 800 ₽».';
      return;
    }
    picks[key] = field;
    next();
  }

  skip.addEventListener('click', () => {
    delete picks[steps[index].key];
    delete direct[steps[index].key];
    next();
  });
  back.addEventListener('click', () => {
    if (sending) return;
    index -= 1;
    status.textContent = '';
    render();
  });
  cancel.addEventListener('click', close);
  document.addEventListener('click', click, true);
  document.addEventListener('keydown', onKey, true);
  render();
  return { started: true };
}

// A separate one-click guide preserves all existing order-field mappings.
export function startAccountGuide(nonce, knownNames) {
  const id = 'avito-telegram-account-guide';
  if (document.getElementById(id)) return {error:'Разметка имени уже открыта.'};
  const norm = s => String(s || '').toLowerCase().replace(/ё/g,'е').replace(/\s+/gu,' ').trim();
  const known = new Set(knownNames.map(norm));
  const host = document.createElement('div'); host.id=id;
  host.style.cssText='position:fixed;z-index:2147483647;bottom:16px;right:16px;';
  const shadow=host.attachShadow({mode:'open'});
  const box=document.createElement('div'); box.style.cssText='width:320px;background:white;color:#17201c;border:2px solid #14654d;border-radius:12px;padding:14px;box-shadow:0 6px 25px #0003;font:15px/1.5 system-ui';
  const prompt=document.createElement('div'); prompt.textContent='Нажми на полное имя своего профиля Авито (в левой колонке), НЕ на покупателя.';
  const status=document.createElement('p'); const cancel=document.createElement('button'); cancel.textContent='Закрыть';
  box.append(prompt,status,cancel); shadow.append(box); document.body.append(host);
  let busy=false;
  function close(){document.removeEventListener('click',click,true);document.removeEventListener('keydown',key,true);host.remove();}
  function key(e){if(e.key==='Escape')close();}
  function selector(node){
    const parts=[];
    for(let n=node;n&&n!==document.body;n=n.parentElement){
      const marker=n.getAttribute('data-marker');
      if(marker&&/^[a-zA-Z/_.:-]+[a-zA-Z0-9/_.:-]*$/.test(marker)&&!/\d{3,}/.test(marker)){
        const m='[data-marker='+JSON.stringify(marker)+']';
        if(document.querySelectorAll(m).length===1)return [m,...parts].join(' > ');
      }
      if(!n.parentElement)break;
      const siblings=[...n.parentElement.children].filter(x=>x.localName===n.localName);
      parts.unshift(n.localName+(siblings.length>1?':nth-of-type('+(siblings.indexOf(n)+1)+')':''));
    }
    return ['body',...parts].join(' > ');
  }
  async function click(e){
    if(e.composedPath().includes(host))return;
    e.preventDefault();e.stopImmediatePropagation();if(busy)return;
    let node=e.target;
    while(node instanceof HTMLElement&&node!==document.body&&!known.has(norm(node.innerText)))node=node.parentElement;
    if(!(node instanceof HTMLElement)||node===document.body){status.textContent='Имя не совпадает с настроенными продавцами. Нажми на полное имя; если это новый профиль, сначала укажи его точное имя в настройках.';return;}
    const path=selector(node);
    if(path.length>350||document.querySelectorAll(path).length!==1){status.textContent='Не удалось однозначно определить поле. Попробуй нажать на имя ещё раз.';return;}
    busy=true;
    try{
      const result=await chrome.runtime.sendMessage({type:'saveAccountGuide',nonce,selector:path});
      if(result?.error)throw new Error(result.error);
      if(!result?.value)throw new Error('Имя не сохранено.');
      prompt.textContent='Продавец определён: '+result.value+'. Открой расширение и проверь предпросмотр.';
      status.textContent='';document.removeEventListener('click',click,true);
    }catch(error){status.textContent=error.message;}finally{busy=false;}
  }
  cancel.addEventListener('click',close);document.addEventListener('click',click,true);document.addEventListener('keydown',key,true);
  return {started:true};
}
