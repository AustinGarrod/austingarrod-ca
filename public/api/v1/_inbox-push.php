<?php
declare(strict_types=1);

use Minishlink\WebPush\Subscription;
use Minishlink\WebPush\WebPush;

const INBOX_EVENTS = ["question", "permission", "complete", "blocked", "progress"];

// Keep the pilot key with the private account configuration, outside dist.
function inbox_vapid(array $c, bool $create = false, ?string $root = null): array
{
    if (isset($c["inboxVapid"])) {
        return $c;
    }
    $root ??= dirname(__DIR__, 2);
    // LiteSpeed may omit HOME for web requests while cron provides it.
    $dir = dirname(accounts_config_path($root));
    $path = $dir . "/agent-inbox-vapid.json";
    if (!accounts_private_path($dir, $root) || is_link($path) || (!$create && !is_file($path))) {
        $c["inboxPushStatus"] = "storage";
        return $c;
    }
    $fp = @fopen($path, $create ? "c+" : "r");
    if (!$fp) {
        $c["inboxPushStatus"] = "storage";
        return $c;
    }
    try {
        if (!flock($fp, $create ? LOCK_EX : LOCK_SH)) {
            $c["inboxPushStatus"] = "busy";
            return $c;
        }
        $raw = fread($fp, 4096);
        if ($raw === "" && $create) {
            chmod($path, 0600);
            $raw = accounts_encode(
                \Minishlink\WebPush\VAPID::createVapidKeys() + ["subject" => $c["allowedOrigin"] . "/contact/"],
            );
            if (fwrite($fp, $raw) !== strlen($raw) || !fflush($fp)) {
                throw new RuntimeException();
            }
        }
        $keys = json_decode($raw, true);
        if (isset($keys["publicKey"], $keys["privateKey"], $keys["subject"])) {
            $c["inboxVapid"] = $keys;
        } else {
            $c["inboxPushStatus"] = "keys";
        }
    } catch (Throwable) {
        $c["inboxPushStatus"] = "setup";
        error_log("Inbox VAPID key unavailable.");
    } finally {
        fclose($fp);
    }
    return $c;
}

function inbox_subscribe(PDO $db, array $c, array $session, stdClass $body): array
{
    $sub = $body->subscription ?? null;
    $prefs = $body->events ?? null;
    $url = $sub->endpoint ?? null;
    // Never allow a client-provided URL to direct a request to arbitrary hosts.
    if (
        empty($c["inboxVapid"]["publicKey"]) ||
        !is_string($url) ||
        strlen($url) > 2048 ||
        !preg_match(
            '~^https://(?:fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)/[a-zA-Z0-9_:/?&%=.+-]+$~D',
            $url,
        ) ||
        strlen(inbox_decode($sub->keys->auth ?? null)) !== 16 ||
        strlen(inbox_decode($sub->keys->p256dh ?? null)) !== 65 ||
        !is_array($prefs) ||
        array_filter($prefs, fn($v) => !in_array($v, INBOX_EVENTS, true))
    ) {
        inbox_invalid();
    }
    $user = $session["user_id"];
    $hash = mcp_hash($url);
    $old = accounts_query($db, "SELECT user_id FROM inbox_devices WHERE endpoint=? FOR UPDATE", [
        $hash,
    ])->fetchColumn();
    if ($old && $old !== $user) {
        accounts_fail(409, "switch_device", "Reset notifications in this browser before switching accounts.");
    }
    accounts_query($db, "DELETE FROM inbox_devices WHERE endpoint=? AND user_id=?", [$hash, $user]);
    if (accounts_query($db, "SELECT COUNT(*) FROM inbox_devices WHERE user_id=?", [$user])->fetchColumn() >= 8) {
        inbox_invalid();
    }
    $id = accounts_uuid();
    accounts_query(
        $db,
        "INSERT INTO inbox_devices(id,user_id,session_hash,endpoint,subscription,prefs,created) VALUES(?,?,?,?,?,?,?)",
        [
            $id,
            $user,
            $session["token_hash"],
            $hash,
            inbox_seal($c, "push" . $user . $id, [
                "endpoint" => $url,
                "keys" => $sub->keys,
                "contentEncoding" => "aes128gcm",
            ]),
            accounts_encode($prefs),
            time(),
        ],
    );
    return ["id" => $id];
}

