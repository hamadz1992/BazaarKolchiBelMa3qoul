import { createPasswordHash } from "../server.mjs";

if (!process.stdin.isTTY) throw new Error("Run this script in an interactive terminal.");
process.stdout.write("Admin password (hidden): ");
process.stdin.setRawMode(true);
process.stdin.resume();
let password = "";
process.stdin.on("data", chunk => {
  for (const byte of chunk) {
    if (byte === 3) { process.stdout.write("\n"); process.exit(130); }
    if (byte === 13 || byte === 10) {
      process.stdin.setRawMode(false); process.stdin.pause();
      process.stdout.write("\n");
      if (password.length < 14) { process.stderr.write("Use at least 14 characters.\n"); process.exitCode = 1; return; }
      process.stdout.write("PAYZINA_ADMIN_PASSWORD_HASH=" + createPasswordHash(password) + "\n");
      password = ""; return;
    }
    if (byte === 8 || byte === 127) password = password.slice(0, -1);
    else if (byte >= 32) password += String.fromCharCode(byte);
  }
});