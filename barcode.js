// Code 128 symbol widths by codeword: alternating dark bars and light spaces.
const patterns = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

function validRussianPost(digits) {
  if (!/^\d{14}$/.test(digits)) return false;
  let sum = 0;
  for (let index = 0; index < 13; index += 1) {
    sum += Number(digits[index]) * (index % 2 === 0 ? 3 : 1);
  }
  return (10 - sum % 10) % 10 === Number(digits[13]);
}

export function barcodeFormat(carrier, tracking) {
  const carrierName = carrier.trim().replace(/\s+/gu, ' ');
  const name = carrierName.toLowerCase();
  const digits = tracking.replace(/\s/gu, '');

  const numeric = /^\d{4,40}$/.test(digits);
  const value = numeric ? digits : tracking.trim();
  if (!carrierName || !/^[a-zA-Z0-9-]{4,40}$/.test(value) || !/\d/.test(value)) return null;

  const charset = numeric && value.length % 2 === 0 ? 'C' : 'B';
  const shape = numeric ? 'digits' : 'letters-digits';
  return {
    value, charset, carrier: carrierName,
    key: JSON.stringify([name, charset, shape, value.length]),
    verified: (name === 'почта россии' && validRussianPost(digits)) || (name === 'авито' && /^\d{10}$/.test(digits)),
  };
}

export function code128Widths(value, charset = 'C') {
  const numeric = charset === 'C';
  const valid = numeric ? /^(?:\d{2})+$/.test(value) : charset === 'B' && /^[\x20-\x7e]+$/.test(value);
  if (!valid) {
    throw new Error('Данные не подходят для выбранного набора Code 128.');
  }
  const symbols = numeric ? value.match(/\d{2}/g).map(Number) : [...value].map((byte) => byte.charCodeAt(0) - 32);
  const start = numeric ? 105 : 104;
  const checksum = (start + symbols.reduce((sum, symbol, index) => sum + symbol * (index + 1), 0)) % 103;
  return [start, ...symbols, checksum, 106].flatMap((symbol) => [...patterns[symbol]].map(Number));
}

export async function makeBarcode(id, format) {
  const widths = code128Widths(format.value, format.charset);
  const moduleWidth = 4;
  const quiet = 12 * moduleWidth;
  const top = 16;
  const barHeight = 176;
  const modules = widths.reduce((total, width) => total + width, 0);
  const canvas = new OffscreenCanvas(modules * moduleWidth + quiet * 2, barHeight + top * 2);
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#000';
  let x = quiet;
  for (const [index, width] of widths.entries()) {
    const pixels = width * moduleWidth;
    if (index % 2 === 0) context.fillRect(x, top, pixels, barHeight);
    x += pixels;
  }
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return { blob, name: 'Штрихкод-по-номеру-' + id + '.png', generated: true };
}
