<?php
declare(strict_types=1);

// CLI helper. The actual source list ships with the integrity-checked public guide.
function outdoors_initialize(PDO $db, string $root): int
{
    $edition = outdoors_data($root, 'catalog')['edition'];
    $sources = outdoors_data($root, 'sources');
    return outdoors_transaction($db, function () use ($db, $edition, $sources) {
        $previous = $db->query('SELECT * FROM monitor WHERE id=1')->fetch();
        if ($previous && $previous['edition'] === $edition) return count($sources);
        $release = outdoors_publish($db, $edition, [], []);
        outdoors_query($db, 'INSERT INTO monitor(id,edition,serial,release) VALUES (1,?,1,?)
            ON CONFLICT(id) DO UPDATE SET edition=excluded.edition,serial=serial+1,release=excluded.release',
            [$edition, $release]);
        $db->exec('DELETE FROM sources');
        $seen = [];
        foreach ($sources as $s) {
            if (isset($seen[$s['id']]) || !preg_match('/^[a-z0-9-]+$/D', $s['id'])
                || !outdoors_valid_url($s['url'])) throw new RuntimeException('Invalid source registration '.$s['id']);
            $seen[$s['id']] = true;
            // A new data edition requires an explicit review, even if the source HTML is identical.
            $priority = str_starts_with($s['scope'], 'local:') ? (str_starts_with($s['id'], 'directory-') ? 2 : 1) : 0;
            outdoors_query($db, 'INSERT INTO sources(id,url,priority) VALUES (?,?,?)', [$s['id'],$s['url'],$priority]);
        }
        return count($sources);
    });
}

function outdoors_valid_url(string $url): bool
{
    $parts = parse_url($url);
    return $parts && ($parts['scheme'] ?? '') === 'https'
        && !array_intersect(['user', 'pass', 'port', 'fragment'], array_keys($parts))
        && preg_match('/^[a-z0-9.-]+\.[a-z]{2,}$/iD', $parts['host'] ?? '') === 1
        && !preg_match('/[\x00-\x20\\\\]/', $url);
}

