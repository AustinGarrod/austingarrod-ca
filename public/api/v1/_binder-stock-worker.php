<?php

declare(strict_types=1);

require_once __DIR__.'/_binder-stock-alerts.php';
require_once __DIR__.'/_binder-stock-email.php';
require_once __DIR__.'/_auth.php';


/**
 * A required finish has one target. An any-finish slot can be filled by any of its
 * checkable alternatives and counts once, even when several alternatives are in stock.
 */
function binder_stock_targets(string $root, ?array $document, ?array $selected = null): array
{
    if ($document === null || $selected === []) return [[], []];
    $sets = master_set_index($root);
    $groups = [];
    $targets = [];
    $relatedPrintings = [];
    foreach (binder_stock_missing_slots($root, $document, $sets, $selected) as [$binder, $card, $setId, $finish, , $variants]) {
        $binderSetName = binder_stock_email_set_name((array)$sets[$binder->setId]);
        $cardKey = $setId.'/'.$card->number;
        $fullCard = $card;
        if (isset($card->sourceSetId)) {
            $relatedPrintings[$setId] ??= array_column(master_cards($root, $setId, $sets), null, 'number');
            $fullCard = $relatedPrintings[$setId][$card->number];
        }
        $offerCard = array_replace((array)$fullCard, ['variants' => array_map(static fn($v) => (array)$v, $fullCard->variants)]);
        foreach ($variants as $variant) {
            $target = ['set' => (array)$sets[$setId], 'card' => $offerCard, 'variant' => (array)$variant];
            $key = binder_offer_printing_key($target);
            $targets[$key] = $target;
            $groups[$cardKey][$finish][$key][$binder->id] = $binderSetName;
        }
    }
    return [$groups, $targets];
}

function binder_stock_observations(PDO $db, string $store, array $keys): array
{
    $observations = [];
    foreach (array_chunk($keys, 500) as $chunk) {
        $parameters = implode(',', array_fill(0, count($chunk), '?'));
        $rows = accounts_query($db, "SELECT * FROM accounts_binder_stock_observations WHERE store=? AND printing IN ($parameters)",
            [$store, ...$chunk])->fetchAll();
        $observations += array_column($rows, null, 'printing');
    }
    return $observations;
}

function binder_stock_refresh(PDO $db, array $store, array $due, array &$observations, callable $lookup, float $deadline): array
{
    $requests = array_map(static fn(array $target): array => ['target' => $target, 'stores' => [$store]], array_values($due));
    $results = $lookup($requests, $deadline);
    $name = $store['name'];
    $now = time();
    $globalDelay = $storeDelay = 0;
    foreach (array_keys($due) as $index => $key) {
        $result = $results[$index];
        $checked = $result['checkedStores']->{$name} ?? null;
        $at = $checked === null ? null : (strtotime($checked) ?: null);
        $offer = $result['offers'][0] ?? null;
        $globalDelay = max($globalDelay, $result['retryAfter'] ?? 0);
        $storeDelay = max($storeDelay, $result['storeRetryAfter']->{$name} ?? 0);
        $delay = max($result['retryAfter'] ?? 0, $result['storeRetryAfter']->{$name} ?? 0);
        $next = $at === null ? $now + ($delay > 0 ? $delay : 900) : max($now + 60, $at + ($offer ? 3600 : 4 * 3600));
        $previous = $observations[$key] ?? null;
        if ($at === null && ($previous['offer_json'] ?? null) !== null) {
            // A failed lookup cannot establish a sale or advance the previous observation's timestamp.
            $at = (int)$previous['checked_at'];
            $offer = json_decode($previous['offer_json'], true, 8, JSON_THROW_ON_ERROR);
            $offer['confirmAfter'] = $next;
        }
        $encoded = $offer === null ? null : json_encode($offer, JSON_THROW_ON_ERROR);
        accounts_query($db, 'INSERT INTO accounts_binder_stock_observations (store, printing, next_check_at, checked_at, offer_json)
            VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE next_check_at=?, checked_at=?, offer_json=?',
            [$name, $key, $next, $at, $encoded, $next, $at, $encoded]);
        $observations[$key] = ['next_check_at' => $next, 'checked_at' => $at, 'offer_json' => $encoded];
    }
    return [$globalDelay, $storeDelay];
}

