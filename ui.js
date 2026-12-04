export const byId = (id) => document.getElementById(id);
export async function call(type, args = {}) {
  const result = await chrome.runtime.sendMessage({ type, ...args });
  if (result?.error) throw new Error(result.error);
  return result?.value;
}
export function notice(text, error = false) {
  byId('notice').textContent = text;
  byId('notice').classList.toggle('error', error);
}
export function download(value, name) {
  const href = typeof value === 'string' ? value : URL.createObjectURL(value);
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  a.click();
  if (typeof value !== 'string') setTimeout(() => URL.revokeObjectURL(href), 1000);
}
export function append(root, tag, content) {
  const item = document.createElement(tag);
  item.textContent = content;
  root.append(item);
  return item;
}
