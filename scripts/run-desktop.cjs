const fs = require("fs");
const path = require("path");
const cp = require("child_process");
const http = require("http");
const { loadGitHubCredential } = require("../electron/github-credential.cjs");
loadGitHubCredential();
const { startTunnel } = require("../electron/remote-tunnel.cjs");

const projectRoot = path.resolve(__dirname, "..");

const isWindows = process.platform === "win32";


const children = [];
let shuttingDown = false;

function log(message) {
  console.log(`[desktop] ${message}`);
}

function spawnProcess(command, args, options = {}) {
  const child = cp.spawn(command, args, {
    cwd: projectRoot,
    stdio: "inherit",
    windowsHide: false,
    shell: false,
    ...options,
  });

  children.push(child);

  child.on("error", err => {
    if (!shuttingDown) {
      console.error(`[desktop] Process error: ${err.message}`);
    }
  });

  return child;
}

function killProcess(child) {
  if (!child || child.killed) return;

  try {
    if (isWindows && child.pid) {
      cp.spawnSync("taskkill", [
        "/pid",
        String(child.pid),
        "/T",
        "/F",
      ], {
        stdio: "ignore",
        windowsHide: true,
      });
    } else {
      child.kill("SIGTERM");
    }
  } catch {}
}

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;

  log("Shutting down...");

  for (const child of children.reverse()) {
    killProcess(child);
  }
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("exit", shutdown);

function waitForUrl(url, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();

    const check = () => {
      if (Date.now() - started > timeout) {
        reject(new Error(`Timeout waiting for ${url}`));
        return;
      }

      const req = http.get(url, res => {
        res.resume();

        if (res.statusCode && res.statusCode < 500) {
          resolve();
        } else {
          setTimeout(check, 300);
        }
      });

      req.on("error", () => {
        setTimeout(check, 300);
      });

      req.setTimeout(1000, () => {
        req.destroy();
      });
    };

    check();
  });
}

function getElectronExe() {
  const electronPkg = require.resolve("electron/package.json", {
    paths: [projectRoot],
  });

  const electronDir = path.dirname(electronPkg);
  const electronExe = path.join(
    electronDir,
    "dist",
    isWindows ? "electron.exe" : "electron"
  );

  return {
    electronDir,
    electronExe,
    installScript: path.join(electronDir, "install.js"),
  };
}

async function ensureElectron() {
  let { electronExe, installScript } = getElectronExe();

  if (fs.existsSync(electronExe)) {
    return electronExe;
  }

  log("Electron binary missing. Running Electron installer...");

  const result = cp.spawnSync(
    process.execPath,
    [installScript],
    {
      cwd: projectRoot,
      stdio: "inherit",
      windowsHide: false,
      shell: false,
    }
  );

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0 || !fs.existsSync(electronExe)) {
    throw new Error("Electron binary is still missing.");
  }

  return electronExe;
}

async function main() {
  try {
    /*
     * 1. Start API
     */
    log("Starting API...");

    spawnProcess(
      process.execPath,
      [path.join(projectRoot, "server", "index.mjs")]
    );

    /*
     * 2. Start Vite
     *
     * IMPORTANT:
     * On Windows use npm.cmd, not npm.
     * This avoids spawn EINVAL.
     */
    log("Starting Vite...");

const viteProcess = cp.spawn(
  process.env.ComSpec || "cmd.exe",
  [
    "/d",
    "/s",
    "/c",
    "npm run dev -- --host 127.0.0.1",
  ],
  {
    cwd: projectRoot,
    stdio: "inherit",
    windowsHide: false,
    shell: false,
  }
);

children.push(viteProcess);

viteProcess.on("error", err => {
  if (!shuttingDown) {
    console.error(`[desktop] Vite process error: ${err.message}`);
  }
});
    /*
     * 3. Wait for Vite
     */
    log("Waiting for Vite...");

    await waitForUrl("http://127.0.0.1:5173/", 30000);

    log("Vite is ready.");

    /*
     * 4. Wait for API
     */
    log("Waiting for API...");

    try {
      await waitForUrl("http://127.0.0.1:8787/", 15000);
      log("API is ready.");

    // Remote access uses Cloudflare Quick Tunnel by default; named tunnels remain supported when configured.
    const tunnel = startTunnel();
    if (tunnel) children.push(tunnel);
    } catch {
      /*
       * Some API servers don't expose "/" as a normal route.
       * Do not prevent Electron from opening if the API process
       * is already running.
       */
      log("API root check unavailable; continuing.");
    }

    /*
     * 5. Start Electron
     */
    const electronExe = await ensureElectron();

    log(`Starting Electron: ${electronExe}`);

    const electron = spawnProcess(
      electronExe,
      ["."],
      {
        cwd: projectRoot,
      }
    );

    electron.on("exit", (code, signal) => {
      if (shuttingDown) return;

      if (signal) {
        console.error(`[desktop] Electron exited by ${signal}`);
      } else {
        log(`Electron exited with code ${code ?? 0}`);
      }

      shutdown();
      process.exit(code ?? 0);
    });

  } catch (err) {
    console.error(
      `[desktop] Startup failed: ${err?.message || err}`
    );

    shutdown();
    process.exit(1);
  }
}

main();