import { append, byId, call, download, notice } from './ui.js';
import { messageEntities, isHeadlineLine } from './model.js';

const names = {
  new: 'Новый', processing: 'В обработке', data: 'Данные получены', data_error: 'Ошибка данных',
  barcode_error: 'Ошибка штрихкода', send_error: 'Ошибка отправки', unknown: 'Проверить в Telegram', sent: 'Отправлен',
};
const date = (timestamp) => timestamp ? new Date(timestamp).toLocaleString('ru-RU') : '—';
const buttons = [...document.querySelectorAll('button[data-action]')];

function preview(list) {
  const panel = byId('preview');
  const root = byId('preview-list');
  root.replaceChildren();
  panel.hidden = !list.length;
  panel.open = Boolean(list.length);
  for (const entry of list) {
    if (entry.message) {
      const text = append(root, 'pre', '');
      let offset = 0;
      for (const entity of messageEntities(entry.message)) {
        text.append(document.createTextNode(entry.message.slice(offset, entity.offset)));
        const content = entry.message.slice(entity.offset, entity.offset + entity.length);
        const strong = append(text, 'strong', content);
        if (isHeadlineLine(content)) strong.classList.add('order-headline');
        offset = entity.offset + entity.length;
      }
      text.append(document.createTextNode(entry.message.slice(offset)));
    } else {
      append(root, 'h3', 'Заказ №' + entry.id);
    }
    if (entry.error) append(root, 'p', entry.error);
    if (entry.artifact) {
      if (entry.artifact.startsWith('data:image/')) {
        const image = append(root, 'img', '');
        image.src = entry.artifact;
        image.alt = 'Штрихкод заказа ' + entry.id;
      }
      if (entry.generated) append(root, 'p', 'Штрихкод создан из номера отправления.');
      if (entry.candidate) {
        const { key, carrier, charset, length } = entry.candidate;
        const confirmFormat = append(root, 'button', 'Формат проверен: ' + carrier);
        confirmFormat.addEventListener('click', async () => {
          if (!confirm('Проверь оригинал. Он содержит тот же номер в Code 128 ' + charset + ' (' + length + ' знаков)?')) return;
          try {
            await call('approveBarcode', { key });
            confirmFormat.disabled = true;
            notice('Формат сохранён. Повтори предпросмотр.');
          } catch (error) {
            notice(error.message, true);
          }
        });
      }
      const button = append(root, 'button', 'Скачать штрихкод');
      button.addEventListener('click', () => download(entry.artifact, entry.fileName));
    }
    if (entry.canSend) {
      const send = append(root, 'button', 'Отправить этот заказ в Telegram');
      send.addEventListener('click', async () => {
        if (!confirm('Отправить только заказ №' + entry.id + ' в настроенную тему Telegram?')) return;
        send.disabled = true;
        notice('Отправляю выбранный заказ…');
        try {
          const result = await call('sendCurrent', { id: entry.id });
          notice(result.stats.message, Boolean(result.stats.errors));
          await refresh();
        } catch (error) {
          notice(error.message, true);
        } finally {
          send.disabled = false;
        }
      });
    }
  }
}

async function refresh() {
  const version = document.getElementById('build-version');
  if (version) version.textContent = 'v' + chrome.runtime.getManifest().version;
  const data = await call('status');
  byId('telegram-status').textContent = data.telegramVerified ? '● Telegram: тест пройден' : '○ Telegram: требуется тест в настройках';
  if (!data.telegramVerified || !data.mappingReviewed) byId('setup').open = true;
  document.querySelector('[data-action=enable]').hidden = data.enabled;
  document.querySelector('[data-action=pause]').hidden = !data.enabled;
  byId('seller-problem').textContent = data.sellerProblem || '';
  byId('seller').textContent = data.seller + ' · ' + (data.enabled ? 'автоматизация включена' : 'автоматизация на паузе');
  byId('times').textContent = 'Последняя проверка — ' + date(data.last?.finished) + ' · Следующая — ' + date(data.next);
  const last = data.last;
  byId('counts').textContent = last?.listChecked === false ? (last.finished ? 'Список заказов не получен · Ошибки ' + last.errors : 'Загружается список заказов…') : last ? 'Активные ' + last.active + ' · Новые ' + last.new + ' · Уже опубликованы ' + (last.published ?? last.sent) + ' · Неясные ' + (last.unknown || 0) + ' · Ошибки ' + last.errors : 'Проверок пока не было.';
  const history = byId('record-list');
  history.replaceChildren();
  if (!data.history.length) append(history, 'p', 'История пока пуста.');
  for (const record of data.history.slice(0, 100)) {
    const row = append(history, 'details', '');
    append(row, 'summary', record.seller + ' · №' + record.id + ' · ' + (names[record.status] || record.status));
    append(row, 'p', [record.order?.date, record.order?.carrier, 'Обработка ' + date(record.updated)].filter(Boolean).join(' · '));
    if (record.order?.items) append(row, 'pre', record.order.items.map(({ title, quantity }) => title + ' — ' + quantity + ' шт.').join('\n'));
    if (record.error) append(row, 'p', record.error);
    const link = append(row, 'a', 'Открыть на Авито');
    link.href = record.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    if (['barcode_error', 'data_error', 'send_error', 'unknown'].includes(record.status)) {
      const retry = append(row, 'button', 'Повторить отправку');
      retry.addEventListener('click', () => execute('retry', record, data));
    }
    if (record.status === 'unknown') {
      const mark = append(row, 'button', 'Подтвердить публикацию');
      mark.addEventListener('click', () => execute('mark', record, data));
    }
  }
  const diagnostic = byId('diagnostic');
  diagnostic.replaceChildren();
  for (const item of data.diagnostic) append(diagnostic, 'p', date(item.time) + ' · ' + item.message);
}