function outdoors_clean(string $body, string $type): array
{
    if (strlen($body) > OUTDOORS_DOCUMENT_LIMIT) throw new RuntimeException('invalid_length');
    if (str_starts_with($body, '%PDF-') && str_contains(substr($body, -2048), '%%EOF')) return ['pdf', $body];
    if (str_starts_with($body, "PK\x03\x04") && str_contains($body, 'xl/workbook.xml')) return ['xlsx', $body];
    if (!preg_match('~^(?:text/html|application/xhtml\+xml|text/plain)(?:;|$)~i', $type)
        || !mb_check_encoding($body, 'UTF-8')) throw new RuntimeException('invalid_content');
    if (preg_match('~<title[^>]*>[^<]*(?:access denied|just a moment|not found|forbidden|page introuvable|captcha|sign in)~i', $body))
        throw new RuntimeException('unavailable_content');
    if (!str_starts_with($type, 'text/plain')) {
        if (preg_match('~<main\b[^>]*>(.*?)</main>~is', $body, $match)) $body = $match[1];
        $body = preg_replace('~<(script|style|noscript|nav|footer|svg)\b[^>]*>.*?</\1>~is', ' ', $body);
        // A new PDF, order or notice link is a change even when the visible link text is unchanged.
        $body = preg_replace_callback('~<a\b[^>]*\bhref=["\']([^"\']+)["\'][^>]*>~i',
            static fn($a) => ' ['.htmlspecialchars($a[1], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8').'] ', $body);
        $body = preg_replace('~</?(?:li|section|tr|p|h[1-6]|br|div|article)\b[^>]*>~i', "\n", $body);
        $body = html_entity_decode(strip_tags(str_replace(['</td>', '</th>'], ' | ', $body)), ENT_QUOTES | ENT_HTML5, 'UTF-8');
    }
    $body = preg_replace('/[^\S\n]+/u', ' ', $body);
    $body = trim(preg_replace('/ *\n(?: *\n)* */', "\n", $body));
    if (strlen($body) < 80 || strlen($body) > 4 * 1024 * 1024) throw new RuntimeException('invalid_length');
    return ['text', $body];
}

/** Fetch only enrolled HTTPS sources. Resolve and pin a public address for every connection. */
function outdoors_fetch(array $row): array
{
    $url = $row['url'];
    $origin = strtolower((string)parse_url($url, PHP_URL_HOST));
    $common = preg_replace('/^www\./', '', $origin);
    $deadline = microtime(true) + 25;
    for ($hop = 0; $hop < 4; $hop++) {
        $host = strtolower((string)parse_url($url, PHP_URL_HOST));
        if (!outdoors_valid_url($url) || preg_replace('/^www\./', '', $host) !== $common) {
            throw new RuntimeException('redirect_needs_review');
        }
        $ips = gethostbynamel($host) ?: [];
        if (!$ips || array_filter($ips, fn($ip) => !filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_GLOBAL_RANGE))) {
            throw new RuntimeException('dns_unavailable');
        }
        $curl = curl_init($url);
        $headers = ['Accept: text/html, application/pdf, application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'];
        foreach (['etag' => 'If-None-Match','modified' => 'If-Modified-Since'] as $key => $header) {
            if ($row[$key] && !preg_match('/[\r\n]/', $row[$key])) $headers[] = $header.': '.$row[$key];
        }
        $received = [];
        $bytes = '';
        $max = preg_match('/\.(?:pdf|xlsx?)(?:\?|$)/i', $row['url']) ? OUTDOORS_DOCUMENT_LIMIT : 5242880;
        curl_setopt_array($curl, [
            CURLOPT_PROTOCOLS => CURLPROTO_HTTPS, CURLOPT_FOLLOWLOCATION => false, CURLOPT_ENCODING => '',
            CURLOPT_SSL_VERIFYPEER => true, CURLOPT_SSL_VERIFYHOST => 2, CURLOPT_PROXY => '',
            CURLOPT_CONNECTTIMEOUT => 6, CURLOPT_TIMEOUT => max(1, (int)ceil($deadline-microtime(true))),
            CURLOPT_HTTPHEADER => $headers, CURLOPT_USERAGENT => 'AustinGarrod.ca Ontario Outdoors source checks/1.0',
            CURLOPT_RESOLVE => [$host.':443:'.$ips[0]],
            CURLOPT_HEADERFUNCTION => static function ($ch, $line) use (&$received) {
                if (str_contains($line, ':')) {
                    [$name,$value] = explode(':', $line, 2);
                    if (strlen($value) <= 2048) $received[strtolower(trim($name))] = trim($value);
                }
                return strlen($line);
            },
            CURLOPT_WRITEFUNCTION => static function ($ch, $part) use (&$bytes, $max) {
                if (strlen($bytes) + strlen($part) > $max) return 0;
                $bytes .= $part;
                return strlen($part);
            },
        ]);
        $ok = curl_exec($curl);
        $status = curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
        if ($ok === false) throw new RuntimeException('transfer_'.curl_errno($curl));
        if ($status === 304 && $row['observed'] && ($row['etag'] || $row['modified'])) {
            return ['hash' => $row['observed'], 'etag' => $row['etag'], 'modified' => $row['modified']];
        }
        if (in_array($status, [301,302,303,307,308], true) && isset($received['location'])) {
            $url = curl_getinfo($curl, CURLINFO_REDIRECT_URL);
            continue;
        }
        if ($status !== 200) throw new RuntimeException('http_'.$status);
        [$format, $content] = outdoors_clean($bytes, $received['content-type'] ?? '');
        foreach ([$row['url'], $url] as $address) {
            if ((preg_match('/\.pdf(?:\?|$)/i', $address) && $format !== 'pdf')
                || (preg_match('/\.xlsx?(?:\?|$)/i', $address) && $format !== 'xlsx')) throw new RuntimeException('unexpected_document');
        }
        return ['hash' => hash('sha256', $content), 'content' => $content, 'format' => $format,
            'etag' => $received['etag'] ?? null, 'modified' => $received['last-modified'] ?? null];
    }
    throw new RuntimeException('redirect_limit');
}

