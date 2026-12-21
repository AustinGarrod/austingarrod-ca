<?php
declare(strict_types=1);
if (PHP_SAPI !== "cli") {
    exit(1);
}
$root = dirname(__DIR__, 2) . "/public";
require_once $root . "/api/v1/_inbox.php";
if (($argv[1] ?? "") === "generate-vapid") {
    echo json_encode(Minishlink\WebPush\VAPID::createVapidKeys(), JSON_THROW_ON_ERROR) . PHP_EOL;
    exit();
}
if (($argv[1] ?? "") !== "drain") {
    fwrite(STDERR, "Usage: php server/mcp/inbox-worker.php drain|generate-vapid\n");
    exit(1);
}
$c = mcp_runtime_config(accounts_config($root), $root);
$db = accounts_database($c);
inbox_clean($db);
if (mcp_available($c, "agent-inbox")) {
    inbox_deliver($db, $c);
}
