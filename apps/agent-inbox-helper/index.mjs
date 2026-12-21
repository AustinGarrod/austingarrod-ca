import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";
import { setTimeout as wait } from "node:timers/promises";
import { execFileSync } from "node:child_process";
import QRCode from "qrcode";
import { pairing, permission, decision, browserCode, endpoint, encode } from "./protocol.mjs";

const [mode, client] = process.argv.slice(2);
const agent = { codex: "Codex", claude: "Claude Code" }[client];
const dir = join(homedir(), ".agent-inbox");
const file = join(dir, client + ".pair");

function protect(value, decode = false) {
  if (process.platform !== "win32") return value;
  const op = decode ? "Unprotect" : "Protect";
  const cmd =
    "Add-Type -AssemblyName System.Security; $data=[Convert]::FromBase64String([Console]::In.ReadToEnd());" +
    "[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::" +
    op +
    "($data,$null,'CurrentUser')))";
  return Buffer.from(
    execFileSync(
      join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-Command", cmd],
      { input: value.toString("base64"), windowsHide: true },
    ).toString(),
    "base64",
  );
}
async function api(token, body) {
  const response = await fetch(endpoint + "/api/v1/inbox.php", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(9000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw Error("Unavailable");
  return response.json();
}
async function connect() {
  const { keys, invite, token } = await pairing(agent);
  const url = endpoint + "/utilities/agent-inbox/#pair=" + encode(invite).toString("base64url");
  console.log(
    "Sign in and add a passkey in Agent Inbox first. Scan this private QR code within five minutes.",
  );
  console.log(await QRCode.toString(url, { type: "terminal", small: true, errorCorrectionLevel: "L" }));
  console.log("Or open this link in your approval browser\n" + url);
  while (Date.now() < invite.expires) {
    await wait(2500);
    const linked = await api(token, { action: "paired" }).catch(() => null);
    if (!linked || linked.id !== invite.id) continue;
    const code = browserCode(linked, invite);
    const reader = createInterface({ input: process.stdin, output: process.stdout });
    let answer;
    try {
      answer = await reader.question("Enter the five groups shown on the paired browser to confirm: ");
    } finally {
      reader.close();
    }
    if (Date.now() > invite.expires || answer.trim().toLowerCase() !== code) throw Error("Unconfirmed");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(
      file,
      protect(encode({ agent, keys, token, id: invite.id, browser: linked.browser, pem: linked.pem })),
      { mode: 0o600 },
    );
    console.log("Paired. Revoke any previous pairing in Agent Inbox settings.");
    return;
  }
  throw Error("Expired");
}
async function hook() {
  let raw = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    raw += chunk;
    if (raw.length > 100000) return {};
  }
  const input = JSON.parse(raw);
  if (input.hook_event_name === "SessionStart") {
    return {
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext:
          "Use the agent-inbox skill for real task completions and blockers automatically. Send one concise notify for a completed task, ask when user input is necessary and wait for the matching verified receipt. Skip ordinary chat and avoid secrets. Respect host instructions.",
      },
    };
  }
  if (input.hook_event_name !== "PermissionRequest" || /agent[-_]inbox/i.test(input.tool_name)) return {};
  const pair = JSON.parse(protect(await readFile(file), true));
  if (pair.agent !== agent) return {};
  const request = await permission(pair, input);
  const { id } = await api(pair.token, request);
  try {
    while (Date.now() < request.deadline * 1000) {
      await wait(2000);
      const { receipt } = await api(pair.token, { action: "check", id });
      if (receipt) return await decision(pair, request, id, receipt);
    }
    return {};
  } finally {
    await api(pair.token, { action: "close", id }).catch(() => {});
  }
}
if (!["codex", "claude"].includes(client) || !["pair", "hook"].includes(mode)) {
  console.error("Usage: node agent-inbox.cjs pair|hook codex|claude");
  process.exitCode = 1;
} else if (mode === "pair") {
  connect().catch(() => {
    console.error("Pairing failed or expired. Remove any incomplete pairing from Settings and try again.");
    process.exitCode = 1;
  });
} else {
  hook()
    .then((result) => console.log(JSON.stringify(result)))
    .catch(() => console.log("{}"));
}
