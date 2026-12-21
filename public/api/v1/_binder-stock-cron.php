<?php

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

if (PHP_VERSION_ID < 80400) {
    fwrite(STDERR, "Stock alerts require PHP 8.4 or newer.\n");
    exit(1);
}

require_once __DIR__.'/_binder-stock-worker.php';
try {
    $root = dirname(__DIR__, 2);
    $config = accounts_config($root);
    if ($config === null || !$config['enabled'] || !is_array($config['smtp'] ?? null) || !extension_loaded('curl')) {
        throw new RuntimeException();
    }
    accounts_vendor($root);
    $db = accounts_database($config);
    if (($argv[1] ?? '') === '--check') {
        $db->query('SELECT cooldown_hours FROM accounts_binder_stock_alerts LIMIT 0');
        $db->query('SELECT mode,slots_json,revision FROM accounts_binder_stock_selection LIMIT 0');
        foreach (['accounts_binder_stock_alerts' => 'next_check_at', 'accounts_binder_stock_observations' => 'next_check_at',
            'accounts_binder_stock_selection' => 'revision'] as $table => $column) {
            $db->query("SELECT 1 FROM $table LIMIT 1");
            $db->exec("INSERT INTO $table SELECT * FROM $table WHERE 1=0");
            $db->exec("UPDATE $table SET $column=$column WHERE 1=0");
            $db->exec("DELETE FROM $table WHERE 1=0");
        }
        echo gmdate(DATE_ATOM)." Stock alerts ready.\n";
        exit;
    }

    $lock = binder_offer_state_file('stock-alerts-worker');
    if ($lock === false) throw new RuntimeException();
    if (!flock($lock, LOCK_EX | LOCK_NB)) exit;
    try {
        // Some shared hosts allow PCNTL for CLI jobs. Enforce the outer wall clock even on a
        // stalled SMTP command there; the worker also passes the deadline to each network caller.
        if (function_exists('pcntl_alarm')) pcntl_alarm((int)ceil(BINDER_OFFER_BATCH_BUDGET));
        $focus = json_decode((string)fread($lock, 512), true);
        if (!is_array($focus) || !is_string($focus['user'] ?? null) || !is_string($focus['store'] ?? null)
            || !is_int($focus['until'] ?? null)) $focus = null;
        $counts = binder_stock_drain($db, $config, $root, $focus);
        rewind($lock);
        ftruncate($lock, 0);
        if ($focus !== null) fwrite($lock, json_encode($focus, JSON_THROW_ON_ERROR));
        fflush($lock);
        if (function_exists('pcntl_alarm')) pcntl_alarm(0);
        // Reuse the cPanel tick only after the stock checkpoint is committed.
        try {
            require_once __DIR__.'/_inbox.php';
            $inboxConfig=mcp_runtime_config($config,$root);
            if (mcp_available($inboxConfig,'agent-inbox')) {
                inbox_clean($db);
                inbox_deliver($db,$inboxConfig);
            }
        } catch (Throwable) {
            error_log('Inbox maintenance unavailable.');
        }
        echo gmdate(DATE_ATOM).' Stock alerts: '.($counts ? json_encode($counts, JSON_THROW_ON_ERROR) : 'idle').".\n";
    } finally {
        fclose($lock);
    }
} catch (Throwable) {
    fwrite(STDERR, gmdate(DATE_ATOM)." Stock alert worker failed.\n");
    exit(1);
}
