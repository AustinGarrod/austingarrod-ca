<?php
declare(strict_types=1);

use lbuchs\WebAuthn\WebAuthn;
use lbuchs\WebAuthn\WebAuthnException;

function inbox_active(PDO $db, array $c, string $user, string $id): array
{
    $row = accounts_query($db, "SELECT * FROM inbox_messages WHERE id=? AND user_id=? AND state='pending' FOR UPDATE", [
        $id,
        $user,
    ])->fetch();
    if (!$row) {
        inbox_stale();
    }
    if ($row["kind"] === "permission") {
        if ($row["deadline"] <= time()) {
            inbox_stale();
        }
        $row["key"] = accounts_query($db, "SELECT key_id FROM inbox_pairs WHERE user_id=? AND id=?", [
            $user,
            $row["source_id"],
        ])->fetchColumn();
        if (!$row["key"]) {
            inbox_stale();
        }
    } elseif (!mcp_live($c, mcp_grant($db, $row["source_id"], true))) {
        inbox_stale();
    }
    return $row;
}

function inbox_pair_binding(mixed $pair): string
{
    if (
        !accounts_fields($pair, ["id", "agent", "helper", "browser", "tokenHash"]) ||
        !in_array($pair->agent, ["Codex", "Claude Code"], true) ||
        !mcp_is_secret($pair->tokenHash) ||
        strlen(accounts_encode($pair)) > 4096 ||
        !accounts_fields($pair->helper, ["encrypt", "sign"]) ||
        accounts_id($pair->id) !== $pair->id
    ) {
        inbox_invalid();
    }
    $fields = ["agent-inbox/pair/1", $pair->id, $pair->agent, $pair->tokenHash];
    foreach ([$pair->helper->sign, $pair->helper->encrypt, $pair->browser] as $key) {
        if (
            !accounts_fields($key, ["kty", "crv", "x", "y"]) ||
            $key->kty !== "EC" ||
            $key->crv !== "P-256" ||
            !mcp_is_secret($key->x) ||
            !mcp_is_secret($key->y)
        ) {
            inbox_invalid();
        }
        $fields[] = $key->x;
        $fields[] = $key->y;
    }
    return implode("\n", $fields);
}

function inbox_challenge(PDO $db, array $c, array $session, stdClass $body): array
{
    $user = $session["user_id"];
    $keys = accounts_query($db, "SELECT id FROM inbox_keys WHERE user_id=?", [$user])->fetchAll(PDO::FETCH_COLUMN);
    $intent = ["action" => $body->action];
    $challenge = mcp_secret();
    $rp = parse_url($c["allowedOrigin"], PHP_URL_HOST);
    switch ($body->action) {
        case "register":
            if (count($keys) >= 8) {
                inbox_invalid();
            }
            if ($keys && empty($body->permit)) {
                accounts_fail(403, "verify", "Verify an existing passkey first.");
            }
            if ($keys) {
                $permit = inbox_take($db, $c, $session, accounts_id($body->permit));
                if ($permit["action"] !== "permit") {
                    inbox_stale();
                }
            }
            break;
        case "add-key":
        case "remove-key":
            if ($body->action === "remove-key") {
                if (!in_array($body->id ?? null, $keys, true)) {
                    inbox_stale();
                }
                $intent["id"] = $body->id;
            }
            break;
        case "pair":
            // Installed v1 helpers still use the original one-agent challenge.
            $pair = $body->pair ?? null;
            $challenge = inbox_b64(mcp_hash(inbox_pair_binding($pair)));
            $intent["pair"] = $pair;
            break;
        case "pair-set":
            $pairs = $body->pairs ?? null;
            $expires = $body->expires ?? null;
            if (
                !is_array($pairs) ||
                !array_is_list($pairs) ||
                !in_array(count($pairs), [1, 2], true) ||
                !is_int($expires) ||
                $expires <= time() * 1000 ||
                $expires > (time() + 330) * 1000
            ) {
                inbox_invalid();
            }
            $bindings = array_map("inbox_pair_binding", $pairs);
            foreach (["agent", "id", "tokenHash"] as $field) {
                if (count(array_unique(array_column($pairs, $field))) !== count($pairs)) {
                    inbox_invalid();
                }
            }
            foreach ($pairs as $pair) {
                if (
                    accounts_query($db, "SELECT 1 FROM inbox_pairs WHERE id=? OR token=?", [
                        $pair->id,
                        inbox_decode($pair->tokenHash),
                    ])->fetchColumn()
                ) {
                    inbox_stale();
                }
            }
            $intent += ["pairs" => $pairs, "expires" => $expires, "nonce" => $challenge];
            $challenge = inbox_b64(mcp_hash(implode("\n", ["agent-inbox/pair/2", $challenge, $expires, ...$bindings])));
            break;
        case "reply":
            $id = accounts_id($body->id ?? null);
            $row = inbox_active($db, $c, $user, $id);
            $data = inbox_open($c, $user . $id, $row["payload"]);
            $answer = $body->answer ?? null;
            if (!is_string($answer) || trim($answer) === "") {
                inbox_invalid();
            }
            if ($row["kind"] === "permission") {
                if (strlen($answer) > 4096 || count(explode(".", $answer)) !== 5) {
                    inbox_invalid();
                }
                $keys = [$row["key"]];
                // A signed assertion commits to the exact encrypted prompt and encrypted decision.
                $challenge = inbox_b64(mcp_hash("agent-inbox/1\n" . $id . "\n" . $data["envelope"] . "\n" . $answer));
            } else {
                $options = match ($data["mode"]) {
                    "choice" => $data["choices"],
                    "yes-no" => ["Yes", "No"],
                    "approval" => ["Approve", "Reject"],
                    "text" => null,
                };
                if (mb_strlen($answer) > 1000 || ($options !== null && !in_array($answer, $options, true))) {
                    inbox_invalid();
                }
                $challenge = inbox_b64(accounts_hash([$challenge, $user, $row["source_id"], $id, $data, $answer]));
            }
            $intent += ["id" => $id, "answer" => $answer, "digest" => hash("sha256", $row["payload"])];
            break;
        default:
            inbox_invalid();
    }
    if (!$keys && $body->action !== "register") {
        accounts_fail(403, "no_key", "Add a passkey in Settings before replying.");
    }
    $challengeId = accounts_uuid();
    accounts_query(
        $db,
        "INSERT INTO inbox_challenges(id,user_id,session_hash,challenge,intent,expires) VALUES(?,?,?,?,?,?)",
        [
            $challengeId,
            $user,
            $session["token_hash"],
            $challenge,
            inbox_seal($c, "intent" . $user . $challengeId, $intent),
            time() + 120,
        ],
    );
    $list = array_map(fn($id) => ["type" => "public-key", "id" => $id], $keys);
    $options = ["challenge" => $challenge, "timeout" => 90000];
    if ($body->action === "register") {
        $options += [
            "rp" => ["id" => $rp, "name" => "Agent Inbox"],
            "user" => ["id" => inbox_b64($user), "name" => $body->email, "displayName" => $body->email],
            "pubKeyCredParams" => [["type" => "public-key", "alg" => -7], ["type" => "public-key", "alg" => -257]],
            "authenticatorSelection" => ["residentKey" => "preferred", "userVerification" => "required"],
            "attestation" => "none",
            "excludeCredentials" => $list,
        ];
    } else {
        $options += ["rpId" => $rp, "userVerification" => "required", "allowCredentials" => $list];
    }
    return ["challengeId" => $challengeId, "options" => $options] +
        (isset($intent["nonce"]) ? ["nonce" => $intent["nonce"]] : []);
}

