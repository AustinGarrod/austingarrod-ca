<?php
declare(strict_types=1);
require_once __DIR__.'/_outdoors.php';
accounts_headers();
try {
    if (!in_array($_SERVER['REQUEST_METHOD'] ?? '', ['GET', 'HEAD'], true)) {
        header('Allow: GET, HEAD');
        accounts_fail(405, 'method_not_allowed', 'Use GET to read the public rules.');
    }
    OutdoorsEdition::run($_GET['activity'] ?? 'hunting', static function (): void {
        $root = dirname(__DIR__, 2);
        $db = outdoors_store($root);
        $db->exec('PRAGMA query_only=ON');
        if (isset($_GET['release'])) {
            $digest = $_GET['release'];
            if (!is_string($digest) || !preg_match('/^[a-f0-9]{64}$/D', $digest)) {
                accounts_fail(404, 'unknown_edition', 'Unknown release.');
            }
            echo outdoors_bundle($db, $digest);
        } else {
            accounts_json(outdoors_status($db, $root));
        }
    });
} catch (Throwable $error) {
    if (!$error instanceof AccountsError) {
        $error = new AccountsError(503, 'outdoors_unavailable', 'The source monitor is unavailable.');
    }
    accounts_error($error);
}
