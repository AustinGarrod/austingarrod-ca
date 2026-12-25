<?php
declare(strict_types=1);

require_once __DIR__.'/_common.php';

// Keep large binary snapshots out of the comparison JSON. The admin requests
// individual authenticated parts and verifies the original digest before saving.
const OUTDOORS_PART_SIZE = 2097152;
const OUTDOORS_DOCUMENT_LIMIT = 41943040;

/** The original public API and CLI default to hunting. Scope nested calls
 * (including those made by the private monitor) to one allowlisted edition. */
final class OutdoorsEdition
{
    private static string $current = 'hunting';

    public static function activity(): string
    {
        return self::$current;
    }

    public static function run(mixed $activity, callable $work): mixed
    {
        if (!in_array($activity, ['hunting', 'fishing'], true)) {
            accounts_fail(422, 'invalid_activity', 'Choose hunting or fishing.');
        }
        $previous = self::$current;
        self::$current = $activity;
        try {
            return $work();
        } finally {
            self::$current = $previous;
        }
    }
}

/** Source documents, operator identity and review history never go into public_html. */
function outdoors_home(string $webroot): string
{
    $home = getenv('HOME') ?: getenv('USERPROFILE') ?: dirname($webroot);
    $accounts = getenv('ACCOUNTS_CONFIG') ?: $home.'/private/accounts.php';
    $path = getenv('OUTDOORS_HOME') ?: dirname($accounts).'/ontario-outdoors';
    if (!is_dir($path) || is_link($path) || !accounts_private_path($path, $webroot)) {
        accounts_fail(503, 'outdoors_unavailable', 'The source monitor has not been configured.');
    }
    return (string)realpath($path);
}

function outdoors_data(string $root, string $name): array
{
    $data = $root.'/utilities/ontario-outdoors/data/';
    $catalog = $name === 'catalog' ? null : outdoors_data($root, 'catalog');
    $prefix = OutdoorsEdition::activity() === 'fishing' ? 'fish/' : (($catalog['schema'] ?? 1) === 2 ? 'hunt/' : '');
    $file = $prefix.$name.'.json';
    if (!is_file($data.$file)) accounts_fail(503, 'edition_pending', 'The guide file is unavailable.');
    $raw = file_get_contents($data.$file);
    if ($catalog) {
        $entry = $catalog['files'][$file] ?? null;
        if (!$entry || !hash_equals($entry['sha256'], hash('sha256', $raw))) {
            accounts_fail(503, 'edition_pending', 'An updated guide is being installed.');
        }
    }
    return json_decode($raw, true, 64, JSON_THROW_ON_ERROR);
}