function outdoors_cache_page(PDO $db, array $page): void
{
    if (!hash_equals($page['hash'], hash('sha256', $page['content']))) throw new RuntimeException('digest_mismatch');
    if ($page['format'] === 'text') {
        if (!outdoors_query($db, 'SELECT 1 FROM pages WHERE digest=?', [$page['hash']])->fetchColumn()) {
            outdoors_query($db, 'INSERT INTO pages(digest,format,payload) VALUES (?,?,?)',
                [$page['hash'], 'text', gzencode($page['content'], 6)]);
        }
        return;
    }
    // PDF and Office files are already compressed. Keep memory bounded even
    // when the annual guide is large. Parts and metadata commit together.
    $size = strlen($page['content']);
    if (!in_array($page['format'], ['pdf','xlsx'], true) || !$size || $size > OUTDOORS_DOCUMENT_LIMIT) {
        throw new RuntimeException('invalid_document');
    }
    $insert = outdoors_query($db, 'INSERT OR IGNORE INTO documents VALUES (?,?,?)', [$page['hash'],$page['format'],$size]);
    if (!$insert->rowCount()) return;
    $part = $db->prepare('INSERT INTO document_parts VALUES (?,?,?)');
    for ($start = 0, $i = 0; $start < $size; $start += OUTDOORS_PART_SIZE, $i++) {
        $part->bindValue(1, $page['hash']);
        $part->bindValue(2, $i, PDO::PARAM_INT);
        $part->bindValue(3, substr($page['content'], $start, OUTDOORS_PART_SIZE), PDO::PARAM_LOB);
        $part->execute();
    }
}

// Preserve every signed comparison, the current evidence, and the previous
// unapproved observation in case the authority changes a page back overnight.
function outdoors_prune(PDO $db): void
{
    outdoors_transaction($db, function () use ($db) {
        $unused = ' WHERE digest NOT IN (SELECT observed FROM sources WHERE observed IS NOT NULL
            UNION SELECT approved FROM sources WHERE approved IS NOT NULL
            UNION SELECT previous FROM alerts UNION SELECT new_hash FROM reviews
            UNION SELECT old_hash FROM reviews WHERE old_hash IS NOT NULL)';
        $db->exec('DELETE FROM pages'.$unused);
        $db->exec('DELETE FROM documents'.$unused);
    });
}

function outdoors_record(PDO $db, array $row, ?array $page, ?string $error, int $time): void
{
    outdoors_transaction($db, function () use ($db, $row, $page, $error, $time) {
        $prior = outdoors_query($db, 'SELECT * FROM sources WHERE id=?', [$row['id']])->fetch();
        if (!$prior || $prior['url'] !== $row['url'] || $prior['observed'] !== $row['observed']
            || $prior['attempted'] !== $row['attempted']) throw new RuntimeException('stale_check');
        if (!$page) {
            // Failures never re-date the last successful check or clear an outstanding review.
            outdoors_query($db, 'UPDATE sources SET attempted=?, problem=? WHERE url=?', [$time, $error, $row['url']]);
            return;
        }
        if (isset($page['content'])) {
            outdoors_cache_page($db, $page);
        } elseif ($page['hash'] !== $prior['observed']) {
            throw new RuntimeException('invalid_revalidation');
        }
        // One publication can affect multiple scopes, each with its own approval.
        // Record the same evidence for all of them in a single transaction.
        $peers = outdoors_query($db, 'SELECT * FROM sources WHERE url=?', [$row['url']])->fetchAll();
        foreach ($peers as $peer) {
            if ($peer['observed'] && $peer['observed'] !== $page['hash'] && $peer['observed'] !== $peer['approved']) {
                outdoors_query($db, 'INSERT OR REPLACE INTO alerts VALUES (?,?)', [$peer['id'],$peer['observed']]);
            }
            $pending = $peer['pending'] || $peer['approved'] !== $page['hash'];
            outdoors_query($db, 'UPDATE sources SET observed=?,checked=?,attempted=?,pending=?,problem=NULL,etag=?,modified=? WHERE id=?',
                [$page['hash'], $time, $time, $pending ? 1 : 0, $page['etag'] ?? null, $page['modified'] ?? null, $peer['id']]);
        }
        $db->exec('UPDATE monitor SET serial=serial+1 WHERE id=1');
    });
}

