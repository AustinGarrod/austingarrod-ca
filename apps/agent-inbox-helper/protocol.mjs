import { createHash, randomBytes, randomUUID, timingSafeEqual, verify } from "node:crypto";
import { CompactEncrypt, CompactSign, compactDecrypt, exportJWK, generateKeyPair, importJWK } from "jose";
import { claudeAnswers, claudeQuestions } from "../../src/utilities/agent-inbox/claude.ts";
import {
  binding,
  packInvitation,
  pairingChallenge,
  pairingConfirmation,
} from "../../src/utilities/agent-inbox/pairing.ts";

// Keep interactive tool inputs only in this process. There is no plaintext
// property to accidentally serialize into the relay request.
const pending = new WeakMap();

const hash = (value) => createHash("sha256").update(value).digest();
export const endpoint = "https://austingarrod.ca";
export const encode = (value) => Buffer.from(JSON.stringify(value));
const fingerprint = (value) => hash(value).toString("hex").slice(0, 20).match(/.{4}/g).join(" ");
export function browserCode({ id, browser, pem, keyId, proof }, invite, origin = endpoint) {
  if (id !== invite.id || invite.expires <= Date.now()) throw Error("Expired pairing");
  const expected = hash(binding(invite, browser)).toString("base64url");
  verifyAssertion(pem, proof, expected, origin);
  return fingerprint([browser.x, browser.y, pem.trim(), keyId, proof.signature].join("|"));
}

export async function pairing(agent) {
  const keys = {},
    helper = {};
  for (const [purpose, alg] of [
    ["sign", "ES256"],
    ["encrypt", "ECDH-ES"],
  ]) {
    const { privateKey, publicKey } = await generateKeyPair(alg, { extractable: true });
    keys[purpose] = await exportJWK(privateKey);
    helper[purpose] = await exportJWK(publicKey);
  }
  const token = randomBytes(32).toString("base64url");
  const invite = {
    id: randomUUID(),
    agent,
    helper,
    tokenHash: hash(token).toString("base64url"),
    expires: Date.now() + 300000,
  };
  return { invite, token, keys };
}

export async function startPairing(agents) {
  const helpers = await Promise.all(agents.map(pairing));
  const invitation = {
    expires: Date.now() + 300000,
    secret: randomBytes(32).toString("base64url"),
    invites: helpers.map(({ invite }) => invite),
  };
  const url = endpoint + "/utilities/agent-inbox/#pair=" + packInvitation(invitation);
  return { invitation, helpers, url };
}

export async function checkPairing(
  { invitation, helpers },
  { browsers, pem, keyId, proof },
  origin = endpoint,
) {
  const { expires, secret, invites } = invitation;
  if (Date.now() >= expires || browsers.length !== invites.length) throw Error("Unexpected pairing");
  const pairs = invites.map(({ id, agent, tokenHash, helper }, i) => {
    const { browser } = browsers[i];
    if (
      browsers[i].id !== id ||
      browser.kty !== "EC" ||
      browser.crv !== "P-256" ||
      ![browser.x, browser.y].every((v) => typeof v === "string" && /^[\w-]{43}$/.test(v))
    )
      throw Error("Unexpected browser");
    return { id, agent, tokenHash, helper, browser: { kty: "EC", crv: "P-256", x: browser.x, y: browser.y } };
  });
  const expected = await pairingChallenge(pairs, expires, proof.nonce);
  verifyAssertion(pem, proof, expected, origin);
  const { seal, number } = await pairingConfirmation(secret, expected, {
    pem,
    keyId,
    signature: proof.signature,
  });
  if (
    typeof proof.seal !== "string" ||
    !/^[\w-]{43}$/.test(proof.seal) ||
    !timingSafeEqual(Buffer.from(seal), Buffer.from(proof.seal))
  )
    throw Error("Unverified scanner");
  const records = pairs.map(({ agent, id, browser }, i) => ({
    agent,
    id,
    browser,
    pem,
    keys: helpers[i].keys,
    token: helpers[i].token,
  }));
  return { number, seal, records };
}

