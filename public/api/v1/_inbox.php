<?php
declare(strict_types=1);

require_once __DIR__ . "/_mcp-auth.php";
require_once __DIR__ . "/_mcp-vendor/autoload.php";
require_once __DIR__ . "/_inbox-push.php";

use Mcp\Schema\Tool;
use Mcp\Schema\ToolAnnotations;

function inbox_b64(string $data): string
{
    return rtrim(strtr(base64_encode($data), "+/", "-_"), "=");
}

function inbox_decode(mixed $str): string
{
    if (
        !is_string($str) ||
        $str === "" ||
        !preg_match('/^[a-zA-Z0-9_-]+$/D', $str) ||
        ($raw = base64_decode(strtr($str, "-_", "+/"), true)) === false ||
        inbox_b64($raw) !== $str
    ) {
        inbox_invalid();
    }
    return $raw;
}

function inbox_invalid(): never
{
    accounts_fail(422, "invalid_request", "Check the request and try again.");
}

function inbox_stale(): never
{
    accounts_fail(409, "unavailable", "This request is no longer available. Refresh the inbox.");
}

// Bind encrypted records to their purpose, owner and immutable row ID.
function inbox_seal(array $config, string $context, mixed $value): string
{
    $iv = random_bytes(12);
    $key = hash_hkdf("sha256", $config["secret"], 32, "agent-inbox/v1");
    $data = openssl_encrypt(accounts_encode($value), "aes-256-gcm", $key, OPENSSL_RAW_DATA, $iv, $tag, $context);
    if ($data === false) {
        throw new RuntimeException();
    }
    return base64_encode($iv . $tag . $data);
}

function inbox_open(array $config, string $context, string $value): array
{
    $data = base64_decode($value, true);
    $key = hash_hkdf("sha256", $config["secret"], 32, "agent-inbox/v1");
    $raw = openssl_decrypt(
        substr($data, 28),
        "aes-256-gcm",
        $key,
        OPENSSL_RAW_DATA,
        substr($data, 0, 12),
        substr($data, 12, 16),
        $context,
    );
    if ($raw === false) {
        throw new RuntimeException();
    }
    return json_decode($raw, true, 64, JSON_THROW_ON_ERROR);
}

function inbox_tools(): array
{
    $text = fn($n) => ["type" => "string", "minLength" => 1, "maxLength" => $n];
    $common = ["requestId" => $text(100), "project" => $text(100), "task" => $text(160), "message" => $text(4000)];
    $ref = ["id" => $text(36), "requestId" => $text(100)];
    $defs = [
        "notify" => [
            "Send a task update",
            "Send a concise, non-sensitive update. Use a unique requestId and reuse it only for retries.",
            $common + ["event" => ["type" => "string", "enum" => ["complete", "progress", "blocked"]]],
            [...array_keys($common), "event"],
        ],
        "ask" => [
            "Ask the account owner",
            "Ask one exact question. Keep the returned id and requestId together. Never include credentials.",
            $common + [
                "mode" => ["type" => "string", "enum" => ["yes-no", "choice", "text", "approval"]],
                "choices" => [
                    "type" => "array",
                    "items" => $text(150),
                    "minItems" => 2,
                    "maxItems" => 8,
                    "uniqueItems" => true,
                ],
            ],
            [...array_keys($common), "mode"],
        ],
        "get_reply" => [
            "Check a reply",
            "Read this connection’s verified answer to this exact request.",
            $ref,
            array_keys($ref),
        ],
        "wait_for_reply" => [
            "Wait for a reply",
            "Wait up to 10 seconds. Pending is never consent. Repeat while waiting.",
            $ref,
            array_keys($ref),
        ],
        "cancel_question" => [
            "Cancel a question",
            "Withdraw an obsolete question. This cannot undo an answer.",
            $ref,
            array_keys($ref),
        ],
    ];
    $tools = [];
    foreach ($defs as $name => [$title, $description, $properties, $required]) {
        $tools[$name] = new Tool(
            $name,
            $title,
            [
                "type" => "object",
                "properties" => (object) $properties,
                "required" => $required,
                "additionalProperties" => false,
            ],
            $description,
            new ToolAnnotations(
                title: $title,
                readOnlyHint: in_array($name, ["get_reply", "wait_for_reply"], true),
                destructiveHint: $name === "cancel_question",
                idempotentHint: true,
                openWorldHint: true,
            ),
        );
    }
    return $tools;
}

function inbox_skill_request(): bool
{
    if ($_SERVER["REQUEST_METHOD"] !== "POST") {
        return false;
    }
    $raw = file_get_contents("php://input", false, null, 0, 65537);
    if (strlen($raw) > 65536) {
        accounts_fail(413, "too_large", "Request too large.");
    }
    $rpc = json_decode($raw);
    $method = $rpc->method ?? "";
    if (
        !isset($rpc->id) ||
        (!is_string($rpc->id) && !is_int($rpc->id)) ||
        ($rpc->jsonrpc ?? "") !== "2.0" ||
        !in_array($method, ["skills/list", "skills/get"], true)
    ) {
        return false;
    }
    $uri = "skill://agent-inbox/SKILL.md";
    $content = file_get_contents(__DIR__ . "/_mcp-data/agent-inbox.md");
    if (!$content || !preg_match('/^description: (.+)$/m', $content, $m)) {
        throw new RuntimeException();
    }
    $skill = [
        "uri" => $uri,
        "frontmatter" => ["name" => "agent-inbox", "description" => trim($m[1])],
        "resources" => [
            ["uri" => $uri, "digest" => "sha256:" . hash("sha256", $content), "size" => strlen($content)],
        ],
    ];
    $result = $method === "skills/list" ? ["skills" => [$skill]] : ["skill" => $skill];
    $invalid = ($method === "skills/get" && ($rpc->params->uri ?? "") !== $uri) || isset($rpc->params->cursor);
    accounts_json(
        ["jsonrpc" => "2.0", "id" => $rpc->id] +
            ($invalid
                ? ["error" => ["code" => -32602, "message" => "Unknown skill or cursor"]]
                : ["result" => ["resultType" => "complete", "ttlMs" => 0, "cacheScope" => "private"] + $result]),
    );
    return true;
}

