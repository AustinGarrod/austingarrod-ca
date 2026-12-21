import { createHash, randomBytes, randomUUID, verify } from "node:crypto";
import { CompactEncrypt, CompactSign, compactDecrypt, exportJWK, generateKeyPair, importJWK } from "jose";

const hash = (value) => createHash("sha256").update(value).digest();
export const endpoint = "https://austingarrod.ca";
export const encode = (value) => Buffer.from(JSON.stringify(value));
const fingerprint = (value) => hash(value).toString("hex").slice(0, 20).match(/.{4}/g).join(" ");
export const browserCode = ({ browser, pem, keyId }) =>
  fingerprint([browser.x, browser.y, pem.trim(), keyId].join("|"));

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
    arguments: input.tool_input,
    cwd: input.cwd,
    session: input.session_id,
    turn: input.turn_id ?? null,
    server: input.mcp_server?.name ?? null,
  };
  if (encode(prompt).length > 48000) throw Error("Too large");
  const signature = await new CompactSign(encode(prompt))
    .setProtectedHeader({ alg: "ES256" })
    .sign(await importJWK(pair.keys.sign, "ES256"));
  const envelope = await new CompactEncrypt(Buffer.from(signature))
    .setProtectedHeader({ alg: "ECDH-ES", enc: "A256GCM" })
    .encrypt(await importJWK(pair.browser, "ECDH-ES"));
  return { action: "permission", requestId, deadline, envelope };
}

// This check is independent of the PHP service. Only the paired passkey can authorize the exact decision.
export async function decision(pair, request, id, receipt, origin = endpoint) {
  const raw = Buffer.from(receipt.clientDataJSON, "base64url"),
    client = JSON.parse(raw);
  const auth = Buffer.from(receipt.authenticatorData, "base64url");
  const expected = hash(["agent-inbox/1", id, request.envelope, receipt.answer].join("\n")).toString("base64url");
  if (
    client.type !== "webauthn.get" ||
    client.origin !== origin ||
    client.crossOrigin ||
    client.challenge !== expected ||
    auth.length < 37 ||
    !auth.subarray(0, 32).equals(hash(new URL(origin).hostname)) ||
    (auth[32] & 5) !== 5 ||
    !verify("sha256", Buffer.concat([auth, hash(raw)]), pair.pem, Buffer.from(receipt.signature, "base64url"))
  )
    throw Error("Unverified reply");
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
  return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: answer.behavior } } };
}
