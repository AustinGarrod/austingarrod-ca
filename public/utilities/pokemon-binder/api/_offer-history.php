<?php

declare(strict_types=1);

require_once __DIR__.'/_offer-state-file.php';

// Scope the marker to this archive while keeping it readable when the configured archive path is unavailable.
function binder_history_failure_file(string $webroot, string $mode)
{
    $archive = getenv('POKEMON_BINDER_RETAILER_ARCHIVE') ?: dirname(realpath($webroot) ?: $webroot).'/private/pokemon-binder-retailer-history.sqlite';
    return binder_offer_state_file('history-failure-'.hash('sha256', $archive), $mode);
}

function binder_history_mark_failure(string $webroot, string $host, Throwable $error): void
{
    $file = binder_history_failure_file($webroot, 'c+');
    if ($file === false) return;
    try {
        if (!@flock($file, LOCK_EX)) return;
        $category = match (true) {
            $error instanceof PDOException => 'database',
            $error instanceof JsonException => 'encoding',
            default => 'storage',
        };
        $value = json_encode(['at' => time(), 'host' => $host, 'category' => $category], JSON_UNESCAPED_SLASHES);
        if ($value !== false && preg_match('/^[a-z0-9.-]{1,253}$/D', $host) && @ftruncate($file, 0)) {
            @fwrite($file, $value);
            @fflush($file);
        }
    } finally {
        fclose($file);
    }
}

function binder_history_last_failure(string $webroot): ?array
{
    $file = binder_history_failure_file($webroot, 'r');
    if ($file === false) return null;
    try {
        if (!@flock($file, LOCK_SH)) return null;
        $value = json_decode((string)@stream_get_contents($file, 512), true);
        if (!is_array($value) || !is_int($value['at'] ?? null) || $value['at'] < 1 || $value['at'] > 253402300799
            || !is_string($value['host'] ?? null) || !preg_match('/^[a-z0-9.-]{1,253}$/D', $value['host'])
            || !in_array($value['category'] ?? null, ['database', 'encoding', 'storage'], true)) return null;
        return ['at' => gmdate('c', $value['at']), 'host' => $value['host'], 'category' => $value['category']];
    } finally {
        fclose($file);
    }
}

// Restrict the archive and its backups to existing private directories outside the release webroot.
function binder_history_path(string $webroot, ?string $path = null): string
{
    $root = realpath($webroot);
    if ($root === false) throw new RuntimeException('Retailer history requires an existing webroot.');
    $path ??= getenv('POKEMON_BINDER_RETAILER_ARCHIVE') ?: dirname($root).'/private/pokemon-binder-retailer-history.sqlite';
    if (!str_starts_with($path, '/') && (DIRECTORY_SEPARATOR !== '\\' || !preg_match('~^[A-Za-z]:[/\\\\]~', $path))) {
        throw new RuntimeException('Retailer history needs an absolute path.');
    }
    $directory = realpath(dirname($path));
    if ($directory === false || is_link($path) || in_array(basename($path), ['', '.', '..'], true)) {
        throw new RuntimeException('Retailer history requires a private directory.');
    }
    $normalize = static fn(string $value): string => DIRECTORY_SEPARATOR === '\\'
        ? strtolower(str_replace('\\', '/', $value)) : $value;
    if (str_starts_with($normalize($directory).'/', rtrim($normalize($root), '/').'/')) {
        throw new RuntimeException('Retailer history must live outside the webroot.');
    }
    return $directory.DIRECTORY_SEPARATOR.basename($path);
}

function binder_history_connect(string $webroot): PDO
{
    static $connections = [];
    $path = binder_history_path($webroot);
    if (isset($connections[$path])) return $connections[$path];
    $mask = umask(0077);
    try {
        $db = new PDO('sqlite:'.$path, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_TIMEOUT => 2]);
        $db->exec('PRAGMA foreign_keys=ON');
        $db->exec('PRAGMA journal_mode=WAL');
        $db->exec('CREATE TABLE IF NOT EXISTS payloads (
            sha256 TEXT PRIMARY KEY, json_gzip BLOB NOT NULL, json_bytes INTEGER NOT NULL
        ) WITHOUT ROWID');
        $db->exec('CREATE TABLE IF NOT EXISTS observations (
            id INTEGER PRIMARY KEY, observed_at INTEGER NOT NULL, retailer TEXT NOT NULL, host TEXT NOT NULL,
            provider TEXT NOT NULL, operation TEXT NOT NULL, query_json TEXT NOT NULL,
            http_status INTEGER NOT NULL, outcome TEXT NOT NULL, payload_sha256 TEXT REFERENCES payloads(sha256)
        )');
        $db->exec('CREATE INDEX IF NOT EXISTS observations_source_time ON observations(host, observed_at)');
        $db->exec('CREATE TABLE IF NOT EXISTS observation_details (
            observation_id INTEGER PRIMARY KEY REFERENCES observations(id), history_policy TEXT NOT NULL,
            retry_after TEXT, retry_at INTEGER
        )');
        return $connections[$path] = $db;
    } finally {
        umask($mask);
    }
}

