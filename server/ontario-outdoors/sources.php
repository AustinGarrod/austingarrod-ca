<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') exit(1);
$root = realpath($argv[2] ?? dirname(__DIR__, 2).'/public');
if (!$root || !is_file($root.'/api/v1/_outdoors.php')) {
    fwrite(STDERR, "Use sources.php init|check|status /absolute/path/to/public_html [batch-size] [seconds]\n");
    exit(2);
}
require_once $root.'/api/v1/_outdoors.php';
require_once __DIR__.'/monitor.php';
set_exception_handler(static function (Throwable $error): never {
    $code = $error instanceof AccountsError ? $error->errorCode : get_class($error);
    $hint = match ($code) {
        'edition_pending' => 'Verify the guide and run init for this edition.',
        'outdoors_unavailable' => 'Check the private monitor directory and initialize the database.',
        'PDOException' => 'Check PDO SQLite, private directory permissions and free disk space.',
        default => 'Check the monitor configuration and guide files.',
    };
    fwrite(STDERR, 'outdoors stage=monitor result='.$code.' '.$hint.PHP_EOL);
    exit(1);
});
umask(0077);
$mode = $argv[1] ?? 'status';
$lock = fopen(outdoors_home($root).'/monitor.lock', 'c+');
if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) {
    fwrite(STDERR, "A monitor run is still active.\n");
    exit(3);
}
// The normal locked check handles both guides. Operators can initialize
// or inspect a fishing edition without opening the hunting database.
if (($argv[3] ?? '') === '--fishing' && in_array($mode, ['init', 'status'], true)) {
    OutdoorsEdition::run('fishing', static function () use ($root, $mode) {
        $db = outdoors_store($root, $mode === 'init');
        if ($mode === 'init') {
            echo outdoors_initialize($db, $root)." fishing sources registered. New editions require review.\n";
        } else {
            echo json_encode(outdoors_report($db, $root, time()), JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR)."\n";
        }
    });
    exit;
}
$db = outdoors_store($root, $mode === 'init');
if ($mode === 'init') {
    $count = outdoors_initialize($db, $root);
    echo "$count registered sources. New editions require review.\n";
    exit;
}
$meta = outdoors_meta($db, $root);
if ($mode === 'status') {
    echo json_encode(outdoors_report($db,$root,time()), JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR)."\n";
    exit;
}
if ($mode !== 'check' || !extension_loaded('curl')) {
    fwrite(STDERR, "Use init, status or check. Checking requires the PHP cURL extension.\n");
    exit(2);
}
$until = microtime(true) + max(5, min(240, (int)($argv[4] ?? 165)));
$attempts = $failed = 0;
foreach (outdoors_due($db, time(), (int)($argv[3] ?? 60)) as $row) {
    if (microtime(true) >= $until) break;
    unset($page);
    $attempts++;
    try {
        $page = outdoors_fetch($row);
        outdoors_record($db, $row, $page, null, time());
    } catch (Throwable $error) {
        $failed++;
        $code = $error instanceof RuntimeException && preg_match('/^[a-z0-9_]+$/D', $error->getMessage())
            ? $error->getMessage() : 'monitor_failed';
        outdoors_record($db, $row, null, $code, time());
        fwrite(STDERR, 'outdoors source='.$row['id'].' stage=check result='.$code."\n");
    }
}
if ($attempts) outdoors_prune($db);
echo "Attempted $attempts, failed $failed.\n";
exit($failed ? 1 : 0);
