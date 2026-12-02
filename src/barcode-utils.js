// Barcode input normalization shared by POS, Products and Barcode screens.
// Some French AZERTY scanners send the symbols printed on the number row
// instead of the digits (for example & é " ' ( - è _ ç à).
const AZERTY_DIGIT_MAP = Object.freeze({
  '&': '1',
  'é': '2',
  '"': '3',
  "'": '4',
  '(': '5',
  '-': '6',
  'è': '7',
  '_': '8',
  'ç': '9',
  'à': '0',
});

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

export function normalizeBarcode(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/[٠-٩]/g, ch => String(ARABIC_DIGITS.indexOf(ch)))
    .replace(/[۰-۹]/g, ch => String(PERSIAN_DIGITS.indexOf(ch)))
    .split('')
    .map(ch => AZERTY_DIGIT_MAP[ch] ?? ch)
    .join('')
    .replace(/[\s\u00A0]+/g, '')
    .toUpperCase();
}

export function normalizeBarcodeDigits(value) {
  const normalized = normalizeBarcode(value);
  return normalized.replace(/[^0-9]/g, '');
}

export function normalizeBarcodeInput(value) {
  const raw = String(value ?? '');
  const normalized = normalizeBarcode(raw);

  // For scanner-style input, show the corrected digits immediately in the field.
  // If the value contains letters or other barcode characters (e.g. Code 128),
  // preserve those characters while still correcting AZERTY digits.
  return normalized;
}

export function isLikelyScannerBarcode(value) {
  const raw = String(value ?? '');
  if (!raw) return false;
  const compact = raw.replace(/[\s\u00A0]+/g, '');
  return /^[0-9٠-٩۰-۹&é"'()\-è_çà=]+$/.test(compact);
}
export function matchesBarcodeOrText(query, textFields = [], barcodeFields = []) {
  const raw = String(query ?? "").trim();
  if (!raw) return true;

  const compactRaw = raw.replace(/[\s\u00A0]+/g, "");
  const scannerInput = compactRaw.length >= 4 && isLikelyScannerBarcode(raw);

  // Convert AZERTY symbols only for scanner-shaped input.
  // Ordinary French/Arabic text is never converted into barcode digits.
  if (scannerInput) {
    const needle = normalizeBarcode(raw).toLowerCase();
    return barcodeFields.some(value =>
      normalizeBarcode(value).toLowerCase().includes(needle)
    );
  }

  const normalizeText = value => String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u064B-\u065F\u0670\u06D6-\u06ED]/g, "")
    .replace(/\u0640/g, "")
    .replace(/[\u0622\u0623\u0624\u0625]/g, "ا")
    .replace(/\u0649/g, "ي")
    .replace(/\u0629/g, "ه")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[\s\u00A0]+/g, "");

  const needle = normalizeText(raw);
  return [...textFields, ...barcodeFields].some(value =>
    normalizeText(value).includes(needle)
  );
}