function binder_stock_matches(array $groups, array $targets, array $observations, int $now,
    ?int $maxAge = BINDER_OFFER_CURRENT_SECONDS): array
{
    $matches = [];
    $possiblePrintings = [];
    $possibleWildcards = [];
    foreach ($groups as $card => $finishes) {
        $used = [];
        // Count required finishes first, then use a different printing for any-finish slots.
        $any = $finishes['*'] ?? [];
        unset($finishes['*']);
        if ($any) $finishes['*'] = $any;
        foreach ($finishes as $finish => $keys) {
            $slot = $card.':'.$finish;
            foreach ($keys as $key => $binders) {
                $row = $observations[$key] ?? null;
                $printing = $card.':'.$targets[$key]['variant']['id'];
                $checkedAt = (int)($row['checked_at'] ?? 0);
                $fresh = $checkedAt > 0 && ($maxAge === null || $checkedAt > $now - $maxAge);
                $offer = $fresh ? $row['offer_json'] : null;
                if (!$fresh || $offer !== null) {
                    $possiblePrintings[$printing] = true;
                    if ($finish === '*') $possibleWildcards[$slot] = true;
                }
                if ($offer !== null && !isset($used[$key]) && !isset($matches[$slot])) {
                    $details = json_decode($offer, true, 8, JSON_THROW_ON_ERROR);
                    // A deferred historical finish must not hide another eligible finish for the same wildcard slot.
                    if ($maxAge === null && $checkedAt <= $now - BINDER_OFFER_CURRENT_SECONDS && ($details['confirmAfter'] ?? 0) > $now) continue;
                    $matches[$slot] = ['key' => $key, 'printing' => $printing, 'binders' => $binders,
                        'checkedAt' => $checkedAt, 'offer' => $details];
                    $used[$key] = true;
                }
            }
        }
    }
    return [$matches, $possiblePrintings, $possibleWildcards];
}

function binder_stock_batch(array $due, array $observations): array
{
    $cold = array_diff_key($due, $observations);
    $overdue = array_intersect_key($due, $observations);
    uksort($overdue, static fn(string $a, string $b): int =>
        $observations[$a]['next_check_at'] <=> $observations[$b]['next_check_at']);
    // Reserve half the batch for discoveries when retries and refreshes are also due.
    $first = array_slice($cold, 0, intdiv(BINDER_OFFER_BATCH_SIZE, 2), true);
    return array_slice($first + $overdue + $cold, 0, BINDER_OFFER_BATCH_SIZE, true);
}

/** Only recheck older positives when a fresh confirmation could unlock an email. */
function binder_stock_confirm_candidates(array $alert, array $groups, array $targets, array $observations, int $now): array
{
    if ($alert['last_sent_at'] !== null && (int)$alert['last_sent_at'] + (int)$alert['cooldown_hours'] * 3600 > $now) return [];
    [$current] = binder_stock_matches($groups, $targets, $observations, $now);
    // Historical observations are hints for the next lookup. Delivery always reruns the ten-minute matcher.
    [$possible] = binder_stock_matches($groups, $targets, $observations, $now, null);
    $minimum = (int)$alert['minimum'];
    if (count($possible) < $minimum) return [];
    $previous = json_decode($alert['notified_json'], true, 8, JSON_THROW_ON_ERROR);
    $notified = array_flip($previous['printings'] ?? []);
    $wildcards = array_flip($previous['wildcards'] ?? []);
    $isNew = static fn(array $match, string $slot): bool =>
        !isset($notified[$match['printing']]) && !isset($wildcards[$slot]);
    $new = array_filter($possible, $isNew, ARRAY_FILTER_USE_BOTH);
    $currentNew = array_filter($current, $isNew, ARRAY_FILTER_USE_BOTH);
    if (!$new || ($currentNew && count($current) >= $minimum)) return [];
    $stale = array_filter(array_diff_key($new + $possible, $current),
        static fn(array $match): bool => ($match['offer']['confirmAfter'] ?? 0) <= $now);
    $keys = array_slice(array_column($stale, 'key'), 0, max(1, $minimum - count($current)));
    $ordered = [];
    foreach ($keys as $key) $ordered[$key] = $targets[$key];
    return $ordered;
}

