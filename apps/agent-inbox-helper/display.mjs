import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import QRCode from "qrcode";

async function windowDisplay(url, label, expires) {
  const script =
    typeof INBOX_PAIR_WINDOW === "string"
      ? INBOX_PAIR_WINDOW
      : await readFile(join(dirname(process.argv[1]), "pair-window.ps1"), "utf8");
  const qr = await QRCode.toBuffer(url, { scale: 1, margin: 4, errorCorrectionLevel: "L" });
  const child = spawn(
    join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"),
    ["-NoProfile", "-STA", "-NonInteractive", "-Command", script],
    { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] },
  );
  const closed = new AbortController();
  const close = () => closed.abort();
  child.once("error", close);
  child.once("exit", close);
  child.stdin.on("error", close);
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const send = (data) => child.stdin.write(JSON.stringify(data) + "\n");
  send({ qr: qr.toString("base64"), label, expires });
  if ((await lines.next()).value !== "ready") {
    child.stdin.end();
    throw Error("Window unavailable");
  }
  return {
    signal: closed.signal,
    async confirm(number) {
      send({ state: "compare", number });
      return (await lines.next()).value === "match";
    },
    finish(state, reason) {
      if (!closed.signal.aborted) send({ state, reason });
      child.stdin.end();
    },
  };
}

export async function display(url, label, expires, terminal) {
  if (process.platform === "win32" && !terminal) {
    try {
      return await windowDisplay(url, label, expires);
    } catch {
      console.error("Could not open the pairing window. Using the terminal.");
    }
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error("Interactive terminal required");
  console.log("Pair " + label + " / Scan privately within five minutes, then verify with your passkey.");
  console.log(await QRCode.toString(url, { type: "terminal", small: true, errorCorrectionLevel: "L" }));
  return {
    signal: new AbortController().signal,
    async confirm(number, signal) {
      const reader = createInterface({ input: process.stdin, output: process.stdout });
      try {
        console.log("\n" + number + "\n");
        const answer = await reader.question("Does this match your phone? [y/N] ", { signal });
        return /^y(es)?$/i.test(answer.trim());
      } finally {
        reader.close();
      }
    },
    finish() {},
  };
}