function inbox_take(PDO $db, array $c, array $session, string $id): array
{
    $user = $session["user_id"];
    $row = accounts_query(
        $db,
        "SELECT * FROM inbox_challenges WHERE id=? AND user_id=? AND session_hash=? AND expires>? FOR UPDATE",
        [$id, $user, $session["token_hash"], time()],
    )->fetch();
    if (!$row) {
        inbox_stale();
    }
    accounts_query($db, "DELETE FROM inbox_challenges WHERE id=?", [$id]);
    return inbox_open($c, "intent" . $user . $id, $row["intent"]) + ["challenge" => $row["challenge"]];
}

function inbox_save_pair(PDO $db, string $user, string $keyId, array $pair, array $proof): void
{
    $pair["helper"]["proof"] = $proof;
    accounts_query(
        $db,
        "INSERT INTO inbox_pairs(id,user_id,key_id,token,agent,helper,browser,created) VALUES(?,?,?,?,?,?,?,?)",
        [
            $pair["id"],
            $user,
            $keyId,
            inbox_decode($pair["tokenHash"]),
            $pair["agent"],
            accounts_encode($pair["helper"]),
            accounts_encode($pair["browser"]),
            time(),
        ],
    );
}

// Until both devices confirm, only an expiring, session-bound challenge exists.
// An abandoned scan never leaves an active helper or a pair in Settings.
function inbox_stage_pair(PDO $db, array $c, array $session, array $pending): void
{
    $first = $pending["pairs"][0];
    $user = $session["user_id"];
    $id = $first["id"];
    if (
        $pending["expires"] <= time() * 1000 ||
        accounts_query($db, "SELECT 1 FROM inbox_challenges WHERE id=?", [$id])->fetchColumn()
    ) {
        inbox_stale();
    }
    accounts_query(
        $db,
        "INSERT INTO inbox_challenges(id,user_id,session_hash,challenge,intent,expires) VALUES(?,?,?,?,?,?)",
        [
            $id,
            $user,
            $session["token_hash"],
            $first["tokenHash"],
            inbox_seal($c, "intent" . $user . $id, $pending),
            intdiv($pending["expires"], 1000),
        ],
    );
}