function binder_stock_email(array $config, string $root, string $email, string $store, int $minimum, array $matches, array $targets,
    float $deadline = INF): void
{
    $manageUrl = $config['allowedOrigin'].BINDER_STOCK_ALERTS_PATH;
    $message = binder_stock_email_message($store, $minimum, $matches, $targets, $manageUrl);
    $mail = accounts_mailer($config, $root, $email);
    if (is_finite($deadline)) {
        $mail->Timeout = max(1, min($mail->Timeout, (int)floor($deadline - microtime(true))));
        $mail->getSMTPInstance()->Timelimit = $mail->Timeout;
    }
    $mail->Subject = $message['subject'];
    $mail->isHTML(true);
    $mail->Body = $message['html'];
    $mail->AltBody = $message['text'];
    $mail->send();
}

function binder_stock_run(PDO $db, array $config, string $root, ?callable $lookup = null, ?callable $send = null): string
{
    $state = [];
    return binder_stock_visit($db, $config, $root, $lookup, $send, microtime(true) + BINDER_OFFER_BATCH_BUDGET, null, null, $state);
}

// Drain due subscriptions in queue order. Reserve at most two ten-card batches per minute for a
// store that can already meet its minimum, leaving capacity for discoveries on other subscriptions.
function binder_stock_drain(PDO $db, array $config, string $root, ?array &$focus, ?callable $lookup = null, ?callable $send = null,
    ?float $finishBy = null): array
{
    $finishBy = min($finishBy ?? INF, microtime(true) + BINDER_OFFER_BATCH_BUDGET);
    $now = time();
    accounts_query($db, 'DELETE FROM accounts_binder_stock_observations WHERE next_check_at<? ORDER BY next_check_at LIMIT 500',
        [$now - 2 * 86400]);
    if (($focus['until'] ?? 0) <= $now) $focus = null;
    $priority = $focus;
    $onlyStores = null;
    $counts = [];
    while (microtime(true) + 5 < $finishBy) {
        $state = [];
        $status = binder_stock_visit($db, $config, $root, $lookup, $send, $finishBy, $priority, $onlyStores, $state);
        if ($status === 'idle' && $priority === null) break;
        if ($status !== 'idle') $counts[$status] = ($counts[$status] ?? 0) + 1;
        if ($priority !== null && empty($state['confirm'])) $focus = null;
        if ($focus === null && !empty($state['confirm'])) {
            $focus = ['user' => $state['user'], 'store' => $state['store'], 'until' => $now + 8 * 60];
        }
        $priority = null;
        if (!empty($state['globalDelay'])) {
            // Leave other Shopify subscriptions in place for the next window. Their timestamps
            // must not move behind the subscriptions that just consumed the shared quota.
            $onlyStores = array_column(array_filter(BINDER_OFFER_STORES,
                static fn(array $store): bool => ($store['provider'] ?? 'shopify') !== 'shopify'), 'name');
            if (!$onlyStores) break;
        }
    }
    return $counts;
}