function inbox_put(
    PDO $db,
    array $c,
    string $user,
    string $source,
    string $agent,
    string $kind,
    array $data,
    ?int $deadline = null,
): array {
    $dedup = hash_hmac("sha256", $data["requestId"], $c["secret"], true);
    $row = accounts_query(
        $db,
        "SELECT * FROM inbox_messages WHERE source_id=? AND user_id=? AND dedup=? FOR UPDATE",
        [$source, $user, $dedup],
    )->fetch();
    if ($row) {
        if (
            !$row["payload"] ||
            inbox_open($c, $user . $row["id"], $row["payload"]) !== $data ||
            $row["kind"] !== $kind
        ) {
            inbox_stale();
        }
        return ["id" => $row["id"], "requestId" => $data["requestId"], "state" => $row["state"]];
    }
    accounts_rate($db, $c, "inbox-create", $user, 30, 60);
    accounts_rate($db, $c, "inbox-daily", $user, 500, 86400);
    $id = accounts_uuid();
    $pending = in_array($kind, ["question", "permission"], true);
    $state = $pending ? "pending" : "sent";
    accounts_query(
        $db,
        'INSERT INTO inbox_messages(id,user_id,source_id,dedup,agent,kind,state,payload,created,resolved,deadline)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)',
        [
            $id,
            $user,
            $source,
            $dedup,
            $agent,
            $kind,
            $state,
            inbox_seal($c, $user . $id, $data),
            time(),
            $pending ? null : time(),
            $deadline,
        ],
    );
    foreach (accounts_query($db, "SELECT id,prefs FROM inbox_devices WHERE user_id=?", [$user]) as $device) {
        if (in_array($kind, json_decode($device["prefs"], true), true)) {
            accounts_query($db, "INSERT INTO inbox_delivery(device_id,message_id,due) VALUES(?,?,?)", [
                $device["id"],
                $id,
                time(),
            ]);
        }
    }
    return ["id" => $id, "requestId" => $data["requestId"], "state" => $state];
}

function inbox_call(PDO $db, array $c, array $grant, string $tool, array $args): array
{
    $user = $grant["user_id"];
    $source = $grant["id"];
    $until = microtime(true) + ($tool === "wait_for_reply" ? 10 : 0);
    do {
        $result = accounts_transaction($db, function () use ($db, $c, $user, $source, $grant, $tool, $args) {
            accounts_lock_user($db, $user);
            if (!mcp_live($c, mcp_grant($db, $source, true)) || $grant["accessExpiresAt"] <= time()) {
                inbox_stale();
            }
            if (in_array($tool, ["ask", "notify"], true)) {
                foreach (["project", "task", "requestId", "message"] as $field) {
                    if (trim($args[$field]) === "") {
                        inbox_invalid();
                    }
                }
                if (($args["mode"] ?? "") === "choice") {
                    if (
                        empty($args["choices"]) ||
                        count(array_unique(array_map("trim", $args["choices"]))) !== count($args["choices"]) ||
                        in_array("", array_map("trim", $args["choices"]), true)
                    ) {
                        inbox_invalid();
                    }
                } elseif (isset($args["choices"])) {
                    inbox_invalid();
                }
                ksort($args);
                return inbox_put(
                    $db,
                    $c,
                    $user,
                    $source,
                    MCP_CLIENTS[$grant["client_id"]][0],
                    $tool === "ask" ? "question" : $args["event"],
                    $args,
                );
            }
            $id = accounts_id($args["id"]);
            $row = accounts_query(
                $db,
                "SELECT * FROM inbox_messages WHERE user_id=? AND source_id=? AND id=? AND kind='question' FOR UPDATE",
                [$user, $source, $id],
            )->fetch();
            if (!$row || !hash_equals($row["dedup"], hash_hmac("sha256", $args["requestId"], $c["secret"], true))) {
                inbox_stale();
            }
            if ($tool === "cancel_question" && $row["state"] === "pending") {
                accounts_query($db, "UPDATE inbox_messages SET state='cancelled',resolved=? WHERE id=?", [
                    time(),
                    $id,
                ]);
                $row["state"] = "cancelled";
            }
            $out = ["id" => $id, "requestId" => $args["requestId"], "state" => $row["state"]];
            if ($row["state"] === "answered") {
                $out["receipt"] = inbox_open($c, "reply" . $user . $id, $row["receipt"]);
            }
            return $out;
        });
        if ($result["state"] !== "pending" || microtime(true) >= $until) {
            break;
        }
        usleep(750000);
    } while (true);
    if ($tool === "ask" || $tool === "notify") {
        inbox_deliver($db, $c, $result["id"]);
    }
    return $result;
}
