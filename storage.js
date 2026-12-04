import { DEFAULTS, recoverDelivery } from './model.js';

export async function getConfig() {
  const { config } = await chrome.storage.local.get('config');
  const merged = { ...structuredClone(DEFAULTS), ...config };
  if (!merged.chatId && !merged.threadId) {
    merged.chatId = DEFAULTS.chatId;
    merged.threadId = DEFAULTS.threadId;
  }
  // Upgrade old stored defaults without replacing the user's explicit account name.
  merged.sellers = merged.sellers.map(s => {
    const preset = DEFAULTS.sellers.find(d => d.id === s.id);
    return preset?.avitoName && !s.avitoName ? { ...s, avitoName: preset.avitoName } : s;
  });
  return merged;
}
export async function saveConfig(config) {
  await chrome.storage.local.set({ config });
}

export async function getState() {
  const { state } = await chrome.storage.local.get('state');
  return { ownedTabs: [], last: null, baseline: {}, ...state };
}
export async function setState(state) {
  await chrome.storage.local.set({ state });
}
export async function records() {
  const result = await chrome.storage.local.get(null);
  return Object.entries(result)
    .filter(([key]) => key.startsWith('order:'))
    .map(([, record]) => record)
    .sort((a, b) => b.updated - a.updated);
}
const recordKey = (key) => 'order:' + key;
export async function getRecord(key) {
  const storageKey = recordKey(key);
  const result = await chrome.storage.local.get(storageKey);
  return result[storageKey] ?? null;
}
export async function putRecord(record) {
  await chrome.storage.local.set({ [recordKey(record.key)]: { ...record, updated: Date.now() } });
}
export async function recoverRecords() {
  for (const record of await records()) {
    if (record.inFlight) await putRecord(recoverDelivery(record));
  }
}
// Reset only successfully published records of the active seller and active orders.
// Use real storage keys, not guessed prefixes/seller names. Unknown and partial deliveries remain protected.
export async function resetPublishedOrders(sellerId, activeIds) {
  const active = new Set(activeIds);
  const all = await chrome.storage.local.get(null);
  const selected = Object.entries(all).filter(([key, record]) =>
    key.startsWith('order:') && record?.sellerId === sellerId &&
    active.has(record.id) && record.status === 'sent' && !record.inFlight);
  if (selected.length) await chrome.storage.local.remove(selected.map(([key]) => key));
  return [...new Set(selected.map(([, record]) => record.id))];
}
export async function clearHistory() {
  await chrome.storage.local.remove((await records()).map(({ key }) => recordKey(key)));
}
export async function log(stage, message) {
  const { diagnostic = [] } = await chrome.storage.local.get('diagnostic');
  await chrome.storage.local.set({ diagnostic: [{ time: Date.now(), stage, message }, ...diagnostic].slice(0, 100) });
}