function binder_stock_visit(PDO $db, array $config, string $root, ?callable $lookup, ?callable $send, float $finishBy,
    ?array $priority, ?array $onlyStores, array &$state): string
{
    $lookup ??= static fn(array $requests, float $deadline): array => binder_offer_lookups($requests, finishBy: $deadline);
    $send ??= 'binder_stock_email';
    $now = time();
    // Align rescheduling with the minute cron so an observation at :04 does not skip the next :00 invocation.
    $nextMinute = max($now - $now % 60 + 60, (int)ceil($finishBy) + 1);
    $where = 'enabled=1 AND next_check_at<=?';
    $args = [$now];
    if ($priority !== null) {
        $where .= ' AND user_id=? AND store=?';
        array_push($args, $priority['user'], $priority['store']);
    } elseif ($onlyStores !== null) {
        $where .= ' AND store IN ('.implode(',', array_fill(0, count($onlyStores), '?')).')';
        array_push($args, ...$onlyStores);
    }
    $alert = accounts_query($db, "SELECT * FROM accounts_binder_stock_alerts WHERE $where ORDER BY next_check_at, user_id, store LIMIT 1", $args)->fetch();
    if ($alert === false) return 'idle';
    $user = $alert['user_id'];
    $state = ['user' => $user, 'store' => $alert['store']];
    $store = binder_offer_stores($alert['store']);
    if (!$store) {
        accounts_query($db, 'UPDATE accounts_binder_stock_alerts SET next_check_at=? WHERE user_id=? AND store=? AND revision=?',
            [$now + 86400, $user, $alert['store'], $alert['revision']]);
        return 'unsupported-store';
    }

    // Move this subscription to the back of the queue even if the retailer or SMTP later fails.
    accounts_query($db, 'UPDATE accounts_binder_stock_alerts SET next_check_at=? WHERE user_id=? AND store=? AND revision=?',
        [$now + 900, $user, $alert['store'], $alert['revision']]);
    $document = accounts_document($db, $user, 'pokedex-binder', 'master-sets');
    $selection = binder_stock_selection($db, $user);
    $selected = $selection['mode'] === 'selected' ? array_fill_keys($selection['slots'], true) : null;
    [$groups, $targets] = binder_stock_targets($root, $document, $selected);
    $observations = binder_stock_observations($db, $alert['store'], array_keys($targets));
    $due = array_filter($targets, static fn(string $key): bool => ($observations[$key]['next_check_at'] ?? 0) <= $now, ARRAY_FILTER_USE_KEY);
    $confirm = binder_stock_confirm_candidates($alert, $groups, $targets, $observations, $now);
    $queue = $confirm ? array_slice($confirm, 0, ($priority === null ? 1 : 2) * BINDER_OFFER_BATCH_SIZE, true)
        : binder_stock_batch($due, $observations);
    $lookupsBy = min($finishBy, microtime(true) + ($priority === null ? BINDER_OFFER_SINGLE_BUDGET : 2 * BINDER_OFFER_SINGLE_BUDGET));
    $globalDelay = $storeDelay = 0;
    foreach (array_chunk($queue, BINDER_OFFER_BATCH_SIZE, true) as $batch) {
        if (microtime(true) + 5 >= $lookupsBy) break;
        [$globalDelay, $storeDelay] = binder_stock_refresh($db, $store[0], $batch, $observations, $lookup, $lookupsBy);
        if ($globalDelay > 0 || $storeDelay > 0) break;
    }
    $now = time();
    [$matches, $possiblePrintings, $possibleWildcards] = binder_stock_matches($groups, $targets, $observations, $now);
    $lastChecked = max(0, (int)$alert['last_checked_at'], ...array_map(
        static fn(array $row): int => (int)$row['checked_at'], array_values($observations)));
    $state['globalDelay'] = $globalDelay;
    $state['confirm'] = (bool)binder_stock_confirm_candidates($alert, $groups, $targets, $observations, $now);
    $stillDue = array_any(array_keys($due), static fn(string $key): bool => ($observations[$key]['next_check_at'] ?? 0) <= $now);
    $more = $stillDue || $state['confirm'];
    $next = $more ? $nextMinute : $now + 900;
    foreach ($observations as $row) {
        if ($row['next_check_at'] > $now) $next = min($next, max($nextMinute, (int)$row['next_check_at']));
    }
    $next = max($next, $now + $storeDelay);

    $delivery = accounts_transaction($db, static function () use ($db, $alert, $user, $document,
        $matches, $possiblePrintings, $possibleWildcards, $lastChecked, $next, $now): string|array {
        accounts_lock_user($db, $user);
        $current = accounts_query($db, 'SELECT * FROM accounts_binder_stock_alerts WHERE user_id=? AND store=? FOR UPDATE',
            [$user, $alert['store']])->fetch();
        if (!$current || !$current['enabled'] || $current['revision'] !== $alert['revision']) return 'settings-changed';
        $live = accounts_document($db, $user, 'pokedex-binder', 'master-sets', true);
        if (($live['revision'] ?? null) !== ($document['revision'] ?? null)) {
            accounts_query($db, 'UPDATE accounts_binder_stock_alerts SET next_check_at=? WHERE user_id=? AND store=?',
                [$now + 60, $user, $alert['store']]);
            return 'binder-changed';
        }

        $previous = json_decode($current['notified_json'], true, 8, JSON_THROW_ON_ERROR);
        $printings = array_intersect_key(array_fill_keys($previous['printings'] ?? [], true), $possiblePrintings);
        $wildcards = array_intersect_key(array_fill_keys($previous['wildcards'] ?? [], true), $possibleWildcards);
        $new = array_filter($matches, static fn(array $match, string $slot): bool =>
            !isset($printings[$match['printing']]) && !isset($wildcards[$slot]), ARRAY_FILTER_USE_BOTH);
        $priorSentAt = $current['last_sent_at'];
        $email = accounts_query($db, 'SELECT email FROM accounts_users WHERE id=?', [$user])->fetchColumn();
        $minimum = (int)$current['minimum'];
        $cooldownSeconds = (int)$current['cooldown_hours'] * 3600;
        $ready = $email !== false && $new && count($matches) >= $minimum
            && ($priorSentAt === null || (int)$priorSentAt <= $now - $cooldownSeconds);
        $notified = ['printings' => array_keys($printings), 'wildcards' => array_keys($wildcards)];
        // Reserve the cooldown before SMTP and release the account locks. If transport fails
        // ambiguously, the unconfirmed matches remain eligible after the cooldown.
        accounts_query($db, 'UPDATE accounts_binder_stock_alerts SET next_check_at=?, last_checked_at=?, last_sent_at=?, notified_json=?
            WHERE user_id=? AND store=?', [$next, $lastChecked ?: null, $ready ? $now : $priorSentAt, json_encode($notified, JSON_THROW_ON_ERROR),
            $user, $alert['store']]);
        if (!$ready) return 'checked';
        $printings += array_fill_keys(array_column($matches, 'printing'), true);
        $wildcards += array_filter($matches, static fn(string $slot): bool => str_ends_with($slot, ':*'), ARRAY_FILTER_USE_KEY);
        return ['email' => $email, 'minimum' => $minimum, 'matches' => $new + $matches, 'priorSentAt' => $priorSentAt,
            'notified' => ['printings' => array_keys($printings), 'wildcards' => array_keys($wildcards)]];
    });
    if (is_string($delivery)) return $delivery;

    $current = accounts_query($db, "SELECT a.revision, a.enabled, d.revision AS binder_revision
        FROM accounts_binder_stock_alerts a LEFT JOIN accounts_documents d
            ON d.user_id=a.user_id AND d.app='pokedex-binder' AND d.document='master-sets'
        WHERE a.user_id=? AND a.store=?", [$user, $alert['store']])->fetch();
    $oldest = min(array_column($delivery['matches'], 'checkedAt'));
    if (microtime(true) + 1 >= $finishBy || $oldest + BINDER_OFFER_CURRENT_SECONDS <= time()
        || !$current || !$current['enabled'] || $current['revision'] !== $alert['revision']
        || $current['binder_revision'] !== ($document['revision'] ?? null)) {
        accounts_query($db, 'UPDATE accounts_binder_stock_alerts SET last_sent_at=?,
            next_check_at=IF(revision=?,LEAST(next_check_at,?),next_check_at) WHERE user_id=? AND store=? AND last_sent_at=?',
            [$delivery['priorSentAt'], $alert['revision'], $nextMinute, $user, $alert['store'], $now]);
        return 'delivery-cancelled';
    }
    $send($config, $root, $delivery['email'], $alert['store'], $delivery['minimum'], $delivery['matches'], $targets, $finishBy);
    accounts_query($db, 'UPDATE accounts_binder_stock_alerts SET notified_json=? WHERE user_id=? AND store=? AND last_sent_at=? AND revision=?',
        [json_encode($delivery['notified'], JSON_THROW_ON_ERROR), $user, $alert['store'], $now, $alert['revision']]);
    return 'sent';
}