function inbox_finish(PDO $db, array $c, array $session, stdClass $body): array
{
    $user = $session["user_id"];
    $intent = inbox_take($db, $c, $session, accounts_id($body->challengeId ?? null));
    $challenge = inbox_decode($intent["challenge"]);
    $credential = $body->credential ?? null;
    $response = $credential->response ?? null;
    $client = inbox_decode($response->clientDataJSON ?? null);
    $meta = json_decode($client);
    if (
        ($meta->origin ?? "") !== $c["allowedOrigin"] ||
        ($meta->crossOrigin ?? false) !== false ||
        ($credential->type ?? "") !== "public-key" ||
        ($meta->challenge ?? "") !== $intent["challenge"]
    ) {
        inbox_invalid();
    }
    $keyId = $credential->id ?? "";
    if (!is_string($keyId) || strlen($keyId) > 1024) {
        inbox_invalid();
    }
    $auth = new WebAuthn("Agent Inbox", parse_url($c["allowedOrigin"], PHP_URL_HOST), ["none"], true);
    try {
        if ($intent["action"] === "register") {
            $record = $auth->processCreate(
                $client,
                inbox_decode($response->attestationObject ?? null),
                $challenge,
                true,
                true,
            );
            if (inbox_b64($record->credentialId) !== $keyId) {
                inbox_invalid();
            }
            accounts_query($db, "INSERT INTO inbox_keys(id,user_id,pem,counter,created) VALUES(?,?,?,?,?)", [
                $keyId,
                $user,
                $record->credentialPublicKey,
                $record->signatureCounter ?? 0,
                time(),
            ]);
            accounts_query($db, "DELETE FROM inbox_challenges WHERE user_id=?", [$user]);
            return ["registered" => true];
        }
        $key = accounts_query($db, "SELECT * FROM inbox_keys WHERE user_id=? AND id=? FOR UPDATE", [
            $user,
            $keyId,
        ])->fetch();
        if (!$key) {
            inbox_stale();
        }
        $auth->processGet(
            $client,
            inbox_decode($response->authenticatorData ?? null),
            inbox_decode($response->signature ?? null),
            $key["pem"],
            $challenge,
            (int) $key["counter"],
            true,
            true,
        );
        accounts_query($db, "UPDATE inbox_keys SET counter=? WHERE id=?", [$auth->getSignatureCounter() ?? 0, $keyId]);
    } catch (WebAuthnException) {
        accounts_fail(403, "verification_failed", "Passkey verification failed. Try again.");
    }
    switch ($intent["action"]) {
        case "add-key":
            $permit = accounts_uuid();
            accounts_query(
                $db,
                "INSERT INTO inbox_challenges(id,user_id,session_hash,challenge,intent,expires) VALUES(?,?,?,?,?,?)",
                [
                    $permit,
                    $user,
                    $session["token_hash"],
                    mcp_secret(),
                    inbox_seal($c, "intent" . $user . $permit, ["action" => "permit"]),
                    time() + 120,
                ],
            );
            return ["permit" => $permit];
        case "remove-key":
            accounts_query($db, "DELETE FROM inbox_keys WHERE id=? AND user_id=?", [$intent["id"], $user]);
            accounts_query($db, "DELETE FROM inbox_challenges WHERE user_id=?", [$user]);
            return ["removed" => true];
        case "pair":
        case "pair-set":
            $proof = [
                "clientDataJSON" => $response->clientDataJSON,
                "authenticatorData" => $response->authenticatorData,
                "signature" => $response->signature,
            ];
            if ($intent["action"] === "pair") {
                inbox_save_pair($db, $user, $keyId, $intent["pair"], $proof);
            } else {
                inbox_stage_pair($db, $c, $session, [
                    "action" => "pair-proof",
                    "pairs" => $intent["pairs"],
                    "expires" => $intent["expires"],
                    "keyId" => $keyId,
                    "proof" => $proof + ["nonce" => $intent["nonce"]],
                ]);
            }
            return ["pem" => $key["pem"], "keyId" => $keyId];
        case "reply":
            $id = $intent["id"];
            $row = inbox_active($db, $c, $user, $id);
            if (!hash_equals($intent["digest"], hash("sha256", $row["payload"]))) {
                inbox_stale();
            }
            $native = $row["kind"] === "permission";
            if ($native && $row["key"] !== $keyId) {
                inbox_stale();
            }
            $receipt = $native
                ? [
                    "answer" => $intent["answer"],
                    "clientDataJSON" => $response->clientDataJSON,
                    "authenticatorData" => $response->authenticatorData,
                    "signature" => $response->signature,
                ]
                : [
                    "verified" => true,
                    "method" => "passkey",
                    "questionId" => $id,
                    "connectionId" => $row["source_id"],
                    "question" => inbox_open($c, $user . $id, $row["payload"]),
                    "answer" => $intent["answer"],
                    "verifiedAt" => gmdate(DATE_ATOM),
                ];
            accounts_query(
                $db,
                "UPDATE inbox_messages SET state='answered',resolved=?,payload=?,receipt=? WHERE id=?",
                [time(), $native ? "" : $row["payload"], inbox_seal($c, "reply" . $user . $id, $receipt), $id],
            );
            return ["answered" => true];
        default:
            inbox_invalid();
    }
}