function outdoors_due(PDO $db, int $time, int $count): array
{
    // First calls of the day take priority over retries. Broken sites must not
    // starve the rest of the directory or generate an hourly request forever.
    $query = 'SELECT * FROM sources WHERE (checked IS NULL OR checked<=?) AND (attempted IS NULL OR attempted<=?)
        AND id=(SELECT s.id FROM sources s WHERE s.url=sources.url ORDER BY priority,id LIMIT 1)
        ORDER BY CASE WHEN attempted IS NULL OR attempted <= ? THEN 0 ELSE 1 END,
            priority, attempted IS NOT NULL, attempted, id LIMIT '.max(1, min(100, $count));
    return outdoors_query($db, $query, [$time - 82800, $time - 21600, $time - 82800])->fetchAll();
}

/** Contact-only records can remain incomplete. Every published rule needs fresh evidence. */
function outdoors_report(PDO $db, string $root, int $now): array
{
    return outdoors_transaction($db, function () use ($db, $root, $now) {
        $meta = outdoors_meta($db, $root);
        $sources = outdoors_data($root, 'sources');
        $mustCheck = [];
        foreach ($sources as $source) {
            if (!str_starts_with($source['scope'], 'local:')) $mustCheck[$source['id']] = true;
        }
        $release = json_decode(outdoors_bundle($db, $meta['release']), true, 32, JSON_THROW_ON_ERROR);
        foreach (outdoors_data($root, 'authorities') as $area) {
            $rules = $release['local'][$area['id']] ?? $area['rules'];
            foreach ($rules as $rule) $mustCheck[$rule['source']] = true;
            if ($area['complete'] && !empty($area['research']['source'])) $mustCheck[$area['research']['source']] = true;
        }
        $report = ['at'=>$now, 'total'=>0,'paused'=>0,'failed'=>0,'unreviewed'=>0,'stale'=>0,'overdue'=>0,
            'attemptedToday'=>0,'required'=>count($mustCheck),'unready'=>0,'contactsToCheck'=>0,'lastCheck'=>null,
            'urls'=>(int)$db->query('SELECT COUNT(DISTINCT url) FROM sources')->fetchColumn(),
            'storageBytes'=>(int)$db->query('PRAGMA page_count')->fetchColumn()*(int)$db->query('PRAGMA page_size')->fetchColumn()];
        foreach ($db->query('SELECT * FROM sources') as $row) {
            $unreviewed = !$row['observed'] || $row['observed'] !== $row['approved'];
            $overdue = !$row['checked'] || $row['checked'] <= $now-86400 || $row['checked'] > $now;
            $report['total']++;
            $report['paused'] += (int)$row['pending'];
            $report['failed'] += (int)($row['problem'] !== null);
            $report['overdue'] += (int)$overdue;
            $report['unreviewed'] += (int)$unreviewed;
            $report['stale'] += (int)(!$row['checked'] || $row['checked'] <= $now-172800);
            $report['attemptedToday'] += (int)($row['attempted'] > $now-86400 && $row['attempted'] <= $now);
            $report['lastCheck'] = max($row['checked'], $report['lastCheck']);
            if ($row['pending'] || $row['problem'] || $unreviewed || $overdue)
                $report[isset($mustCheck[$row['id']]) ? 'unready' : 'contactsToCheck']++;
            unset($mustCheck[$row['id']]);
        }
        $report['unready'] += count($mustCheck);
        return $meta + $report;
    }, false);
}