export async function permission(pair, input, now = Date.now()) {
  if (
    input.hook_event_name !== "PermissionRequest" ||
    !input.tool_name ||
    !input.cwd ||
    !input.tool_input ||
    typeof input.tool_input !== "object" ||
    !input.session_id
  )
    throw Error("Incomplete hook");
  const requestId = randomUUID(),
    deadline = Math.floor(now / 1000) + 240;
  const prompt = {
    requestId,
    deadline,
    pair: pair.id,
    agent: pair.agent,
    tool: input.tool_name,
    arguments: structuredClone(input.tool_input),
    cwd: input.cwd,
    session: input.session_id,
    turn: input.turn_id ?? null,
    server: input.mcp_server?.name ?? null,
  };
  if (pair.agent === "Claude Code") {
    if (prompt.tool === "AskUserQuestion") claudeQuestions(prompt.arguments);
    if (
      prompt.tool === "ExitPlanMode" &&
      (typeof prompt.arguments.plan !== "string" || !prompt.arguments.plan.trim())
    )
      throw Error("Cannot verify the complete plan");
  }
  if (encode(prompt).length > 48000) throw Error("Too large");
  const signature = await new CompactSign(encode(prompt))
    .setProtectedHeader({ alg: "ES256" })
    .sign(await importJWK(pair.keys.sign, "ES256"));
  const envelope = await new CompactEncrypt(Buffer.from(signature))
    .setProtectedHeader({ alg: "ECDH-ES", enc: "A256GCM" })
    .encrypt(await importJWK(pair.browser, "ECDH-ES"));
  const request = Object.freeze({ action: "permission", requestId, deadline, envelope });
  pending.set(request, prompt);
  return request;
}

function verifyAssertion(pem, receipt, expected, origin) {
  const raw = Buffer.from(receipt.clientDataJSON, "base64url"),
    client = JSON.parse(raw);
  const auth = Buffer.from(receipt.authenticatorData, "base64url");
  if (
    client.type !== "webauthn.get" ||
    client.origin !== origin ||
    client.crossOrigin ||
    client.challenge !== expected ||
    auth.length < 37 ||
    !auth.subarray(0, 32).equals(hash(new URL(origin).hostname)) ||
    (auth[32] & 5) !== 5 ||
    !verify("sha256", Buffer.concat([auth, hash(raw)]), pem, Buffer.from(receipt.signature, "base64url"))
  )
    throw Error("Unverified reply");
}

// This check is independent of the PHP service. Only the paired passkey can authorize the exact decision.
export async function decision(pair, request, id, receipt, origin = endpoint) {
  const prompt = pending.get(request);
  if (!prompt || prompt.pair !== pair.id || prompt.agent !== pair.agent) throw Error("Unknown request");
  const expected = hash(["agent-inbox/1", id, request.envelope, receipt.answer].join("\n")).toString(
    "base64url",
  );
  verifyAssertion(pair.pem, receipt, expected, origin);
  const { plaintext } = await compactDecrypt(receipt.answer, await importJWK(pair.keys.encrypt, "ECDH-ES"), {
    keyManagementAlgorithms: ["ECDH-ES"],
    contentEncryptionAlgorithms: ["A256GCM"],
  });
  const answer = JSON.parse(Buffer.from(plaintext));
  if (
    answer.id !== id ||
    answer.requestId !== request.requestId ||
    answer.pair !== pair.id ||
    Date.now() >= request.deadline * 1000 ||
    !["allow", "deny"].includes(answer.behavior)
  )
    throw Error("Stale reply");
  // The browser never supplies updated tool input. Only these two native
  // Claude interactions need the original input returned to the host.
  const result = { behavior: answer.behavior };
  if (result.behavior === "allow" && prompt.agent === "Claude Code") {
    if (prompt.tool === "AskUserQuestion") {
      const answers = claudeAnswers(claudeQuestions(prompt.arguments), answer.selections);
      result.updatedInput = { ...prompt.arguments, answers };
    } else if (prompt.tool === "ExitPlanMode") {
      result.updatedInput = prompt.arguments;
    }
  }
  if (!pending.delete(request)) throw Error("Already answered");
  return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: result } };
}
