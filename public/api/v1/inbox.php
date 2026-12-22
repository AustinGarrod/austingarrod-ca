<?php
declare(strict_types=1);
if (PHP_VERSION_ID < 80400) {
    http_response_code(503);
    exit();
}
require_once __DIR__ . "/_inbox.php";
require_once __DIR__ . "/_inbox-verify.php";
require_once __DIR__ . "/_inbox-api.php";

accounts_headers();
try {
    $root = dirname(__DIR__, 2);
    $config = accounts_config($root);
    if (!$config || !$config["enabled"]) {
        accounts_fail(503, "unavailable", "Agent Inbox is unavailable.");
    }
    $config = mcp_runtime_config($config, $root);
    if (!mcp_available($config, "agent-inbox")) {
        accounts_fail(503, "unavailable", "Agent Inbox is in private preview.");
    }
    $method = $_SERVER["REQUEST_METHOD"];
    if (!in_array($method, ["GET", "POST"], true)) {
        accounts_fail(405, "invalid_method", "Use GET or POST.");
    }
    if ((int) ($_SERVER["CONTENT_LENGTH"] ?? 0) > 131072) {
        accounts_fail(413, "too_large", "Request too large.");
    }
    $db = accounts_database($config);
    $auth = $_SERVER["HTTP_AUTHORIZATION"] ?? ($_SERVER["REDIRECT_HTTP_AUTHORIZATION"] ?? "");
    if ($auth !== "") {
        accounts_origin($config, false);
        if ($method !== "POST" || !preg_match('/^Bearer ([A-Za-z0-9_-]{43})$/D', $auth, $match)) {
            inbox_invalid();
        }
        $body = accounts_body();
        $response = inbox_helper($db, $config, mcp_hash($match[1]), $body);
        if (isset($response["requestId"])) {
            inbox_deliver($db, $config, $response["id"]);
        } elseif ($body->action === "check" && $response["receipt"] === null) {
            // Native requests can expire before the next scheduled retry. The authenticated
            // helper has just confirmed it owns this pending request. Only retry when due.
            inbox_deliver($db, $config, $body->id);
        }
        accounts_json($response);
        exit();
    }
    accounts_origin($config, $method === "POST");
    $session = accounts_session($db, false, false);
    if (!$session) {
        accounts_fail(401, "login_required", "Sign in to open Agent Inbox.");
    }
    $account = accounts_user($db, $session);
    $user = $account["id"];
    if (!mcp_available($config, "agent-inbox", $user)) {
        accounts_fail(403, "preview", "Agent Inbox is in private preview.");
    }
    if ($method === "POST") {
        accounts_csrf($session);
    }
    $config = inbox_vapid($config, $method === "GET");
    accounts_rate($db, $config, "inbox-browser", $user, 120, 60);
    $body = $method === "POST" ? accounts_body() : null;
    $result = accounts_transaction($db, function () use ($db, $config, $session, $account, $user, $body) {
        accounts_mutating_session($db, $session);
        accounts_lock_user($db, $user);
        if (!$body) {
            return inbox_list($db, $config, $session);
        }
        $body->email = $account["email"];
        return inbox_mutate($db, $config, $session, $body);
    });
    if (($body->action ?? null) === "test-push") {
        $outcomes = inbox_deliver($db, $config, $result["id"]);
        $result["delivery"] = $outcomes[accounts_id($body->id)] ?? "queued";
    }
    accounts_json($result);
} catch (Throwable $e) {
    accounts_error($e);
}
