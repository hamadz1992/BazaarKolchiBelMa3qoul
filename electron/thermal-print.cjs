'use strict';

const { BrowserWindow } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PAGE_WIDTH_CSS = 304;       // 80mm at 96 CSS px/in.
const VIEWPORT_HEIGHT = 1024;     // Capture window height in CSS pixels.
const MAX_CHUNK_HEIGHT = 600;    // Must stay below the actual Electron viewport height.
const DEFAULT_PRINT_WIDTH_DOTS = 576;
const GRAPHICS_STRIPE_HEIGHT = 24; // ESC * 24-dot graphics mode

let renderWindow = null;
let renderQueue = Promise.resolve();

function getRendererWindow() {
  if (renderWindow && !renderWindow.isDestroyed()) return renderWindow;
  renderWindow = new BrowserWindow({
    show: false,
    width: PAGE_WIDTH_CSS,
    height: VIEWPORT_HEIGHT,
    useContentSize: true,
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  renderWindow.on('closed', () => { renderWindow = null; });
  return renderWindow;
}

async function waitForReceiptReady(win) {
  await win.webContents.executeJavaScript(`(async () => {
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    await Promise.all(Array.from(document.images || []).map(img => img.complete
      ? Promise.resolve()
      : new Promise(resolve => { img.onload = img.onerror = resolve; })));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return true;
  })()`);
}

async function prepareDocumentForCapture(win) {
  return win.webContents.executeJavaScript(`(() => {
    const styleId = 'bazaar-thermal-capture-fixes';
    if (!document.getElementById(styleId)) {
      const style = document.createElement('style');
      style.id = styleId;
      style.textContent = \`
        html, body { margin:0!important; padding:0!important; overflow-x:hidden!important; }
        html::-webkit-scrollbar, body::-webkit-scrollbar,
        *::-webkit-scrollbar { display:none!important; width:0!important; height:0!important; }
        html, body, * { scrollbar-width:none!important; }
        .receipt { overflow:visible!important; }
      \`;
      document.head.appendChild(style);
    }

    const root = document.querySelector('.receipt') || document.body;
    const rootRect = root.getBoundingClientRect();
    const body = document.body;
    const doc = document.documentElement;
    const contentHeight = Math.ceil(Math.max(
      rootRect.bottom + window.scrollY,
      root.scrollHeight,
      root.offsetHeight
    ));
    const contentWidth = Math.ceil(Math.max(
      rootRect.right + window.scrollX,
      root.scrollWidth,
      body.scrollWidth,
      doc.scrollWidth
    ));

    // A trailing capture-height spacer ensures the final chunk can be scrolled
    // to its exact document Y coordinate instead of being clamped at the bottom.
    let spacer = document.getElementById('bazaar-thermal-capture-spacer');
    if (!spacer) {
      spacer = document.createElement('div');
      spacer.id = 'bazaar-thermal-capture-spacer';
      spacer.setAttribute('aria-hidden', 'true');
      spacer.style.cssText = 'display:block!important;width:1px!important;height:${VIEWPORT_HEIGHT}px!important;min-height:${VIEWPORT_HEIGHT}px!important;margin:0!important;padding:0!important;border:0!important;pointer-events:none!important;';
      body.appendChild(spacer);
    }

    doc.style.overflowX = 'hidden';
    body.style.overflowX = 'hidden';
    window.scrollTo(0, 0);
    return {
      width: contentWidth,
      height: contentHeight,
      viewportWidth: doc.clientWidth,
      viewportHeight: doc.clientHeight,
      rootHeight: Math.ceil(rootRect.height)
    };
  })()`);
}


function makeEscStar24Command(bitmap, width, fullHeight, startY, stripeHeight) {
  if (!Number.isInteger(width) || !Number.isInteger(fullHeight) ||
      !Number.isInteger(startY) || !Number.isInteger(stripeHeight) ||
      width < 1 || fullHeight < 1 || startY < 0 ||
      stripeHeight < 1 || stripeHeight > 24 || startY + stripeHeight > fullHeight) {
    throw new Error(`ط£ط¨ط¹ط§ط¯ ط´ط±ظٹط· ط§ظ„طµظˆط±ط© ط؛ظٹط± طµط§ظ„ط­ط©: ${width}أ—${stripeHeight} ط¹ظ†ط¯ ${startY}.`);
  }

  // ESC * mode 33: 24-dot double-density bit image.
  // Data is column-major: three vertical bytes per horizontal column.
  const data = Buffer.alloc(width * 3);
  for (let x = 0; x < width; x++) {
    for (let dy = 0; dy < stripeHeight; dy++) {
      const y = startY + dy;
      const p = (y * width + x) * 4;
      const b = bitmap[p], g = bitmap[p + 1], r = bitmap[p + 2], a = bitmap[p + 3];
      const luminance = (0.299 * r + 0.587 * g + 0.114 * b) * (a / 255) + 255 * (1 - a / 255);
      if (luminance < 185) data[x * 3 + Math.floor(dy / 8)] |= (0x80 >> (dy & 7));
    }
  }

  const header = Buffer.from([0x1b, 0x2a, 33, width & 0xff, (width >> 8) & 0xff]);
  return Buffer.concat([header, data, Buffer.from([0x0a])]);
}

function appendBitmapAsEscStarStripes(output, bitmap, width, height) {
  let stripeCount = 0;
  for (let startY = 0; startY < height; startY += GRAPHICS_STRIPE_HEIGHT) {
    const stripeHeight = Math.min(GRAPHICS_STRIPE_HEIGHT, height - startY);
    output.push(makeEscStar24Command(bitmap, width, height, startY, stripeHeight));
    stripeCount++;
  }
  return stripeCount;
}

async function renderHtmlToEscPos(html, options = {}) {
  const win = getRendererWindow();
  await win.loadURL(`data:text/html;charset=UTF-8,${encodeURIComponent(html)}`);
  await waitForReceiptReady(win);

  const metrics = await prepareDocumentForCapture(win);
  if (!Number.isFinite(metrics.height) || metrics.height < 1) {
    throw new Error('طھط¹ط°ط± ظ‚ظٹط§ط³ ط§ظ„ط§ط±طھظپط§ط¹ ط§ظ„ظƒط§ظ…ظ„ ظ„ظ„ظپط§طھظˆط±ط©.');
  }
  if (metrics.width > PAGE_WIDTH_CSS + 2) {
    console.warn(`[thermal-print] invoice content is wider than the 80mm capture area: ${metrics.width}px`);
  }

  const targetWidth = Math.max(8, Number(options.printWidthDots) || DEFAULT_PRINT_WIDTH_DOTS);
  const viewportHeight = Math.floor(Number(metrics.viewportHeight) || MAX_CHUNK_HEIGHT);
  const chunkHeight = Math.max(1, Math.min(MAX_CHUNK_HEIGHT, viewportHeight - 8));
  if (chunkHeight < 128) {
    throw new Error(`ط§ط±طھظپط§ط¹ ظ†ط§ظپط°ط© ط§ظ„طھطµظˆظٹط± ط؛ظٹط± ظƒط§ظپظچ: ${viewportHeight}px.`);
  }
  const chunks = Math.ceil(metrics.height / chunkHeight);
  let rasterBandCount = 0;
  const output = [Buffer.from([0x1b, 0x40, 0x1b, 0x61, 0x01, 0x1b, 0x33, GRAPHICS_STRIPE_HEIGHT])]; // Initialize, center, 24-dot line spacing.

  for (let index = 0; index < chunks; index++) {
    const y = index * chunkHeight;
    const h = Math.min(chunkHeight, metrics.height - y);

    const actualScrollY = await win.webContents.executeJavaScript(`(async () => {
      window.scrollTo(0, ${y});
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return Math.round(window.scrollY);
    })()`);

    if (Math.abs(actualScrollY - y) > 1) {
      throw new Error(`طھط¹ط°ط± ط§ظ„ظˆطµظˆظ„ ط¥ظ„ظ‰ ط§ظ„ط¬ط²ط، ${index + 1} ظ…ظ† ط§ظ„ظپط§طھظˆط±ط© (ط§ظ„ظ…ظˆط¶ط¹ ${actualScrollY} ط¨ط¯ظ„ط§ظ‹ ظ…ظ† ${y}).`);
    }
await win.webContents.executeJavaScript(`
  console.log(
    "CURRENCY TEST:",
    document.querySelector(".money-pair")?.innerText,
    document.querySelector(".money-pair")?.outerHTML
  );
`);
    const image = await win.webContents.capturePage({
      x: 0,
      y: 0,
      width: PAGE_WIDTH_CSS,
      height: h
    });
    const debugImagePath = path.join(
  os.tmpdir(),
  `bazaar-currency-capture-${index + 1}.png`
);

fs.writeFileSync(debugImagePath, image.toPNG());
    const capturedSize = image.getSize();
    if (capturedSize.width !== PAGE_WIDTH_CSS || capturedSize.height !== h) {
      throw new Error(`ط§ظ„طھظ‚ط· ظ…ط­ط±ظƒ ط§ظ„ط·ط¨ط§ط¹ط© ط¬ط²ط،ط§ظ‹ ظ†ط§ظ‚طµط§ظ‹ ظ…ظ† ط§ظ„ظپط§طھظˆط±ط©: ${capturedSize.width}أ—${capturedSize.height} ط¨ط¯ظ„ط§ظ‹ ظ…ظ† ${PAGE_WIDTH_CSS}أ—${h}.`);
    }

    const resized = image.resize({ width: targetWidth, quality: 'best' });
    const size = resized.getSize();
    const bitmap = resized.toBitmap();
    rasterBandCount += appendBitmapAsEscStarStripes(output, bitmap, size.width, size.height);
  }

  // Feed a small tail after the final raster band. This printer is manually cut;
  // never send an automatic cutter command.
  output.push(Buffer.from([0x1b, 0x4a, 0xa0])); // Feed 160 dots after the final line for manual tearing.
  return {
    data: Buffer.concat(output),
    metrics: { ...metrics, chunkHeight, chunkCount: chunks, graphicsMode: 'ESC * 24-dot', graphicsStripeHeight: GRAPHICS_STRIPE_HEIGHT, graphicsStripeCount: rasterBandCount },
    dots: targetWidth
  };
}

async function sendRawToWindowsPrinter(printerName, data) {
  if (process.platform !== 'win32') throw new Error('ط§ظ„ط·ط¨ط§ط¹ط© ط§ظ„ظ…ط¨ط§ط´ط±ط© ظ…طھط§ط­ط© ظپظٹ Windows ظپظ‚ط·.');
  if (!printerName) throw new Error('ظ„ظ… ظٹطھظ… طھط­ط¯ظٹط¯ ط·ط§ط¨ط¹ط©.');
  const tempPath = path.join(os.tmpdir(), `bazaar-receipt-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.bin`);
  const scriptPath = path.join(__dirname.replace('app.asar', 'app.asar.unpacked'), 'thermal-spool.ps1');
  try {
    fs.writeFileSync(tempPath, data);
    await new Promise((resolve, reject) => {
      const child = spawn('powershell.exe', [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', scriptPath, '-PrinterName', printerName, '-DataPath', tempPath
      ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '', stderr = '';
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        if (error) reject(error); else resolve();
      };
      const killTimer = setTimeout(() => {
        child.kill();
        finish(new Error('ط§ظ†طھظ‡طھ ظ…ظ‡ظ„ط© ط¥ط±ط³ط§ظ„ ط§ظ„ط¨ظٹط§ظ†ط§طھ ط¥ظ„ظ‰ Windows RAW Spooler.'));
      }, 30000);
      child.stdout.on('data', chunk => { stdout += chunk.toString(); });
      child.stderr.on('data', chunk => { stderr += chunk.toString(); });
      child.once('error', error => finish(error));
      child.once('close', code => {
        if (code === 0) finish();
        else finish(new Error((stderr || stdout || `ظپط´ظ„ Windows RAW Spooler (code ${code}).`).trim()));
      });
    });
  } finally {
    try { fs.unlinkSync(tempPath); } catch {}
  }
}

async function printThermalHtml({ html, deviceName, copies = 1, printWidthDots = DEFAULT_PRINT_WIDTH_DOTS }) {
  if (typeof html !== 'string' || !html.trim()) throw new Error('ظ…ط­طھظˆظ‰ ط§ظ„ظپط§طھظˆط±ط© ط؛ظٹط± طµط§ظ„ط­.');
  const count = Math.max(1, Math.min(10, Number(copies) || 1));
  const rendered = await renderHtmlToEscPos(html, { printWidthDots });
  for (let i = 0; i < count; i++) await sendRawToWindowsPrinter(deviceName, rendered.data);
  return {
    ok: true,
    printer: deviceName,
    bytes: rendered.data.length,
    metrics: rendered.metrics,
    dots: rendered.dots
  };
}

function queueThermalPrint(payload) {
  const task = renderQueue.then(() => printThermalHtml(payload));
  renderQueue = task.catch(() => {});
  return task;
}

function disposeThermalRenderer() {
  if (renderWindow && !renderWindow.isDestroyed()) renderWindow.close();
  renderWindow = null;
}

module.exports = { queueThermalPrint, disposeThermalRenderer };
