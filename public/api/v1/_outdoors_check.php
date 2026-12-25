<?php
declare(strict_types=1);

// Loaded only by the existing private monitor. There is no HTTP trigger,
// external URL parameter, database path or approval operation here.
if (PHP_SAPI !== 'cli') exit;

function outdoors_initial_fishing(string $edition): bool
{
    return basename($GLOBALS['argv'][0] ?? '') === 'sources.php'
        && ($GLOBALS['argv'][1] ?? '') === 'check' && is_resource($GLOBALS['lock'] ?? null)
        && function_exists('outdoors_initialize')
        && $edition === '1d950e293bb9f162312f768aa8d5e3a5608dfb72d6be0ed142caa2f79cf3a4d5';
}

function outdoors_schedule_fishing(PDO $hunting, string $root, mixed $lock): void
{
    static $scheduled = false;
    if ($scheduled) return;
    $scheduled = true;
    register_shutdown_function(static function () use ($hunting, $root, $lock) {
        if (!is_resource($lock) || !flock($lock, LOCK_EX | LOCK_NB)) return;
        try {
            outdoors_check_fishing($hunting, $root, 'outdoors_fetch');
        } catch (Throwable $error) {
            $code = $error instanceof AccountsError ? $error->errorCode : 'check_failed';
            fwrite(STDERR, 'outdoors stage=fishing result='.$code.PHP_EOL);
        }
    });
}

/** Reuse an exact-URL observation with its real check time. Never copy
 * approvals, pending flags, failed checks, patches or audit history. */
function outdoors_evidence(PDO $db, array $seen, ?string $known): array
{
    $digest = $seen['observed'];
    $page = ['hash'=>$digest, 'etag'=>$seen['etag'], 'modified'=>$seen['modified']];
    if ($digest === $known) return $page;
    $document = outdoors_page($db, $digest);
    if (!$document || $document['bytes'] > OUTDOORS_DOCUMENT_LIMIT) throw new RuntimeException('missing_evidence');
    $body = $document['content'] ?? '';
    if ($document['content'] === null) {
        $parts = outdoors_query($db, 'SELECT payload FROM document_parts WHERE digest=? ORDER BY part', [$digest]);
        while (($part = $parts->fetchColumn()) !== false) {
            $body .= $part;
            if (strlen($body) > $document['bytes']) throw new RuntimeException('invalid_document');
        }
    }
    // outdoors_record verifies the reconstructed content digest before commit.
    return $page + ['format'=>$document['type'], 'content'=>$body];
}

function outdoors_check_fishing(PDO $hunting, string $root, callable $fetch): void
{
    outdoors_meta($hunting, $root);
    $shared = $hunting->query('SELECT url,observed,checked,etag,modified FROM sources ORDER BY checked');
    $seen = array_column($shared->fetchAll(), null, 'url');
    OutdoorsEdition::run('fishing', static function () use ($hunting, $root, $fetch, $seen) {
        $db = outdoors_store($root);
        outdoors_meta($db, $root);
        $now = time();
        // One check covers every registered scope for a given URL. First
        // observations and expiring checks precede retries and directory leads.
        $rows = outdoors_query($db, 'SELECT * FROM sources WHERE
            id=(SELECT s.id FROM sources s WHERE s.url=sources.url ORDER BY priority,id LIMIT 1)
            ORDER BY CASE WHEN attempted IS NULL OR attempted<=? THEN 0 ELSE 1 END, priority, checked, id',
            [$now - 82800])->fetchAll();
        $until = microtime(true) + 5;
        $copied = $attempts = 0;
        foreach ($rows as $row) {
            if ($copied >= 120 || microtime(true) >= $until) break;
            $prior = $seen[$row['url']] ?? null;
            if (!$prior || !$prior['observed'] || $prior['checked'] <= ($row['checked'] ?? 0)
                || $prior['checked'] < $now - 86400) continue;
            try {
                $page = outdoors_evidence($hunting, $prior, $row['observed']);
                outdoors_record($db, $row, $page, null, $prior['checked']);
                $copied++;
            } catch (Throwable $error) {
                fwrite(STDERR, 'outdoors source='.$row['id'].' stage=fishing result=evidence_failed'.PHP_EOL);
            } finally {
                unset($page);
            }
        }
        $until = microtime(true) + 12;
        foreach ($rows as $row) {
            if ($attempts >= 6 || microtime(true) >= $until) break;
            if (isset($seen[$row['url']]) || ($row['checked'] ?? 0) > $now - 82800
                || ($row['attempted'] ?? 0) > $now - 21600) continue;
            $attempts++;
            try {
                outdoors_record($db, $row, $fetch($row), null, time());
            } catch (Throwable $error) {
                $code = $error instanceof RuntimeException && preg_match('/^[a-z0-9_]+$/D', $error->getMessage())
                    ? $error->getMessage() : 'monitor_failed';
                outdoors_record($db, $row, null, $code, time());
                fwrite(STDERR, 'outdoors source='.$row['id'].' stage=fishing result='.$code.PHP_EOL);
            }
        }
        if ($copied || $attempts) outdoors_prune($db);
    });
}
