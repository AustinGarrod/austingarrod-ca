import { base64url, type JWK } from "jose";

export interface Invite {
  id: string;
  agent: string;
  tokenHash: string;
  helper: { sign: JWK; encrypt: JWK };
  expires: number;
}

export interface Invitation {
  expires: number;
  secret: string;
  invites: Invite[];
}

export type PairRequest = Omit<Invite, "expires"> & { browser: JWK };
export type Assertion = { pem: string; keyId: string; signature: string };
const agents = ["Codex", "Claude Code"];
const token = /^[A-Za-z0-9_-]{43}$/;
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
const bytes = (s: string) => new TextEncoder().encode(s);

// Keep the QR small enough to scan even with two independent sets of keys.
// Only the fragment carries the secret. Never spread this object into an API request.
export function packInvitation({ expires, secret, invites }: Invitation) {
  return [
    "2",
    expires,
    secret,
    ...invites.flatMap(({ agent, id, tokenHash, helper: { sign, encrypt } }) => [
      agents.indexOf(agent),
      id,
      tokenHash,
      sign.x,
      sign.y,
      encrypt.x,
      encrypt.y,
    ]),
  ].join(".");
}

export function unpackInvitation(text: string): Invitation {
  const [version, time, secret, ...fields] = text.split(".");
  const expires = Number(time);
  const fail = () => new Error("Start a new pairing from the helper.");
  if (
    version !== "2" ||
    !/^\d{13}$/.test(time) ||
    expires <= Date.now() ||
    expires > Date.now() + 330000 ||
    !token.test(secret) ||
    ![7, 14].includes(fields.length)
  )
    throw fail();
  const invites: Invite[] = [];
  const key = (x: string, y: string) => ({ kty: "EC", crv: "P-256", x, y });
  while (fields.length) {
    const [index, id, tokenHash, sx, sy, ex, ey] = fields.splice(0, 7);
    const agent = agents[Number(index)];
    if (
      !/^[01]$/.test(index) ||
      !uuid.test(id) ||
      ![tokenHash, sx, sy, ex, ey].every((field) => token.test(field)) ||
      invites.some((invite) => invite.agent === agent || invite.id === id || invite.tokenHash === tokenHash)
    )
      throw fail();
    invites.push({ agent, id, tokenHash, expires, helper: { sign: key(sx, sy), encrypt: key(ex, ey) } });
  }
  return { expires, secret, invites };
}

// WebAuthn signs this binding on the browser. Each end has its own copy of
// the invitation, so the relay cannot substitute a key during pairing.
export function binding({ id, agent, tokenHash, helper }: Omit<Invite, "expires">, browser: JWK) {
  return [
    "agent-inbox/pair/1",
    id,
    agent,
    tokenHash,
    helper.sign.x,
    helper.sign.y,
    helper.encrypt.x,
    helper.encrypt.y,
    browser.x,
    browser.y,
  ].join("\n");
}

// One passkey assertion covers the ordered set, including both agents when
// selected. Each agent still has its own helper token and browser key pair.
export async function pairingChallenge(pairs: PairRequest[], expires: number, nonce: string) {
  if (!token.test(nonce)) throw new Error("Missing pairing challenge.");
  const text = ["agent-inbox/pair/2", nonce, expires, ...pairs.map((p) => binding(p, p.browser))].join("\n");
  return base64url.encode(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes(text))));
}

// Authenticate the enrolled browser and its actual passkey assertion to the
// helper independently of the relay. The short number is only a visual check
// against accidentally connecting another scanner, never a credential.
export async function pairingConfirmation(
  secret: string,
  challenge: string,
  { pem, keyId, signature }: Assertion,
) {
  const key = await crypto.subtle.importKey(
    "raw",
    new Uint8Array(base64url.decode(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const message = JSON.stringify(["agent-inbox/confirm/2", challenge, pem.trim(), keyId, signature]);
  const seal = base64url.encode(new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes(message))));
  const display = await crypto.subtle.sign("HMAC", key, bytes("agent-inbox/display/2\n" + seal));
  const number = (new DataView(display).getUint32(0) % 1000000).toString().padStart(6, "0");
  return { seal, number: number.slice(0, 3) + " " + number.slice(3) };
}
