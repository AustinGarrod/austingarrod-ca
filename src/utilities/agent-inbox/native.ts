import {
  base64url,
  compactDecrypt,
  compactVerify,
  CompactEncrypt,
  exportJWK,
  generateKeyPair,
  importJWK,
} from "jose";
import { claudeAnswers, claudeQuestions, type Selection } from "./claude";
import { binding, type Invite } from "./pairing";

export interface Pair {
  id: string;
  agent: string;
  created: number;
}
interface Device {
  privateKey: CryptoKey;
  helper: Invite["helper"];
  agent: string;
}
const bytes = (text: string) => new TextEncoder().encode(text);
export const visibleText = (value: string) =>
  value.replace(/[\p{Cf}\u2028\u2029]/gu, (c) => "\\u{" + c.codePointAt(0)!.toString(16) + "}");
const digest = async (text: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes(text)));

function vault(key: string, value?: Device | null): Promise<Device | undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("agent-inbox-pairing", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("keys");
    open.onerror = () => reject(new Error("Pairing storage unavailable."));
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("keys", value === undefined ? "readonly" : "readwrite");
      const store = tx.objectStore("keys");
      const read = value === undefined ? store.get(key) : undefined;
      if (value === null) store.delete(key);
      else if (value) store.add(value, key);
      tx.oncomplete = () => {
        db.close();
        resolve(read?.result);
      };
      tx.onabort = () => {
        db.close();
        reject(new Error("Could not save this pairing. Start a new pairing."));
      };
    };
  });
}
export const forget = (user: string, id: string) => vault(user + "/" + id, null);
export function parseInvite(text: string): Invite {
  if (text.length > 4096) throw new Error("Invalid pairing link.");
  const info = JSON.parse(new TextDecoder().decode(base64url.decode(text)));
  if (
    !["Claude Code", "Codex"].includes(info.agent) ||
    !Number.isSafeInteger(info.expires) ||
    info.expires < Date.now() ||
    info.expires > Date.now() + 330000 ||
    !/^[\da-f-]{36}$/.test(info.id)
  )
    throw new Error("Start a new pairing from the helper.");
  return info;
}

export async function pairBrowser(
  user: string,
  invite: Invite,
  verify: (pair: object, challenge: string) => Promise<{ pem: string; keyId: string; signature?: string }>,
) {
  if (Date.now() >= invite.expires) throw new Error("This pairing link expired.");
  const keys = await generateKeyPair("ECDH-ES", { crv: "P-256", extractable: false });
  const browser = await exportJWK(keys.publicKey);
  const { id, agent, helper, tokenHash } = invite;
  const challenge = base64url.encode(await digest(binding(invite, browser)));
  const { pem, keyId, signature } = await verify({ id, agent, helper, tokenHash, browser }, challenge);
  if (!signature || Date.now() >= invite.expires) throw new Error("Start a new pairing from the helper.");
  await vault(user + "/" + id, { privateKey: keys.privateKey, helper, agent });
  const hash = await digest([browser.x, browser.y, pem.trim(), keyId, signature].join("|"));
  return Array.from(hash.slice(0, 10), (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .match(/.{4}/g)!
    .join(" ");
}

export async function readPrompt(
  user: string,
  item: {
    source: string;
    id: string;
    agent: string;
    deadline: number;
    data: { envelope?: string; requestId: string };
  },
) {
  const device = await vault(user + "/" + item.source);
  if (!device) throw new Error("Open this request in the browser paired with this helper.");
  const envelope = item.data.envelope!;
  const { plaintext } = await compactDecrypt(envelope, device.privateKey, {
    keyManagementAlgorithms: ["ECDH-ES"],
    contentEncryptionAlgorithms: ["A256GCM"],
  });
  const signed = await compactVerify(
    new TextDecoder().decode(plaintext),
    await importJWK(device.helper.sign, "ES256"),
    { algorithms: ["ES256"] },
  );
  const prompt = JSON.parse(new TextDecoder().decode(signed.payload));
  if (
    prompt.agent !== device.agent ||
    prompt.agent !== item.agent ||
    prompt.pair !== item.source ||
    prompt.requestId !== item.data.requestId ||
    Number(item.deadline) !== prompt.deadline ||
    Date.now() >= prompt.deadline * 1000
  )
    throw new Error("Invalid or expired permission request.");
  // Make invisible formatting controls explicit instead of letting them reorder command text.
  const display = visibleText(
    [
      prompt.tool,
      "Directory",
      prompt.cwd,
      "Arguments",
      JSON.stringify(prompt.arguments, null, 2),
      ...(prompt.server ? ["Server", prompt.server] : []),
      "Session",
      prompt.session,
    ].join("\n"),
  );
  const claude = prompt.agent === "Claude Code";
  const questions =
    claude && prompt.tool === "AskUserQuestion" ? claudeQuestions(prompt.arguments) : undefined;
  const plan = claude && prompt.tool === "ExitPlanMode";
  if (plan && (typeof prompt.arguments.plan !== "string" || !prompt.arguments.plan.trim()))
    throw new Error("Review this plan in Claude Code.");
  return {
    display,
    questions,
    plan: plan ? visibleText(prompt.arguments.plan) : undefined,
    async decide(behavior: "allow" | "deny", selections?: Selection[]) {
      if (Date.now() >= prompt.deadline * 1000) throw new Error("This permission request expired.");
      if (behavior === "allow" && questions) claudeAnswers(questions, selections ?? []);
      const reply = { id: item.id, pair: item.source, requestId: prompt.requestId, behavior, selections };
      // Do not reveal an allow vs deny decision through the ciphertext size.
      const encoded = bytes(JSON.stringify(reply));
      if (encoded.length > 2048) throw new Error("Shorten your answers and try again.");
      const padded = new Uint8Array(2048).fill(32);
      padded.set(encoded);
      const answer = await new CompactEncrypt(padded)
        .setProtectedHeader({ alg: "ECDH-ES", enc: "A256GCM" })
        .encrypt(await importJWK(device.helper.encrypt, "ECDH-ES"));
      const challenge = base64url.encode(
        await digest(["agent-inbox/1", item.id, envelope, answer].join("\n")),
      );
      return { answer, challenge };
    },
  };
}
