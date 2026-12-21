import type { JWK } from "jose";

export interface Invite {
  id: string;
  agent: string;
  tokenHash: string;
  helper: { sign: JWK; encrypt: JWK };
  expires: number;
}

// WebAuthn signs this binding on the browser. Each end has its own copy of
// the invitation, so the relay cannot substitute a key during pairing.
export function binding({ id, agent, tokenHash, helper }: Invite, browser: JWK) {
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