async function execute(action, record) {
  for (const button of buttons) if (button.dataset.action !== 'pause') button.disabled = true;
  notice('Выполняется…');
  try {
    if (action === 'settings') {
      await chrome.runtime.openOptionsPage();
      return;
    }
    if (action === 'guide' || action === 'accountGuide') {
      await call(action);
      window.close();
      return;
    }
    if (action === 'enable') {
      if (!confirm('Включить автоматическую отправку всех ожидающих отправки заказов, кроме уже опубликованных?')) return notice('Автоматизация не включена.');
      await call('enable', { first: 'all' });
      notice('Автоматизация включена. Заказы будут отправлены при следующей проверке.');
    } else if (action === 'resetPublished') {
      if (!confirm('Сбросить отметки об отправке активных заказов текущего профиля Авито? Автоматизация будет поставлена на паузу. При следующей отправке эти заказы появятся в Telegram повторно. Старые сообщения не удаляются.')) return notice('Сброс отменён.');
      const result = await call('resetPublished', { confirm: true });
      preview([]);
      notice(result.count ? 'Сброшено заказов: ' + result.count + ' · ' + result.seller + '. Включи автоматизацию для проверки.' : 'Нет активных опубликованных заказов для сброса · ' + result.seller + '.');
    } else if (action === 'clear') {
      if (!confirm('Очистить историю заказов? Автоматическая защита от дублей начнётся заново.')) return notice('История сохранена.');
      await call('clear');
      notice('История очищена.');
    } else if (action === 'scan') {
      const structure = await call('scan');
      download(new Blob([JSON.stringify(structure, null, 2)], { type: 'application/json' }), 'avito-' + structure.page + '-diagnostic.json');
      notice('Схема страницы скачана.');
    } else if (action === 'crop') {
      const artifact = await call('crop');
      preview([artifact]);
      notice('Снимок области штрихкода готов для проверки.');
    } else if (action === 'mark') {
      if (!confirm('Заказ уже виден в нужной теме Telegram?')) return notice('Статус прежний.');
      await call('mark', { key: record.key });
      notice('Отправка подтверждена вручную.');
    } else if (action === 'pause') {
      await call('pause');
      notice('Проверки по расписанию приостановлены.');
    } else {
      if (action === 'retry' && !confirm('Проверь заказ в Telegram. Повторить только после проверки, что заказа (или недостающей части старой версии) ещё нет в теме?')) return notice('Повтор отменён.');
      if (action === 'run' && !confirm('Отправить все ожидающие отправки заказы, которых ещё нет в истории успешных публикаций?')) return notice('Отправка отменена.');
      const result = await call(action, record ? { key: record.key, confirm: true } : {});
      preview(result?.preview || []);
      notice(result?.stats.message || 'Проверка завершена.', Boolean(result?.stats.errors));
    }
    await refresh();
  } catch (error) {
    if (action === 'resetPublished') await refresh().catch(() => {});
    notice(error.message, true);
  } finally {
    for (const button of buttons) button.disabled = false;
  }
}

for (const button of buttons) button.addEventListener('click', () => execute(button.dataset.action));
refresh().catch((error) => notice(error.message, true));