function outdoors_store(string $root, bool $init = false): PDO
{
    $home = outdoors_home($root);
    $index = outdoors_data($root, 'catalog');
    $fishing = OutdoorsEdition::activity() === 'fishing';
    if ($fishing && ($index['schema'] ?? null) !== 2) {
        accounts_fail(503, 'edition_pending', 'The fishing index has not been verified.');
    }
    $path = $home.'/review.sqlite';
    if (($index['schema'] ?? 1) === 2) {
        $edition = $index['edition'] ?? '';
        if (!is_string($edition) || !preg_match('/^[0-9a-f]{64}$/D', $edition)
            || !hash_equals($edition, hash('sha256', json_encode($index['files'], JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR)))) {
            accounts_fail(503, 'edition_pending', 'The guide index has not been verified.');
        }
        $path = $home.'/review-'.$edition.'.sqlite';
        if (!$init && !file_exists($path) && !is_link($path)) {
            // Only the private, locked sources.php check can start this cutover.
            // Browser requests, status reports and later editions never create a store.
            if (!$fishing && PHP_SAPI === 'cli' && basename($GLOBALS['argv'][0] ?? '') === 'sources.php'
                && ($GLOBALS['argv'][1] ?? '') === 'check' && function_exists('outdoors_initialize')
                && $edition === 'eca0e985b82ebb2e75a9da309f55db7f3d4f39f04af0d8a267cac1b77cbff8eb') {
                outdoors_start_hunting($root, $path, $edition);
            } elseif ($fishing && PHP_SAPI === 'cli' && function_exists('outdoors_initial_fishing')
                && outdoors_initial_fishing($edition)) {
                outdoors_stage($root, $path, $edition);
            } else {
                accounts_fail(503, 'edition_pending', 'Source reviews for this edition have not started.');
            }
        }
    }
    $db = outdoors_connect($path, $init);
    // Older installations run a private, single-edition CLI. Reuse its lock,
    // network checks and schedule after its hunting batch has finished.
    if (PHP_SAPI === 'cli' && !$fishing && !$init && isset($edition)
        && basename($GLOBALS['argv'][0] ?? '') === 'sources.php' && ($GLOBALS['argv'][1] ?? '') === 'check'
        && is_resource($GLOBALS['lock'] ?? null) && function_exists('outdoors_fetch') && extension_loaded('curl')
        && is_file(__DIR__.'/_outdoors_check.php')) {
        require_once __DIR__.'/_outdoors_check.php';
        outdoors_schedule_fishing($db, $root, $GLOBALS['lock']);
    }
    return $db;
}

/** Stage a brand new review queue beside the original. Never reset the live
 * queue or treat earlier observations, approvals or patches as current. */
function outdoors_start_hunting(string $root, string $path, string $edition): void
{
    $old = outdoors_connect(dirname($path).'/review.sqlite', false);
    $old->exec('PRAGMA query_only=ON');
    $previous = $old->query('SELECT edition,release FROM monitor WHERE id=1')->fetch();
    if (!$previous || $previous['edition'] !== 'b8163c04ece442c68d44797629d678aac6914f6d0aeaed59b614771e0fe3ac1a') {
        accounts_fail(503, 'edition_pending', 'Check the prior guide before migrating.');
    }
    $published = json_decode(outdoors_bundle($old, $previous['release']), true, 32, JSON_THROW_ON_ERROR);
    if ($published['edition'] !== $previous['edition'] || $published['changes'] !== [] || $published['local'] !== []) {
        accounts_fail(503, 'edition_pending', 'Reconcile the published corrections before migrating.');
    }
    outdoors_stage($root, $path, $edition);
}

function outdoors_stage(string $root, string $path, string $edition): void
{
    foreach ([OutdoorsEdition::activity(), 'sources', 'authorities', 'atlas'] as $name) outdoors_data($root, $name);
    $stage = $path.'.'.bin2hex(random_bytes(12)).'.part';
    $handle = fopen($stage, 'xb');
    if (!$handle) accounts_fail(503, 'outdoors_unavailable', 'Cannot stage the monitor.');
    fclose($handle);
    try {
        $next = outdoors_connect($stage, true);
        outdoors_initialize($next, $root);
        $meta = outdoors_meta($next, $root);
        if ($meta['edition'] !== $edition || file_exists($path) || is_link($path)) {
            accounts_fail(503, 'edition_pending', 'The guide changed during migration.');
        }
        unset($next);
        if (!rename($stage, $path)) accounts_fail(503, 'outdoors_unavailable', 'Cannot install the monitor.');
    } finally {
        unset($next);
        if (is_file($stage)) unlink($stage);
    }
}

