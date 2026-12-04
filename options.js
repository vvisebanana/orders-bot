import { append, byId, call, download, notice } from './ui.js';
import { DEFAULTS } from './model.js';

let sellers = [];
let previous;

function field(labelText, value) {
  const label = document.createElement('label');
  label.textContent = labelText;
  const input = document.createElement('input');
  input.value = value || '';
  label.append(input);
  return { label, input };
}

function draw(selected) {
  const list = byId('sellers');
  const select = byId('selected');
  list.replaceChildren();
  select.replaceChildren();
  for (const seller of sellers) {
    if (seller.enabled) {
      const option = new Option(seller.name + ' · ' + seller.code, seller.id);
      select.add(option);
    }
    const row = document.createElement('div');
    row.className = 'seller-row';
    const code = field('Код', seller.code);
    const name = field('Название', seller.name);
    const avito = field('Имя в Авито', seller.avitoName);
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.textContent = seller.enabled ? 'Отключить' : 'Включить';
    for (const [parts, key] of [[code, 'code'], [name, 'name'], [avito, 'avitoName']]) {
      parts.input.addEventListener('input', () => {
        seller[key] = parts.input.value.trim();
        const option = [...select.options].find((item) => item.value === seller.id);
        if (option) option.textContent = seller.name + ' · ' + seller.code;
      });
      row.append(parts.label);
    }
    toggle.addEventListener('click', () => {
      seller.enabled = !seller.enabled;
      draw(select.value);
    });
    row.append(toggle);
    list.append(row);
  }
  if ([...select.options].some((option) => option.value === selected)) select.value = selected;
}

function populate(config) {
  sellers = structuredClone(config.sellers);
  draw(config.sellerId);
  byId('interval').value = config.interval;
  byId('token').value = config.token;
  byId('chat').value = config.chatId;
  byId('thread').value = config.threadId;
  byId('template').value = config.template;
  byId('selectors').value = JSON.stringify(config.selectors, null, 2);
  byId('asset').value = config.assetOrigin || '';
}

function form() {
  let selectors;
  try {
    selectors = JSON.parse(byId('selectors').value || '{}');
  } catch {
    throw new Error('В полях Авито нужен корректный JSON.');
  }
  return {
    sellers, sellerId: byId('selected').value, interval: Number(byId('interval').value),
    token: byId('token').value.trim(), chatId: byId('chat').value.trim(), threadId: byId('thread').value.trim(),
    template: byId('template').value.trim(), selectors, assetOrigin: byId('asset').value.trim(),
  };
}

byId('settings').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const config = form();
    if (config.assetOrigin && config.assetOrigin !== 'https://www.avito.ru') {
      const pattern = config.assetOrigin + '/*';
      if (!await chrome.permissions.request({ origins: [pattern] })) throw new Error('Разрешение для файлового домена требуется для загрузки оригинала.');
    }
    await call('save', { config });
    previous = config;
    notice('Настройки сохранены. Автоматизация приостановлена.');
  } catch (error) {
    notice(error.message, true);
  }
});
byId('add').addEventListener('click', () => {
  const seller = { id: crypto.randomUUID(), code: '', name: '', enabled: true };
  sellers.push(seller);
  draw(byId('selected').value);
});
byId('discover').addEventListener('click', async () => {
  const root = byId('routes');
  root.replaceChildren();
  try {
    const routes = await call('discover', { token: byId('token').value.trim() });
    if (!routes.length) throw new Error('В нужной теме отправь /avito_connect@имя_бота и повтори поиск.');
    const select = append(root, 'select', '');
    select.setAttribute('aria-label', 'Найденные группы и темы');
    for (const [index, route] of routes.entries()) {
      select.add(new Option(route.label + ' · ' + (route.threadId ? 'тема ' + route.threadId : 'основной чат'), index));
    }
    const apply = append(root, 'button', 'Подставить выбранную группу и тему');
    apply.type = 'button';
    apply.addEventListener('click', () => {
      const route = routes[Number(select.value)];
      byId('chat').value = route.chatId;
      byId('thread').value = route.threadId;
      notice('Проверь получателя и сохрани настройки.');
    });
    notice('Выбери нужную группу и тему.');
  } catch (error) {
    notice(error.message, true);
  }
});
byId('telegram').addEventListener('click', async () => {
  try {
    const config = form();
    if (['token', 'chatId', 'threadId'].some((key) => config[key] !== previous?.[key])) {
      throw new Error('Сначала сохрани настройки получателя.');
    }
    if (!confirm('Отправить одно тестовое сообщение в сохранённую тему Telegram?')) return;
    await call('telegram');
    notice('Telegram подтвердил тестовое сообщение.');
  } catch (error) {
    notice(error.message, true);
  }
});
byId('export').addEventListener('click', () => {
  try {
    const { token, ...config } = form();
    download(new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' }), 'avito-telegram-settings.json');
    notice('Настройки скачаны без токена.');
  } catch (error) {
    notice(error.message, true);
  }
});
byId('import').addEventListener('click', () => byId('file').click());
byId('file').addEventListener('change', async (event) => {
  try {
    const file = event.target.files[0];
    if (!file) return;
    if (file.size > 200000) throw new Error('Файл настроек слишком большой.');
    const config = JSON.parse(await file.text());
    if (!Array.isArray(config.sellers)) throw new Error('В файле нет списка продавцов.');
    populate({ ...structuredClone(DEFAULTS), ...config, token: byId('token').value });
    notice('Проверь продавца и получателя, затем сохрани настройки.');
  } catch (error) {
    notice(error.message, true);
  } finally {
    event.target.value = '';
  }
});
call('config').then((config) => {
  previous = config;
  populate(config);
}).catch((error) => notice(error.message, true));
