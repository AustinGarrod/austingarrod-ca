<?php
declare(strict_types=1);

function inbox_list(PDO $db, array $c, array $session): array
{
    $user = $session["user_id"];
    $query = fn($sql) => accounts_query($db, $sql, [$user])->fetchAll();
    $keys = $query("SELECT id,created FROM inbox_keys WHERE user_id=? ORDER BY created");
    $pairs = $query("SELECT id,agent,created FROM inbox_pairs WHERE user_id=? ORDER BY created");
    $devices = accounts_query(
        $db,
        "SELECT id,created,prefs,session_hash=? AS currentSession FROM inbox_devices WHERE user_id=?",
        [$session["token_hash"], $user],
    )->fetchAll();
    $items = [];
    $params = [$user, time(), time() - 30 * 86400];
    $where = "";
    if (isset($_GET["id"])) {
        $where = " AND m.id=?";
        $params[] = accounts_id($_GET["id"]);
    }
    $offset = min(100000, max(0, (int) ($_GET["offset"] ?? 0)));
    $rows = accounts_query(
        $db,
        "SELECT m.*,g.revoked_at,g.expires_at FROM inbox_messages m LEFT JOIN accounts_mcp_grants g ON g.id=m.source_id
        WHERE m.user_id=? AND (m.deadline IS NULL OR (m.deadline>? AND m.state='pending' AND EXISTS(SELECT 1 FROM inbox_pairs p WHERE p.id=m.source_id)))
        AND (m.resolved IS NULL OR m.resolved>?)" .
            $where .
            " ORDER BY (m.state='pending') DESC,m.created DESC,m.id LIMIT 31 OFFSET " .
            $offset,
        $params,
    )->fetchAll();
    foreach (array_slice($rows, 0, 30) as $row) {
        $id = $row["id"];
        $state = $row["state"];
        if (
            $row["kind"] === "question" &&
            $state === "pending" &&
            ($row["revoked_at"] !== null || $row["expires_at"] <= time())
        ) {
            $state = "cancelled";
        }
        $items[] = [
            "id" => $id,
            "agent" => $row["agent"],
            "kind" => $row["kind"],
            "state" => $state,
            "created" => $row["created"],
            "deadline" => $row["deadline"],
            "source" => $row["source_id"],
            "data" => inbox_open($c, $user . $id, $row["payload"]),
            "answer" => $row["receipt"] ? inbox_open($c, "reply" . $user . $id, $row["receipt"])["answer"] : null,
        ];
    }
    return [
        "items" => $items,
        "more" => count($rows) > 30,
        "keys" => $keys,
        "pairs" => $pairs,
        "devices" => $devices,
        "vapid" => $c["inboxVapid"]["publicKey"] ?? null,
        "pushStatus" => $c["inboxPushStatus"] ?? null,
    ];
}

