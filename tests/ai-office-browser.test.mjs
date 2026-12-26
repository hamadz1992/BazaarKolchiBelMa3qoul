import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright";

const publicDir = resolve("admin/public");
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };

test("AI Office loads in Chromium and supports employee selection", async () => {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (url.pathname === "/api/me") {
      // Keep the browser test authenticated so office.js does not redirect to the login page.
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ authenticated: true, mfaEnabled: true }));
      return;
    }
    if (url.pathname === "/api/reports") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ stores: [{ store: "TEST-STORE", updatedAt: "2026-12-26T10:00:00Z", summary: { today: 1, week: 2, month: 3, debtTotal: 4, debtors: 1 } }] }));
      return;
    }
    if (url.pathname === "/api/ai/control-center") {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({
        providers: [
          { id: "anthropic", name: "Anthropic Claude", authStatus: "not_connected", credentialSaved: false },
          { id: "openai", name: "OpenAI ChatGPT", authStatus: "not_connected", credentialSaved: false },
          { id: "gemini", name: "Google Gemini", authStatus: "not_connected", credentialSaved: false },
          { id: "ollama", name: "النماذج المحلية عبر Ollama", authStatus: "not_connected", credentialSaved: false }
        ],
        agents: ["bazaar_sync", "store_dev_sync", "security", "issue_detection"].map(agent_id => ({
          agent_id, primary_provider: null, fallback_provider: null, model: "", auto_switch: false, enabled: false
        })),
        events: [], runtime: { generationEnabled: false }, encryptionConfigured: false
      }));
      return;
    }
    if (url.pathname.startsWith("/api/")) {
      res.writeHead(401, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: "test session required" }));
      return;
    }
    const relative = decodeURIComponent(url.pathname === "/" ? "/office.html" : url.pathname);
    const file = resolve(publicDir, "." + relative);
    if (file !== publicDir && !file.startsWith(publicDir + sep)) {
      res.writeHead(403).end();
      return;
    }
    try {
      const body = await readFile(file);
      res.writeHead(200, {
        "content-type": types[extname(file)] || "application/octet-stream",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'self'; script-src 'self' https://cdnjs.cloudflare.com; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
        "cache-control": "no-store"
      });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise(resolveListen => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  const browser = await chromium.launch({ headless: true, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"] });
  try {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}/office.html`, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.locator("h1").first().waitFor({ state: "visible", timeout: 15000 });
    await page.waitForTimeout(1500);
    assert.match(await page.locator("h1").first().textContent(), /المكتب الافتراضي/);
    const canvas = page.locator("canvas.office-3d-canvas");
    if (await canvas.count()) {
      assert.equal(await page.locator(".office-3d-label").count(), 4, "3D view should expose the four requested agent labels");
      await page.evaluate(() => document.querySelector('.agent[data-agent="bazaar_sync"]')?.click());
    } else {
      await page.locator('.agent[data-agent="bazaar_sync"]').click();
    }
    await page.waitForFunction(() => document.querySelector(".detail-panel")?.textContent.includes("بزار كل شيء بالمعقول"));
    await page.waitForFunction(() => document.querySelector(".manager-office")?.textContent.includes("مكتب مساعد المدير"));
    assert.equal(await page.locator(".agent").count(), 4, "office must preserve exactly four named agents");
    assert.equal(await page.locator("#ai-engine-title").textContent(), "مركز التحكم بمحركات الذكاء الاصطناعي");
    assert.equal(await page.locator("#ai-agent-select option").count(), 4, "provider routing must expose one configuration per existing agent");
    assert.equal(await page.locator(".ai-provider-card").count(), 4, "all four provider choices should render");
    assert.deepEqual(pageErrors, [], "office scripts should not throw uncaught browser errors");
  } finally {
    await browser.close();
    await new Promise(resolveClose => server.close(resolveClose));
  }
});
