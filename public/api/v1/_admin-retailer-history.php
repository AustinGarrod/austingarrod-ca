<?php

declare(strict_types=1);

require_once __DIR__.'/_common.php';
require_once dirname(__DIR__, 2).'/utilities/pokemon-binder/api/_offer-history.php';

const ADMIN_RETAILER_PAGE = 25;
const ADMIN_RETAILER_OUTCOMES = ['ok', 'partial', 'rate_limited', 'http_error', 'transport_error', 'invalid_response', 'incomplete_response'];

function accounts_admin_history_date(mixed $value): ?int
{
    if ($value === null || $value === '') return null;
    if (is_string($value) && preg_match('/^\d{4}-\d{2}-\d{2}$/D', $value)) {
        $day = DateTimeImmutable::createFromFormat('!Y-m-d', $value, new DateTimeZone('UTC'));
        if ($day !== false && $day->format('Y-m-d') === $value) return $day->getTimestamp();
    }
    accounts_fail(422, 'invalid_filter', 'Choose a valid archive date.');
}

function accounts_admin_history_reader(string $root): ?PDO
{
    $path = binder_history_path($root);
    if (!file_exists($path)) return null;
    $db = new PDO('sqlite:'.$path, null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        Pdo\Sqlite::ATTR_OPEN_FLAGS => Pdo\Sqlite::OPEN_READONLY,
    ]);
    $db->exec('PRAGMA query_only=ON');
    return $db;
}

function accounts_admin_history_backups(string $root): array
{
    $directory = dirname(binder_history_path($root));
    $count = 0;
    $latest = null;
    foreach (['mon','tue','wed','thu','fri','sat','sun'] as $day) {
        $file = $directory.'/pokemon-binder-retailer-history-'.$day.'.sqlite';
        if (is_link($file) || !is_file($file)) continue;
        $modified = filemtime($file);
        if ($modified === false) continue;
        $count++;
        $latest = max($latest ?? 0, $modified);
    }
    return ['backupCount' => $count, 'lastBackup' => $latest === null ? null : gmdate('c', $latest)];
}

function accounts_admin_history(string $root, stdClass $body): array
{
    $host = $body->host ?? '';
    $outcome = $body->outcome ?? '';
    $before = $body->before ?? 0;
    $from = accounts_admin_history_date($body->from ?? null);
    $to = accounts_admin_history_date($body->to ?? null);
    if (!accounts_fields($body, ['action'], ['host','outcome','before','from','to']) || !is_string($host)
        || ($host !== '' && !preg_match('/^[a-z0-9.-]{1,253}$/D', $host))
        || !is_string($outcome) || ($outcome !== '' && !in_array($outcome, ADMIN_RETAILER_OUTCOMES, true))
        || !is_int($before) || $before < 0 || ($from !== null && $to !== null && $from > $to)) {
        accounts_fail(422, 'invalid_filter', 'Check the retailer, outcome, and date range.');
    }
    $db = accounts_admin_history_reader($root);
    $backups = accounts_admin_history_backups($root) + ['lastFailure' => binder_history_last_failure($root)];
    if ($db === null) return ['summary' => $backups + ['observations' => 0, 'payloads' => 0, 'compressedBytes' => 0,
        'latest' => null, 'databaseBytes' => 0], 'stores' => [], 'rows' => [], 'next' => null];
    $db->beginTransaction();
    $summary = $backups + $db->query('SELECT COUNT(*) observations, MAX(observed_at) latest FROM observations')->fetch();
    $summary += $db->query('SELECT COUNT(*) payloads, COALESCE(SUM(length(json_gzip)),0) compressedBytes FROM payloads')->fetch();
    $path = binder_history_path($root);
    $summary['databaseBytes'] = (int)filesize($path) + (is_file($path.'-wal') ? (int)filesize($path.'-wal') : 0);
    $summary['latest'] = $summary['latest'] === null ? null : gmdate('c', $summary['latest']);
    $stores = $db->query('SELECT host, MAX(retailer) name FROM observations GROUP BY host ORDER BY name COLLATE NOCASE')->fetchAll();
    $where = $parameters = [];
    foreach ([['host=?', $host === '' ? null : $host], ['outcome=?', $outcome === '' ? null : $outcome],
        ['observed_at>=?', $from], ['observed_at<?', $to === null ? null : $to + 86400], ['id<?', $before ?: null]] as [$clause, $value]) {
        if ($value !== null) { $where[] = $clause; $parameters[] = $value; }
    }
    $sql = 'SELECT id,observed_at,retailer,host,provider,operation,http_status,outcome,
        payload_sha256 IS NOT NULL AS hasPayload FROM observations';
    if ($where) $sql .= ' WHERE '.implode(' AND ', $where);
    $statement = $db->prepare($sql.' ORDER BY id DESC LIMIT '.(ADMIN_RETAILER_PAGE + 1));
    $statement->execute($parameters);
    $rows = $statement->fetchAll();
    $more = count($rows) > ADMIN_RETAILER_PAGE;
    if ($more) array_pop($rows);
    foreach ($rows as &$row) {
        $row['observedAt'] = gmdate('c', $row['observed_at']);
        $row['hasPayload'] = (bool)$row['hasPayload'];
        unset($row['observed_at']);
    }
    unset($row);
    $db->commit();
    return ['summary' => $summary, 'stores' => $stores, 'rows' => $rows, 'next' => $more ? end($rows)['id'] : null];
}

