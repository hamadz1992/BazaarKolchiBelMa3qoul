import { normalizeBarcode, isLikelyScannerBarcode } from "./barcode-utils.js";

/**
 * Correct AZERTY number-row symbols emitted by keyboard-wedge barcode scanners.
 * Only scanner-shaped input is normalized; ordinary Arabic/French text is kept
 * exactly as entered.
 */
export function handleBarcodeInput(value) {
  const raw = String(value ?? "");
  const compact = raw.replace(/[\s\u00A0]+/g, "");

  // Wait for enough characters to distinguish a scan from normal typing.
  if (compact.length < 4 || !isLikelyScannerBarcode(compact)) {
    return raw;
  }

  return normalizeBarcode(raw);
}