function binder_history_sensitive_key(string $key): bool
{
    $name = strtolower((string)preg_replace('/[^a-z0-9]/i', '', $key));
    return in_array($name, ['headers', 'requestheaders', 'responseheaders', 'authorization', 'cookie', 'setcookie',
        'accesstoken', 'refreshtoken', 'sessiontoken', 'token', 'clientsecret', 'apikey', 'password', 'credentials',
        'buyerip', 'shopifybuyerip', 'clientip', 'ip', 'ipaddress', 'accountid', 'userid', 'customerid', 'buyerid',
        'sessionid', 'buyer', 'customer', 'account'], true);
}

function binder_history_public_data(mixed $value): mixed
{
    if (is_array($value)) return array_map('binder_history_public_data', $value);
    // A catalog extension can include a private account token in an otherwise public URL.
    if (is_string($value) && str_starts_with($value, 'https://')) {
        $url = parse_url($value);
        if (is_array($url)) {
            $parts = explode('&', $url['query'] ?? '');
            $sensitive = array_any($parts, static fn(string $part): bool =>
                binder_history_sensitive_key(rawurldecode(explode('=', $part, 2)[0])));
            if (isset($url['user']) || isset($url['pass']) || $sensitive) {
                return 'https://'.($url['host'] ?? '').($url['path'] ?? '');
            }
        }
    }
    if (!is_object($value)) return $value;
    $clean = new stdClass();
    foreach ($value as $key => $field) {
        if (binder_history_sensitive_key($key)) continue;
        $clean->{$key} = binder_history_public_data($field);
    }
    return $clean;
}

// Save the complete public catalog result, including unrecognized fields. Do not archive HTTP envelopes,
// request headers, authentication errors or arbitrary HTML. Queries are generated only from the public catalog.
function binder_history_record(PDO $db, array $store, string $operation, string|array $query, int $at, int $status,
    string $outcome, mixed $catalog, ?string $retryAfter = null, ?int $retryAt = null): void
{
    $json = null;
    $digest = null;
    // Each registered non-Shopify source declares whether its product records can be archived.
    $provider = $store['provider'] ?? 'shopify';
    $policy = $store['history'] ?? ($provider === 'shopify' ? 'full' : 'metadata');
    if ($catalog !== null && $policy === 'full') {
        $json = json_encode(binder_history_public_data($catalog), JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION);
        $digest = hash('sha256', $json);
    }
    $db->beginTransaction();
    try {
        if ($json !== null) {
            $insert = $db->prepare('INSERT INTO payloads (sha256,json_gzip,json_bytes) VALUES (?,?,?) ON CONFLICT(sha256) DO NOTHING');
            $insert->bindValue(1, $digest);
            $blob = gzencode($json, 5);
            if ($blob === false) throw new RuntimeException('Could not compress retailer history.');
            $insert->bindValue(2, $blob, PDO::PARAM_LOB);
            $insert->bindValue(3, strlen($json), PDO::PARAM_INT);
            $insert->execute();
        }
        $db->prepare('INSERT INTO observations
            (observed_at,retailer,host,provider,operation,query_json,http_status,outcome,payload_sha256)
            VALUES (?,?,?,?,?,?,?,?,?)')->execute([$at, $store['name'], $store['host'], $provider, $operation,
                json_encode($query, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE), $status, $outcome, $digest]);
        $id = $db->lastInsertId();
        $db->prepare('INSERT INTO observation_details (observation_id,history_policy,retry_after,retry_at)
            VALUES (?,?,?,?)')->execute([$id, $policy, $retryAfter, $retryAt]);
        $db->commit();
    } catch (Throwable $error) {
        if ($db->inTransaction()) $db->rollBack();
        throw $error;
    }
}