function outdoors_connect(string $path, bool $init): PDO
{
    if (is_link($path) || (!$init && !is_file($path))) {
        accounts_fail(503, 'outdoors_unavailable', 'The source monitor is offline.');
    }
    $db = new PDO('sqlite:'.$path, null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
    ]);
    $db->exec('PRAGMA busy_timeout = 5000');
    $db->exec('PRAGMA foreign_keys = ON');
    if ($init) {
        $db->exec('CREATE TABLE IF NOT EXISTS monitor(
            id INTEGER PRIMARY KEY CHECK (id=1), edition TEXT NOT NULL, serial INTEGER NOT NULL, release TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS pages(
              digest TEXT PRIMARY KEY, format TEXT NOT NULL, payload BLOB NOT NULL);
            CREATE TABLE IF NOT EXISTS documents(
              digest TEXT PRIMARY KEY, format TEXT NOT NULL, bytes INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS document_parts(
              digest TEXT NOT NULL REFERENCES documents(digest) ON DELETE CASCADE,
              part INTEGER NOT NULL, payload BLOB NOT NULL, PRIMARY KEY(digest,part)) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS sources(
              id TEXT PRIMARY KEY, url TEXT NOT NULL, observed TEXT, approved TEXT, pending INTEGER NOT NULL DEFAULT 1,
              checked INTEGER, attempted INTEGER, problem TEXT, etag TEXT, modified TEXT, priority INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS alerts(
              source TEXT PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE, previous TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS bundles(
              digest TEXT PRIMARY KEY, payload BLOB NOT NULL);
            CREATE TABLE IF NOT EXISTS reviews(
              id INTEGER PRIMARY KEY AUTOINCREMENT, edition TEXT NOT NULL, source TEXT NOT NULL,
              occurred INTEGER NOT NULL, operator TEXT NOT NULL, action TEXT NOT NULL,
              old_hash TEXT, new_hash TEXT NOT NULL, old_bundle TEXT NOT NULL, new_bundle TEXT NOT NULL,
              note TEXT NOT NULL, reverted INTEGER);
            CREATE INDEX IF NOT EXISTS source_history ON reviews(source, id);
            CREATE INDEX IF NOT EXISTS source_addresses ON sources(url,priority,id);');
    }
    return $db;
}

function outdoors_query(PDO $db, string $sql, array $args = []): PDOStatement
{
    $stmt = $db->prepare($sql);
    $stmt->execute($args);
    return $stmt;
}

function outdoors_transaction(PDO $db, callable $action, bool $write = true): mixed
{
    $db->exec($write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
        $result = $action();
        $db->exec('COMMIT');
        return $result;
    } catch (Throwable $e) {
        $db->exec('ROLLBACK');
        throw $e;
    }
}

function outdoors_meta(PDO $db, string $root): array
{
    $row = $db->query('SELECT * FROM monitor WHERE id=1')->fetch();
    if (!$row || $row['edition'] !== outdoors_data($root, 'catalog')['edition']) {
        accounts_fail(503, 'edition_pending', 'Source reviews for this edition have not started.');
    }
    return $row;
}

function outdoors_bundle(PDO $db, string $hash): string
{
    $data = outdoors_query($db, 'SELECT payload FROM bundles WHERE digest=?', [$hash])->fetchColumn();
    if (!$data || ($json = gzdecode($data)) === false || !hash_equals($hash, hash('sha256', $json))) {
        accounts_fail(404, 'unknown_edition', 'This release could not be verified.');
    }
    return $json;
}

function outdoors_publish(PDO $db, string $edition, array $changes, array $local): string
{
    ksort($changes);
    ksort($local);
    $payload = json_encode(['edition' => $edition, 'changes' => (object)$changes, 'local' => (object)$local],
        JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    $hash = hash('sha256', $payload);
    outdoors_query($db, 'INSERT OR IGNORE INTO bundles VALUES (?,?)', [$hash, gzencode($payload, 7)]);
    return $hash;
}

function outdoors_status(PDO $db, string $root): array
{
    return outdoors_transaction($db, function () use ($db, $root) {
        $meta = outdoors_meta($db, $root);
        $checks = [];
        foreach ($db->query('SELECT id, checked, approved, pending, observed FROM sources') as $row) {
            $checks[$row['id']] = [
                'checkedAt' => $row['checked'], 'pending' => (bool)$row['pending'],
                'previouslyReviewed' => $row['approved'] !== null,
                'approved' => $row['approved'] !== null && $row['approved'] === $row['observed'],
            ];
        }
        return ['edition' => $meta['edition'], 'revision' => $meta['serial'],
            'release' => $meta['release'], 'checks' => (object)$checks];
    }, false);
}

function outdoors_source(PDO $db, string $root, mixed $id): array
{
    if (!is_string($id)) {
        accounts_fail(422, 'invalid_source', 'Select a registered source.');
    }
    $entry = array_column(outdoors_data($root, 'sources'), null, 'id')[$id] ?? null;
    $row = outdoors_query($db, 'SELECT * FROM sources WHERE id=?', [$id])->fetch();
    if (!$entry || !$row || $row['url'] !== $entry['url']) {
        accounts_fail(404, 'unknown_source', 'The source is not part of this edition.');
    }
    return $entry + $row;
}

function outdoors_scope(string $root, array $source, array $bundle): array
{
    $scope = $source['scope'];
    $rules = [];
    $areas = [];
    if (str_starts_with($scope, 'local:') || in_array($source['id'], ['trap-guide', 'fmz-15'], true)) {
        foreach (outdoors_data($root, 'authorities') as $a) {
            if ($a['id'] !== substr($scope, 6) && ($a['research']['source'] ?? '') !== $source['id']
                && !in_array($source['id'], array_column($a['rules'], 'source'), true)) {
                continue;
            }
            $areas[$a['id']] = ['name' => $a['name'], 'rules' => $bundle['local'][$a['id']] ?? $a['rules']];
        }
    }
    $map = outdoors_data($root, 'catalog')['schema'] === 2;
    if (!str_starts_with($scope, 'local:') || ($map && $source['id'] === 'park-seasons')) {
        foreach ($map ? [OutdoorsEdition::activity()] : ['fishing', 'hunting', 'trapping'] as $activity) {
            $sharedLaw = ($map && $source['id'] === 'park-seasons')
                || (in_array($source['id'], ['hunt-season', 'hunt-areas'], true) && $activity === 'trapping');
            if (!$sharedLaw && $scope !== $activity && $scope !== 'both' && !str_starts_with($scope, 'fmz:')
                && !str_starts_with($scope, 'species:') && $scope !== 'birds') {
                continue;
            }
            $annual = ['fish-pdf' => 2026, 'fish-workbook' => 2026, 'fish-pdf-2027' => 2027];
            foreach (outdoors_data($root, $activity)['rules'] as $r) {
                if (isset($r['year'], $annual[$source['id']]) && $r['year'] !== $annual[$source['id']]) continue;
                if ($sharedLaw || $r['source'] === $source['id'] || $scope === $activity || $scope === 'both'
                    || ($activity === 'fishing' && $scope === 'fmz:'.$r['zone'])
                    || ($scope === 'birds' && $r['kind'] === 'bird')) {
                    $rules[$r['id']] = array_replace($r, $bundle['changes'][$r['id']] ?? []);
                }
            }
        }
    }
    return [$rules, $areas];
}

function outdoors_reject(string $detail = 'Check the proposed changes.'): never
{
    accounts_fail(422, 'invalid_review', $detail);
}

function outdoors_text(mixed $text, int $limit = 1500): string
{
    if (!is_string($text) || trim($text) === '' || strlen($text) > $limit || preg_match('/[\x00-\x08\x0b-\x1f]/', $text)) {
        outdoors_reject('Enter a short plain-text value.');
    }
    return trim($text);
}

function outdoors_date(mixed $value): string
{
    if (!is_string($value) || !preg_match('/^(\d{4})-(\d{2})-(\d{2})$/D', $value, $parts)
        || !checkdate((int)$parts[2], (int)$parts[3], (int)$parts[1])) {
        outdoors_reject('Dates must be complete calendar dates in YYYY-MM-DD format.');
    }
    return $value;
}

function outdoors_rule_update(mixed $patch, array $rule, string $root): array
{
    if (!$patch instanceof stdClass || !get_object_vars($patch)
        || array_diff(array_keys(get_object_vars($patch)), ['season','mode','windows','limits','requirements','conditional','resolved'])) {
        outdoors_reject('Only dates, limits and conditions within the selected rule can be updated.');
    }
    $values = (array)$patch;
    if (array_key_exists('resolved', $values) &&
        (empty($rule['review']) || $values['resolved'] !== true ||
        !isset($values['season'], $values['mode'], $values['windows'], $values['requirements'], $values['limits']))) {
        outdoors_reject('Stage and verify the entire disputed entry.');
    }
    if (array_intersect(array_keys($values), ['season','mode','windows'])) {
        if (!isset($values['season'], $values['mode'], $values['windows'])
            || !in_array($values['mode'], ['open','closed','inherit','restricted','unknown'], true)
            || !is_array($values['windows']) || count($values['windows']) > 30
            || (in_array($values['mode'], ['open','restricted'], true) && !$values['windows'])
            || ($rule['kind'] === 'sanctuary' && !in_array($values['mode'], ['closed','restricted','unknown'], true))
            || ($values['mode'] === 'inherit' && !isset($rule['link']))
            || (isset($rule['year']) && ($values['mode'] === 'closed' && !$values['windows']
                || in_array($values['mode'], ['unknown','inherit'], true) && $values['windows']))) {
            outdoors_reject('Season text, meaning and date ranges must be corrected together.');
        }
        if (isset($rule['methods']) && !$rule['methods'] && in_array($values['mode'], ['open','restricted'], true)) {
            outdoors_reject('Publish a new hunting edition with reviewed methods before opening an unclassified season.');
        }
        $values['season'] = outdoors_text($values['season']);
        $guide = outdoors_data($root, match ($rule['kind']) {
            'trap' => 'trapping', 'hunt', 'bird' => 'hunting', default => 'fishing',
        });
        $start = $guide[$rule['kind'] === 'bird' ? 'federalFrom' : 'from'];
        $end = $guide[$rule['kind'] === 'bird' ? 'federalThrough' : 'through'];
        if (isset($rule['year'])) {
            $start = $rule['year'].'-01-01';
            $end = $rule['year'].'-12-31';
        }
        foreach ($values['windows'] as $window) {
            if (!is_array($window) || count($window) !== 2 || outdoors_date($window[0]) > outdoors_date($window[1])
                || $window[0] < $start || $window[1] > $end) {
                outdoors_reject('Keep date ranges inside the guide edition.');
            }
        }
    }
    foreach (['limits', 'requirements'] as $field) {
        if (!array_key_exists($field, $values)) continue;
        if (!is_array($values[$field]) || count($values[$field]) > 40) outdoors_reject();
        $values[$field] = array_map(fn($v) => outdoors_text($v), $values[$field]);
    }
    if (array_key_exists('conditional', $values) && !is_bool($values['conditional'])) outdoors_reject();
    return $values;
}

function outdoors_local_update(mixed $items, string $id, string $source, array $prior, bool $map = false): array
{
    if (!is_array($items) || count($items) > 100) outdoors_reject();
    $kept = array_values(array_filter($prior, fn($item) => $item['source'] !== $source));
    foreach ($items as $i => $item) {
        if (!accounts_fields($item, ['activity','text','effect','applies'], ['from','through'])
            || !in_array($item->activity, $map ? [OutdoorsEdition::activity(), 'both'] : ['hunting','fishing','trapping','both'], true)
            || !in_array($item->effect, ['note','closed','restricted'], true)) outdoors_reject();
        $entry = ['id' => $id.'-'.substr(hash('sha256', $source), 0, 10).'-'.$i, 'source' => $source,
            'activity' => $item->activity, 'text' => outdoors_text($item->text),
            'effect' => $item->effect, 'applies' => outdoors_text($item->applies, 180)];
        foreach (['from','through'] as $date) {
            if (property_exists($item, $date)) $entry[$date] = outdoors_date($item->$date);
        }
        if (($entry['from'] ?? '') > ($entry['through'] ?? '9999-12-31')) outdoors_reject();
        $kept[] = $entry;
    }
    return $kept;
}

/** Rule sources and guide dependencies that must be checked before publication. */
function outdoors_required(string $root, array $bundle): array
{
    $required = [];
    foreach (outdoors_data($root, 'sources') as $source) {
        if (!str_starts_with($source['scope'], 'local:')) $required[$source['id']] = true;
    }
    foreach (outdoors_data($root, 'authorities') as $area) {
        foreach ($bundle['local'][$area['id']] ?? $area['rules'] as $rule) $required[$rule['source']] = true;
        if ($area['complete'] && !empty($area['research']['source'])) $required[$area['research']['source']] = true;
    }
    return $required;
}

/** Known conflicts follow individual entries. An order can change for an
 * unrelated species while these entries are still awaiting clarification. */
function outdoors_holds(string $root, array $bundle): array
{
    $holds = [];
    if (OutdoorsEdition::activity() === 'hunting' && outdoors_data($root, 'catalog')['schema'] === 2) return $holds;
    foreach (outdoors_data($root, 'fishing')['rules'] as $r) {
        if (!empty($r['review']) && empty($bundle['changes'][$r['id']]['resolved'])) {
            $holds['order-'.$r['zone']][] = $r['id'];
        }
    }
    return $holds;
}

/** Reject stale browser comparisons, even when the same source changed twice during review. */
function outdoors_decision(PDO $db, string $root, stdClass $body, string $operator, bool $rollback): array
{
    return outdoors_transaction($db, function () use ($db, $root, $body, $operator, $rollback) {
        $meta = outdoors_meta($db, $root);
        $row = outdoors_source($db, $root, $body->id ?? null);
        $previous = outdoors_query($db, 'SELECT previous FROM alerts WHERE source=?', [$row['id']])->fetchColumn() ?: null;
        if (!$row['observed'] || $row['observed'] !== ($body->observed ?? null)
            || $previous !== ($body->previous ?? null)
            || $row['approved'] !== ($body->approved ?? null) || $meta['release'] !== ($body->release ?? null)
            || $meta['edition'] !== ($body->edition ?? null)) {
            accounts_fail(409, 'changed_review', 'The guide or source changed. Reopen the comparison.');
        }
        $note = outdoors_text($body->note ?? null, 500);
        $old = $row['approved'];
        $approved = $row['observed'];
        if ($rollback) {
            $last = outdoors_query($db, 'SELECT * FROM reviews WHERE edition=? AND action=? AND reverted IS NULL ORDER BY id DESC LIMIT 1',
                [$meta['edition'], 'approve'])->fetch();
            if (!$last || $last['source'] !== $row['id'] || $last['new_bundle'] !== $meta['release']
                || $last['id'] !== ($body->review ?? null)) {
                accounts_fail(409, 'changed_review', 'Only the most recent active approval can be rolled back.');
            }
            $release = $last['old_bundle'];
            $approved = $last['old_hash'];
            outdoors_query($db, 'UPDATE reviews SET reverted=? WHERE id=?', [time(), $last['id']]);
        } else {
            if ($row['problem'] || !$row['checked'] || $row['checked'] > time() || time() - $row['checked'] >= 172800) {
                accounts_fail(409, 'stale_review', 'A fresh, successful check is needed before approval.');
            }
            $bundle = json_decode(outdoors_bundle($db, $meta['release']), true, 32, JSON_THROW_ON_ERROR);
            [$rules, $areas] = outdoors_scope($root, $row, $bundle);
            $edits = $body->changes ?? null;
            $local = $body->local ?? null;
            if (!$edits instanceof stdClass || !$local instanceof stdClass
                || count(get_object_vars($edits)) > 100 || ($body->verified ?? null) !== true) {
                outdoors_reject('Verify the source and all affected entries before approval.');
            }
            $isOrder = str_starts_with($row['id'], 'order-');
            $holds = $isOrder ? (outdoors_holds($root, $bundle)[$row['id']] ?? []) : [];
            if (!$row['pending'] && (!$holds || !get_object_vars($edits) || $old !== $approved)) {
                accounts_fail(409, 'stale_review', 'There is no pending change for this source.');
            }
            foreach ($edits as $id => $patch) {
                if (!isset($rules[$id])) outdoors_reject('This rule is outside the affected scope.');
                if (!$row['pending'] && (!in_array($id, $holds, true) || ($patch->resolved ?? null) !== true)) {
                    outdoors_reject('Only a verified resolution can change an already reviewed order.');
                }
                if (is_object($patch) && property_exists($patch, 'resolved') && $row['id'] !== 'order-'.$rules[$id]['zone']) {
                    outdoors_reject('Resolve this entry when reviewing its zone variation order.');
                }
                $change = outdoors_rule_update($patch, $rules[$id], $root);
                $bundle['changes'][$id] = array_replace($bundle['changes'][$id] ?? [], $change);
            }
            if ($isOrder) {
                $stillHeld = array_values(array_filter($holds, fn($id) => empty($bundle['changes'][$id]['resolved'])));
                if (($body->keepPaused ?? []) !== $stillHeld) {
                    outdoors_reject('Confirm which flagged entries must remain paused or stage a verified resolution.');
                }
                if ($stillHeld) $note .= ' · Kept paused · '.implode(', ', $stillHeld);
            }
            foreach ($local as $id => $items) {
                if (!isset($areas[$id])) outdoors_reject('This site is outside the affected scope.');
                $bundle['local'][$id] = outdoors_local_update($items, $id, $row['id'], $areas[$id]['rules'],
                    outdoors_data($root, 'catalog')['schema'] === 2);
            }
            $release = outdoors_publish($db, $meta['edition'], $bundle['changes'], $bundle['local']);
        }
        outdoors_query($db, 'DELETE FROM alerts WHERE source=?', [$row['id']]);
        outdoors_query($db, 'UPDATE sources SET approved=?, pending=? WHERE id=?',
            [$approved, $rollback ? 1 : 0, $row['id']]);
        outdoors_query($db, 'UPDATE monitor SET serial=serial+1, release=? WHERE id=1', [$release]);
        outdoors_query($db, 'INSERT INTO reviews(edition,source,occurred,operator,action,old_hash,new_hash,old_bundle,new_bundle,note)
            VALUES (?,?,?,?,?,?,?,?,?,?)', [$meta['edition'], $row['id'], time(), $operator,
            $rollback ? 'rollback' : 'approve', $old, $row['observed'], $meta['release'], $release, $note]);
        return ['release' => $release, 'review' => (int)$db->lastInsertId(), 'pending' => $rollback];
    });
}

function outdoors_page(PDO $db, ?string $hash): ?array
{
    if ($hash === null) return null;
    $document = outdoors_query($db, 'SELECT * FROM documents WHERE digest=?', [$hash])->fetch();
    if ($document) {
        return ['hash' => $hash, 'type' => $document['format'], 'bytes' => $document['bytes'],
            'content' => null, 'parts' => (int)ceil($document['bytes']/OUTDOORS_PART_SIZE)];
    }
    $page = outdoors_query($db, 'SELECT * FROM pages WHERE digest=?', [$hash])->fetch();
    if (!$page || ($body = gzdecode($page['payload'])) === false || !hash_equals($hash, hash('sha256', $body))) {
        accounts_fail(503, 'document_missing', 'A stored comparison could not be verified.');
    }
    return ['hash' => $hash, 'type' => $page['format'],
        'content' => $page['format'] === 'text' ? $body : null, 'bytes' => strlen($body)];
}

function outdoors_admin(string $root, stdClass $body, string $operator): array
{
    $activity = property_exists($body, 'activity') ? $body->activity : 'hunting';
    return OutdoorsEdition::run($activity, static fn() => outdoors_admin_current($root, $body, $operator));
}

function outdoors_admin_current(string $root, stdClass $body, string $operator): array
{
    $db = outdoors_store($root);
    $action = $body->action;
    if (in_array($action, ['outdoors-approve', 'outdoors-rollback'], true)) {
        return outdoors_decision($db, $root, $body, $operator, $action === 'outdoors-rollback');
    }
    return outdoors_transaction($db, function () use ($db, $root, $body, $action) {
        $meta = outdoors_meta($db, $root);
        if ($action === 'outdoors-queue') {
            $bundle = json_decode(outdoors_bundle($db, $meta['release']), true, 32, JSON_THROW_ON_ERROR);
            $holds = outdoors_holds($root, $bundle);
            $required = outdoors_required($root, $bundle);
            $rows = $db->query('SELECT id, checked, attempted, pending, approved IS NOT NULL AS hasPrior,
                EXISTS(SELECT 1 FROM alerts WHERE source=sources.id) AS hasComparison,
                observed IS NOT NULL AS fetched, problem, priority FROM sources
                ORDER BY (pending AND approved IS NOT NULL) DESC, (problem IS NOT NULL) DESC, priority, pending DESC, id')->fetchAll();
            $sources = array_column(outdoors_data($root, 'sources'), null, 'id');
            $last = outdoors_query($db, 'SELECT id,source FROM reviews WHERE edition=? AND action=? AND reverted IS NULL
                ORDER BY id DESC LIMIT 1', [$meta['edition'], 'approve'])->fetch();
            return ['items' => array_map(fn($r) => $r + $sources[$r['id']] +
                ['required'=>isset($required[$r['id']]), 'held'=>count($holds[$r['id']] ?? [])], $rows), 'last' => $last ?: null];
        }
        $row = outdoors_source($db, $root, $body->id ?? null);
        $previous = outdoors_query($db, 'SELECT previous FROM alerts WHERE source=?', [$row['id']])->fetchColumn() ?: null;
        if ($action === 'outdoors-file') {
            $hash = $body->hash ?? null;
            $part = $body->part ?? null;
            if (!is_string($hash) || !in_array($hash, [$row['approved'], $row['observed'], $previous], true)
                || !is_int($part) || $part < 0 || $part >= OUTDOORS_DOCUMENT_LIMIT / OUTDOORS_PART_SIZE) outdoors_reject();
            $payload = outdoors_query($db, 'SELECT payload FROM document_parts WHERE digest=? AND part=?', [$hash, $part])->fetchColumn();
            if ($payload === false) outdoors_reject('This document part is unavailable. Reopen the comparison.');
            return ['file' => base64_encode($payload)];
        }
        $bundle = json_decode(outdoors_bundle($db, $meta['release']), true, 32, JSON_THROW_ON_ERROR);
        [$rules, $areas] = outdoors_scope($root, $row, $bundle);
        $history = outdoors_query($db, 'SELECT id,action,occurred,note,old_hash,new_hash,reverted FROM reviews
            WHERE source=? AND edition=? ORDER BY id DESC LIMIT 12', [$row['id'], $meta['edition']])->fetchAll();
        unset($row['etag'], $row['modified']);
        return ['source' => $row, 'edition' => $meta['edition'], 'release' => $meta['release'],
            'previous' => outdoors_page($db, $previous),
            'before' => outdoors_page($db, $row['approved']), 'after' => outdoors_page($db, $row['observed']),
            'rules' => array_values($rules), 'areas' => (object)$areas, 'history' => $history];
    }, false);
}
