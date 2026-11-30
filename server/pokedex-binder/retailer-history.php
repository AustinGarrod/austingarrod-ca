<?php

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

function retailer_history_snapshot(PDO $db, string $output, bool $replace): void
{
    if (!$replace && file_exists($output)) throw new RuntimeException('Choose an unused backup path.');
    $temporary = tempnam(dirname($output), '.retailer-backup-');
    if ($temporary === false || realpath(dirname($temporary)) !== realpath(dirname($output))) {
        if ($temporary !== false) unlink($temporary);
        throw new RuntimeException('Cannot create a private backup.');
    }
    try {
        // VACUUM INTO includes committed WAL pages and is consistent with concurrent store lookups.
        $db->prepare('VACUUM INTO ?')->execute([$temporary]);
        $copy = new PDO('sqlite:'.$temporary, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
        if ($copy->query('PRAGMA integrity_check')->fetchColumn() !== 'ok'
            || $copy->query('PRAGMA foreign_key_check')->fetch() !== false) throw new RuntimeException('Snapshot verification failed.');
        unset($copy);
        // A same-directory rename atomically replaces this weekday's last good snapshot after verification.
        $published = $replace ? rename($temporary, $output) : link($temporary, $output);
        if (!$published) throw new RuntimeException('Cannot publish the verified snapshot.');
    } finally {
        unset($copy);
        if (is_file($temporary)) unlink($temporary);
    }
}

try {
    $command = $argv[1] ?? '';
    $root = realpath($argv[2] ?? '');
    if (!in_array($command, ['status', 'backup', 'rotate-backup'], true) || !isset($argv[2]) || $root === false
        || count($argv) !== ($command === 'backup' ? 4 : 3)) {
        throw new RuntimeException('Usage: php retailer-history.php status WEBROOT | backup WEBROOT NEW_PRIVATE_FILE | rotate-backup WEBROOT');
    }
    require_once $root.'/utilities/pokemon-binder/api/_offer-history.php';
    if ($command === 'status') {
        $db = binder_history_connect($root);
        $summary = $db->query('SELECT COUNT(*) observations, MAX(observed_at) last_observed_at FROM observations')->fetch(PDO::FETCH_ASSOC);
        $summary += $db->query('SELECT COUNT(*) distinct_payloads, COALESCE(SUM(length(json_gzip)),0) compressed_bytes FROM payloads')->fetch(PDO::FETCH_ASSOC);
        $summary['outcomes'] = $db->query('SELECT outcome, COUNT(*) FROM observations GROUP BY outcome')->fetchAll(PDO::FETCH_KEY_PAIR);
        echo json_encode($summary, JSON_THROW_ON_ERROR | JSON_PRETTY_PRINT).PHP_EOL;
        exit;
    }
    $mask = umask(0077);
    try {
        $archive = binder_history_path($root);
        // An absent or damaged archive must never be initialized over a good backup.
        $db = new PDO('sqlite:'.$archive, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_TIMEOUT => 5, Pdo\Sqlite::ATTR_OPEN_FLAGS => Pdo\Sqlite::OPEN_READONLY]);
        $db->query('SELECT sha256,json_gzip,json_bytes FROM payloads LIMIT 0');
        $db->query('SELECT id,observed_at,payload_sha256 FROM observations LIMIT 0');
        $rotate = $command === 'rotate-backup';
        if ($rotate) {
            $directory = dirname($archive);
            $lockPath = binder_history_path($root, $directory.'/pokemon-binder-retailer-history-backup.lock');
            $lock = fopen($lockPath, 'c+');
            if ($lock === false) throw new RuntimeException('Cannot open backup lock.');
            if (!flock($lock, LOCK_EX | LOCK_NB, $busy)) {
                if (!$busy) throw new RuntimeException('Cannot lock retailer backups.');
                echo 'Retailer history backup already running.'.PHP_EOL;
                exit;
            }
            $day = new DateTimeImmutable('now', new DateTimeZone('America/Toronto'));
            $output = binder_history_path($root, $directory.'/pokemon-binder-retailer-history-'.strtolower($day->format('D')).'.sqlite');
            if (realpath($output) === realpath($archive)) throw new RuntimeException('Use a separate archive and rotation path.');
        } else {
            $output = binder_history_path($root, $argv[3]);
        }
        retailer_history_snapshot($db, $output, $rotate);
        echo 'Retailer history backup verified.'.PHP_EOL;
    } finally {
        if (isset($lock) && is_resource($lock)) fclose($lock);
        umask($mask);
    }
} catch (Throwable $error) {
    fwrite(STDERR, 'Retailer history: '.$error->getMessage().PHP_EOL);
    exit(1);
}