function inbox_mutate(PDO $db, array $c, array $session, stdClass $body): array
{
    $user = $session["user_id"];
    switch ($body->action ?? "") {
        case "register":
        case "add-key":
        case "remove-key":
        case "pair":
        case "reply":
            accounts_rate($db, $c, "inbox-challenge", $user, 30, 60);
            return inbox_challenge($db, $c, $session, $body);
        case "finish":
            return inbox_finish($db, $c, $session, $body);
        case "test-push":
            $device = accounts_id($body->id ?? null);
            if (
                !accounts_query($db, "SELECT 1 FROM inbox_devices WHERE id=? AND user_id=? AND session_hash=?", [
                    $device,
                    $user,
                    $session["token_hash"],
                ])->fetchColumn()
            ) {
                inbox_stale();
            }
            accounts_rate($db, $c, "inbox-test", $user, 3, 60);
            $test = inbox_put($db, $c, $user, accounts_uuid(), "Agent Inbox", "test", [
                "requestId" => accounts_uuid(),
                "project" => "Agent Inbox",
                "task" => "Notification test",
                "message" => "This test was requested from your notification settings.",
            ]);
            accounts_query($db, "INSERT INTO inbox_delivery(device_id,message_id,due) VALUES(?,?,?)", [
                $device,
                $test["id"],
                time(),
            ]);
            return $test;
        case "subscribe":
            return inbox_subscribe($db, $c, $session, $body);
        case "remove-device":
            accounts_query($db, "DELETE FROM inbox_devices WHERE id=? AND user_id=?", [
                accounts_id($body->id ?? null),
                $user,
            ]);
            break;
        case "unpair":
            $id = accounts_id($body->id ?? null);
            accounts_query($db, "DELETE FROM inbox_pairs WHERE id=? AND user_id=?", [$id, $user]);
            accounts_query($db, "DELETE FROM inbox_messages WHERE kind='permission' AND source_id=? AND user_id=?", [
                $id,
                $user,
            ]);
            break;
        case "delete":
            $changed = accounts_query(
                $db,
                "DELETE FROM inbox_messages WHERE id=? AND user_id=? AND state<>'pending'",
                [accounts_id($body->id ?? null), $user],
            );
            if (!$changed->rowCount()) {
                inbox_stale();
            }
            break;
        default:
            inbox_invalid();
    }
    return ["ok" => true];
}

// The helper credential cannot read ordinary messages, answer requests or impersonate a browser.
function inbox_helper(PDO $db, array $c, string $token, stdClass $body): array
{
    $user = accounts_query($db, "SELECT user_id FROM inbox_pairs WHERE token=?", [$token])->fetchColumn();
    if (!$user || !mcp_available($c, "agent-inbox", $user)) {
        accounts_fail(401, "unpaired", "Pair this helper first.");
    }
    accounts_rate($db, $c, "inbox-helper", $user, 180, 60);
    return accounts_transaction($db, function () use ($db, $c, $user, $token, $body) {
        accounts_lock_user($db, $user);
        $pair = accounts_query(
            $db,
            'SELECT p.*,k.pem FROM inbox_pairs p JOIN inbox_keys k ON k.id=p.key_id AND k.user_id=p.user_id
            WHERE p.token=? AND p.user_id=? FOR UPDATE',
            [$token, $user],
        )->fetch();
        if (!$pair) {
            inbox_stale();
        }
        $source = $pair["id"];
        switch ($body->action ?? "") {
            case "paired":
                return [
                    "id" => $source,
                    "browser" => json_decode($pair["browser"]),
                    "pem" => $pair["pem"],
                    "keyId" => $pair["key_id"],
                    "proof" => json_decode($pair["helper"])->proof ?? null,
                ];
            case "permission":
                if (
                    !accounts_fields($body, ["action", "envelope", "requestId", "deadline"]) ||
                    !is_string($body->envelope) ||
                    strlen($body->envelope) > 100000 ||
                    count(explode(".", $body->envelope)) !== 5 ||
                    !is_int($body->deadline) ||
                    $body->deadline <= time() ||
                    $body->deadline > time() + 300
                ) {
                    inbox_invalid();
                }
                return inbox_put(
                    $db,
                    $c,
                    $user,
                    $source,
                    $pair["agent"],
                    "permission",
                    ["requestId" => accounts_id($body->requestId), "envelope" => $body->envelope],
                    $body->deadline,
                );
            case "check":
            case "close":
                $id = accounts_id($body->id ?? null);
                $row = accounts_query(
                    $db,
                    "SELECT receipt FROM inbox_messages WHERE id=? AND user_id=? AND source_id=? AND kind='permission' AND deadline>? FOR UPDATE",
                    [$id, $user, $source, time()],
                )->fetch();
                if (!$row) {
                    inbox_stale();
                }
                if ($body->action === "close") {
                    accounts_query($db, "DELETE FROM inbox_messages WHERE id=?", [$id]);
                    return ["closed" => true];
                }
                return ["receipt" => $row["receipt"] ? inbox_open($c, "reply" . $user . $id, $row["receipt"]) : null];
            default:
                inbox_invalid();
        }
    });
}