// Only a single-message caller can use these per-device outcomes. Acceptance
// by a push service does not tell us whether a browser displayed the alert.
function inbox_deliver(PDO $db, array $c, ?string $id = null, ?Psr\Http\Client\ClientInterface $client = null): array
{
    $c = inbox_vapid($c);
    if (empty($c["inboxVapid"])) {
        return [];
    }
    $outcomes = [];
    $stop = microtime(true) + ($id ? 6 : 18);
    try {
        $rows = accounts_query(
            $db,
            "SELECT d.*,m.agent,m.kind,m.deadline,b.subscription,b.user_id FROM inbox_delivery d
            JOIN inbox_messages m ON m.id=d.message_id JOIN inbox_devices b ON b.id=d.device_id AND b.user_id=m.user_id
            JOIN accounts_sessions s ON s.token_hash=b.session_hash AND s.user_id=b.user_id
            WHERE d.due<=? AND s.seen_at>? AND s.created_at>? AND m.state IN ('pending','sent')
            AND (m.deadline IS NULL OR m.deadline>?)" .
                ($id ? " AND m.id=?" : "") .
                " ORDER BY d.due LIMIT 20",
            [time(), time() - 30 * 86400, time() - 90 * 86400, time(), ...$id ? [$id] : []],
        )->fetchAll();
        foreach ($rows as $row) {
            if (microtime(true) >= $stop) {
                break;
            }
            if (!mcp_available($c, "agent-inbox", $row["user_id"])) {
                continue;
            }
            $ids = [$row["device_id"], $row["message_id"]];
            $attempt = (int) $row["attempts"];
            if (
                !accounts_query(
                    $db,
                    "UPDATE inbox_delivery SET attempts=attempts+1,due=? WHERE device_id=? AND message_id=? AND attempts=?",
                    [time() + min(1800, 30 * 2 ** $attempt), ...$ids, $attempt],
                )->rowCount()
            ) {
                continue;
            }
            $done = false;
            try {
                $push = new WebPush(
                    ["VAPID" => $c["inboxVapid"]],
                    [],
                    $client ?? new GuzzleHttp\Client(["timeout" => 3, "allow_redirects" => false]),
                );
                $sub = inbox_open($c, "push" . $row["user_id"] . $ids[0], $row["subscription"]);
                $report = $push->sendOneNotification(
                    Subscription::create($sub),
                    accounts_encode(["agent" => $row["agent"], "event" => $row["kind"], "id" => $ids[1]]),
                    ["TTL" => $row["deadline"] ? max(0, (int) $row["deadline"] - time()) : 3600],
                );
                if ($report->isSubscriptionExpired()) {
                    accounts_query($db, "DELETE FROM inbox_devices WHERE id=?", [$ids[0]]);
                    $outcomes[$ids[0]] = "expired";
                }
                $done = $report->isSuccess();
                if ($done) {
                    $outcomes[$ids[0]] = "accepted";
                }
            } catch (Throwable) {
                error_log("Inbox push attempt failed.");
            }
            if ($done || $attempt >= 5) {
                accounts_query($db, "DELETE FROM inbox_delivery WHERE device_id=? AND message_id=?", $ids);
            }
            $outcomes[$ids[0]] ??= $attempt >= 5 ? "failed" : "retry";
        }
    } catch (Throwable) {
        error_log("Inbox push queue unavailable.");
    }
    return $outcomes;
}

function inbox_clean(PDO $db): void
{
    accounts_query($db, "DELETE FROM inbox_challenges WHERE expires<=?", [time()]);
    accounts_query($db, "DELETE FROM inbox_messages WHERE deadline<=? OR resolved<=?", [time(), time() - 30 * 86400]);
    accounts_query(
        $db,
        "DELETE d FROM inbox_devices d LEFT JOIN accounts_sessions s ON d.session_hash=s.token_hash WHERE s.token_hash IS NULL OR s.seen_at<? OR s.created_at<?",
        [time() - 30 * 86400, time() - 90 * 86400],
    );
    accounts_query(
        $db,
        "DELETE m FROM inbox_messages m LEFT JOIN inbox_pairs p ON p.id=m.source_id WHERE m.kind='permission' AND p.id IS NULL",
    );
    accounts_query(
        $db,
        "UPDATE inbox_messages m LEFT JOIN accounts_mcp_grants g ON g.id=m.source_id AND g.user_id=m.user_id
        SET m.state='cancelled',m.resolved=? WHERE m.kind='question' AND m.state='pending'
        AND (g.id IS NULL OR g.revoked_at IS NOT NULL OR g.expires_at<=?)",
        [time(), time()],
    );
    accounts_query(
        $db,
        "DELETE d FROM inbox_delivery d JOIN inbox_messages m ON m.id=d.message_id WHERE m.state NOT IN ('pending','sent') OR m.created<?",
        [time() - 86400],
    );
}
