import { handleBarcodeInput } from "./barcode-scanner.js";

const isBarcodeInput = input => input?.matches?.(".barcodeModalSearch input");
const nativeValueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;

window.addEventListener("input", event => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || !isBarcodeInput(input) || !nativeValueSetter) return;

  const value = String(input.value ?? "");
  const normalized = handleBarcodeInput(value);
  if (normalized === value) return;

  nativeValueSetter.call(input, normalized);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}, true);