function accounts_admin_observation(string $root, stdClass $body): array
{
    $id = $body->id ?? null;
    if (!accounts_fields($body, ['action','id']) || !is_int($id) || $id < 1) {
        accounts_fail(422, 'invalid_observation', 'Choose an archive observation.');
    }
    $db = accounts_admin_history_reader($root);
    if ($db !== null) {
        // Archives written before retry metadata was introduced are readable without a migration by the admin.
        $details = $db->query("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='observation_details'")->fetchColumn();
        $statement = $db->prepare('SELECT o.*,p.json_gzip,p.json_bytes,'
            .($details ? 'd.history_policy,d.retry_after,d.retry_at' : 'NULL history_policy,NULL retry_after,NULL retry_at')
            .' FROM observations o LEFT JOIN payloads p ON p.sha256=o.payload_sha256'
            .($details ? ' LEFT JOIN observation_details d ON d.observation_id=o.id' : '').' WHERE o.id=?');
        $statement->execute([$id]);
        $row = $statement->fetch();
    }
    if (empty($row)) accounts_fail(404, 'observation_missing', 'This observation is unavailable.');
    $json = null;
    if ($row['json_gzip'] !== null) {
        $raw = gzdecode($row['json_gzip'], (int)$row['json_bytes'] + 1);
        if ($raw === false || strlen($raw) !== (int)$row['json_bytes'] || hash('sha256', $raw) !== $row['payload_sha256']) {
            accounts_fail(503, 'archive_unavailable', 'The stored product data could not be verified.');
        }
        // Serialize the display text on the server to keep large numeric variant IDs exact in JavaScript.
        $json = json_encode(json_decode($raw, false, 128, JSON_THROW_ON_ERROR | JSON_BIGINT_AS_STRING),
            JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRESERVE_ZERO_FRACTION | JSON_PRETTY_PRINT);
    }
    return ['id' => $row['id'], 'retailer' => $row['retailer'], 'host' => $row['host'], 'provider' => $row['provider'],
        'operation' => $row['operation'], 'observedAt' => gmdate('c', $row['observed_at']), 'httpStatus' => $row['http_status'],
        'outcome' => $row['outcome'], 'requestJson' => $row['query_json'], 'historyPolicy' => $row['history_policy'],
        'retryAfter' => $row['retry_after'], 'retryAt' => $row['retry_at'] === null ? null : gmdate('c', $row['retry_at']),
        'payloadBytes' => $row['json_bytes'], 'digest' => $row['payload_sha256'], 'payloadJson' => $json];
}
