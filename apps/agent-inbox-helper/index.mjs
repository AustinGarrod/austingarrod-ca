import { mkdir, writeFile, readFile, unlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { once } from "node:events";
import { join } from "node:path";
import { homedir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { execFileSync } from "node:child_process";
import { display } from "./display.mjs";
import { startPairing, checkPairing, permission, decision, endpoint, encode } from "./protocol.mjs";

const [mode, client] = process.argv.slice(2);
const agents = { codex: "Codex", claude: "Claude Code" };
const agent = agents[client];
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
  const requested = client === "both" ? Object.keys(agents) : [client];
  const clients = requested.filter((name) => !existsSync(join(dir, name + ".pair")));
  if (clients.length < requested.length) {
    console.log("Existing pairings left in place. See the guide to replace a browser.");
    if (!clients.length) return;
  }
  const names = clients.map((name) => agents[name]);
  const session = await startPairing(names);
  const {
    invitation: { expires },
    helpers: [
      {
        token,
        invite: { id },
      },
    ],
  } = session;
  const ui = await display(session.url, names.join(" and "), expires, process.argv[4] === "--terminal");
  const stop = AbortSignal.any([ui.signal, AbortSignal.timeout(Math.max(1, expires - Date.now()))]);
  const written = [];
  try {
    let linked;
    while (!linked) {
      await wait(1600, undefined, { signal: stop });
      linked = await api(token, { action: "pair-info", id }).catch(() => null);
    }
    const { number, seal, records } = await checkPairing(session, linked);
    stop.throwIfAborted();
    const confirmed = await Promise.race([ui.confirm(number, stop), once(stop, "abort").then(() => false)]);
    if (!confirmed || stop.aborted || Date.now() >= expires) {
      await api(token, { action: "pair-decline", id, seal }).catch(() => {});
      throw Error("Unconfirmed");
    }
    // Reserve both files before activation. Never replace an existing trust record.
    await mkdir(dir, { recursive: true, mode: 0o700 });
    for (const [i, record] of records.entries()) {
      const path = join(dir, clients[i] + ".pair");
      const data = protect(encode(record));
      await writeFile(path, data, { mode: 0o600, flag: "wx" });
      written.push({ path, data });
    }
    if (Date.now() >= expires) throw Error("Expired");
    const result = await api(token, { action: "pair-accept", id, seal }).catch(async () => {
      // The response may have been lost after the transaction committed.
      const live = await api(token, { action: "paired" });
      return { paired: live.id === id && live.proof?.seal === seal };
    });
    if (result.paired !== true) throw Error("Incomplete pairing");
    written.length = 0;
    ui.finish("done");
    console.log(names.join(" and ") + " paired. Review the hooks in each client and start a new session.");
  } catch (error) {
    for (const { path, data } of written) {
      if ((await readFile(path).catch(() => null))?.equals(data)) await unlink(path);
    }
    ui.finish(
      "stopped",
      Date.now() >= expires
        ? "The QR code expired. Start pairing again to get a fresh code."
        : "Check your connection and start pairing again. Remove any incomplete pairing in Settings.",
    );
    throw error;
  }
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
if (
  (!Object.hasOwn(agents, client) && !(mode === "pair" && client === "both")) ||
  !["pair", "hook"].includes(mode)
) {
  console.error("Usage: node agent-inbox.cjs pair both|codex|claude [--terminal] or hook codex|claude");
  process.exitCode = 1;
} else if (mode === "pair") {
  connect().catch(() => {
    console.error("Pairing stopped. To try again, run the pairing command in an interactive terminal.");
    process.exitCode = 1;
  });
} else {
  hook()
    .then((result) => console.log(JSON.stringify(result)))
    .catch(() => console.log("{}"));
}
