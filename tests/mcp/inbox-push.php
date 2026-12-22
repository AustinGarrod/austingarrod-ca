<?php
declare(strict_types=1);
require_once dirname(__DIR__, 2) . "/public/api/v1/_inbox.php";
require_once dirname(__DIR__, 2) . "/public/api/v1/_inbox-api.php";
$c = accounts_config(dirname(__DIR__, 2) . "/public");
if (
    PHP_SAPI !== "cli" ||
    !str_starts_with($c["dsn"], "mysql:host=127.0.0.1;") ||
    !preg_match('/;dbname=accounts_test_mcp_[a-f0-9]+$/D', $c["dsn"]) ||
    !str_starts_with($c["allowedOrigin"], "http://127.0.0.1:")
) {
    exit(1);
}
function expect_push(bool $ok, string $label): void
{
    if (!$ok) {
        throw new RuntimeException($label);
    }
}
$db = accounts_database($c);
$configFile = getenv("ACCOUNTS_CONFIG");
$home = getenv("HOME");
$profile = getenv("USERPROFILE");
$testHome = dirname($configFile) . "/host";
$root = $testHome . "/public_html";
mkdir($root, 0700, true);
mkdir($testHome . "/private", 0700);
try {
    // Model the same account under a web SAPI without a home variable and
    // the scheduled worker with a home directory. Neither may rotate the key.
    putenv("ACCOUNTS_CONFIG");
    putenv("HOME");
    putenv("USERPROFILE");
    expect_push(accounts_config_path($root) === $testHome . "/private/accounts.php", "web configuration path");
    $web = inbox_vapid($c, true, $root);
    expect_push(!empty($web["inboxVapid"]["publicKey"]), "web key without home environment");
    putenv("HOME=" . $testHome);
    $cron = inbox_vapid($c, false, $root);
    expect_push($web["inboxVapid"] === $cron["inboxVapid"], "worker sees the web key");
    putenv("ACCOUNTS_CONFIG=" . $root . "/accounts.php");
    $denied = inbox_vapid($c, true, $root);
    expect_push(!isset($denied["inboxVapid"]) && !is_file($root . "/agent-inbox-vapid.json"), "no webroot key");
} finally {
    putenv("ACCOUNTS_CONFIG=" . $configFile);
    putenv($home === false ? "HOME" : "HOME=" . $home);
    putenv($profile === false ? "USERPROFILE" : "USERPROFILE=" . $profile);
}
$c = inbox_vapid($c, true);
expect_push(strlen($c["inboxVapid"]["publicKey"] ?? "") === 87, "VAPID bootstrap");
$user = $db->query("SELECT user_id,token_hash FROM accounts_sessions WHERE user_id IS NOT NULL LIMIT 1")->fetch();
$source = accounts_uuid();
$keys = Minishlink\WebPush\VAPID::createVapidKeys();
$device = inbox_subscribe(
    $db,
    $c,
    $user,
    (object) [
        "events" => ["complete"],
        "subscription" => (object) [
            "endpoint" => "https://fcm.googleapis.com/fcm/send/test-only",
            "keys" => (object) ["auth" => inbox_b64(random_bytes(16)), "p256dh" => $keys["publicKey"]],
        ],
    ],
);
$u = $user["user_id"];
$message = inbox_put($db, $c, $u, $source, "Codex", "complete", [
    "requestId" => accounts_uuid(),
    "message" => "private-text",
]);
$id = $message["id"];
expect_push(
    !str_contains(
        accounts_query($db, "SELECT payload FROM inbox_messages WHERE id=?", [$id])->fetchColumn(),
        "private-text",
    ),
    "encryption",
);
$client = new class implements Psr\Http\Client\ClientInterface {
    public array $responses = [503, 201, 410];
    public function sendRequest(Psr\Http\Message\RequestInterface $request): Psr\Http\Message\ResponseInterface
    {
        expect_push(str_starts_with($request->getHeaderLine("Authorization"), "vapid "), "VAPID authentication");
        expect_push($request->getHeaderLine("Content-Encoding") === "aes128gcm", "payload encoding");
        expect_push(!str_contains((string) $request->getBody(), "Codex"), "encrypted event");
        return new GuzzleHttp\Psr7\Response(array_shift($this->responses));
    }
};
expect_push(inbox_deliver($db, $c, $id, $client) === [$device["id"] => "retry"], "temporary delivery failure");
expect_push(count($client->responses) === 2, "first send");
expect_push(
    (int) accounts_query($db, "SELECT attempts FROM inbox_delivery WHERE message_id=?", [$id])->fetchColumn() === 1,
    "retry",
);
accounts_query($db, "UPDATE inbox_delivery SET due=0 WHERE message_id=?", [$id]);
expect_push(inbox_deliver($db, $c, $id, $client) === [$device["id"] => "accepted"], "vendor acceptance");
expect_push(
    !accounts_query($db, "SELECT 1 FROM inbox_delivery WHERE message_id=?", [$id])->fetchColumn(),
    "accepted",
);
$test = (object) ["action" => "test-push", "id" => $device["id"]];
try {
    inbox_mutate($db, $c, array_replace($user, ["token_hash" => random_bytes(32)]), $test);
    throw new RuntimeException("Another session could trigger a push test.");
} catch (AccountsError $e) {
    expect_push($e->status === 409, "test must target the current session");
}
$new = inbox_mutate($db, $c, $user, $test);
expect_push(inbox_deliver($db, $c, $new["id"], $client) === [$device["id"] => "expired"], "expired device");
expect_push(
    !$client->responses &&
        !accounts_query($db, "SELECT 1 FROM inbox_devices WHERE id=?", [$device["id"]])->fetchColumn(),
    "expired subscription",
);
accounts_query($db, "UPDATE inbox_messages SET resolved=0 WHERE id=?", [$id]);
$orphan = inbox_put($db, $c, $u, accounts_uuid(), "Codex", "question", ["requestId" => accounts_uuid()]);
inbox_clean($db);
expect_push(!accounts_query($db, "SELECT 1 FROM inbox_messages WHERE id=?", [$id])->fetchColumn(), "retention");
expect_push(
    accounts_query($db, "SELECT state FROM inbox_messages WHERE id=?", [$orphan["id"]])->fetchColumn() === "cancelled",
    "questions with deleted grants expire",
);
