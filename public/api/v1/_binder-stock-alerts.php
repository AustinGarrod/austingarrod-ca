<?php

declare(strict_types=1);

require_once __DIR__.'/_sync.php';
require_once __DIR__.'/_binder-stock-selection.php';
require_once dirname(__DIR__, 2).'/utilities/pokemon-binder/api/_offers.php';

const BINDER_STOCK_DEFAULT_COOLDOWN_HOURS = 24;
const BINDER_STOCK_MAX_COOLDOWN_HOURS = 65535;

function binder_stock_rows(PDO $db, string $user): array
{
    return accounts_query($db, 'SELECT * FROM accounts_binder_stock_alerts WHERE user_id=? ORDER BY store', [$user])->fetchAll();
}

function binder_stock_revision(array $rows, string $selectionRevision): string
{
    return hash('sha256', implode(',', array_column($rows, 'revision')).$selectionRevision);
}

function binder_stock_settings(PDO $db, string $user): array
{
    $rows = array_values(array_filter(binder_stock_rows($db, $user), static fn(array $row): bool => (bool)$row['enabled']));
    $selection = binder_stock_selection($db, $user);
    return [
        'revision' => binder_stock_revision($rows, $selection['revision']),
        'cardSelection' => ['mode' => $selection['mode'], 'slots' => $selection['slots']],
        'hasSyncedBinders' => (int)accounts_query($db, "SELECT JSON_LENGTH(state_json, '$.binders') FROM accounts_documents
            WHERE user_id=? AND app='pokedex-binder' AND document='master-sets'", [$user])->fetchColumn() > 0,
        'alerts' => array_map(static fn(array $row): array => [
            'store' => $row['store'], 'minimum' => (int)$row['minimum'],
            'cooldownHours' => (int)$row['cooldown_hours'],
            'lastCheckedAt' => $row['last_checked_at'] === null ? null : gmdate(DATE_ATOM, (int)$row['last_checked_at']),
        ], $rows),
    ];
}

function binder_stock_save(PDO $db, string $user, array $session, stdClass $body): array
{
    $stores = array_column(BINDER_OFFER_STORES, 'name');
    if (!accounts_fields($body, ['revision', 'alerts'], ['cardSelection']) || !is_string($body->revision)
        || !preg_match('/^[a-f0-9]{64}$/D', $body->revision)
        || !is_array($body->alerts) || count($body->alerts) > count($stores)) {
        accounts_fail(422, 'invalid_alerts', 'Choose known stores and a minimum from 1 to 100.');
    }
    $requested = [];
    foreach ($body->alerts as $alert) {
        if (!accounts_fields($alert, ['store', 'minimum'], ['cooldownHours']) || !in_array($alert->store, $stores, true)
            || isset($requested[$alert->store]) || !is_int($alert->minimum) || $alert->minimum < 1 || $alert->minimum > 100) {
            accounts_fail(422, 'invalid_alerts', 'Choose known stores and a minimum from 1 to 100.');
        }
        if (property_exists($alert, 'cooldownHours') && (!is_int($alert->cooldownHours)
            || $alert->cooldownHours < 1 || $alert->cooldownHours > BINDER_STOCK_MAX_COOLDOWN_HOURS)) {
            accounts_fail(422, 'invalid_alerts', 'Enter a valid whole number of hours between emails.');
        }
        $requested[$alert->store] = $alert;
    }

    return accounts_transaction($db, static function () use ($db, $user, $session, $body, $requested): array {
        accounts_mutating_session($db, $session);
        accounts_lock_user($db, $user);
        $rows = binder_stock_rows($db, $user);
        $active = array_filter($rows, static fn(array $row): bool => (bool)$row['enabled']);
        $selection = binder_stock_selection($db, $user);
        if (!hash_equals(binder_stock_revision($active, $selection['revision']), $body->revision)) {
            accounts_fail(409, 'alerts_changed', 'Stock alerts changed on another device.');
        }
        // Older clients still edit store settings independently of a saved card selection.
        if (property_exists($body, 'cardSelection')) binder_stock_save_selection($db, $user, $body->cardSelection, $selection);

        $existing = array_column($rows, null, 'store');
        foreach (array_diff_key(array_column($active, null, 'store'), $requested) as $store => $row) {
            accounts_query($db, 'UPDATE accounts_binder_stock_alerts SET enabled=0, revision=? WHERE user_id=? AND store=?',
                [accounts_uuid(), $user, $store]);
        }
        foreach ($requested as $store => $alert) {
            $row = $existing[$store] ?? null;
            $minimum = $alert->minimum;
            // Older clients can save store and minimum without overwriting a custom cooldown.
            $cooldown = $alert->cooldownHours ?? (int)($row['cooldown_hours'] ?? BINDER_STOCK_DEFAULT_COOLDOWN_HOURS);
            if ($row === null) {
                accounts_query($db, "INSERT INTO accounts_binder_stock_alerts (user_id, store, minimum, cooldown_hours, revision, notified_json)
                    VALUES (?, ?, ?, ?, ?, '{}')", [$user, $store, $minimum, $cooldown, accounts_uuid()]);
            } elseif (!$row['enabled'] || (int)$row['minimum'] !== $minimum || (int)$row['cooldown_hours'] !== $cooldown) {
                accounts_query($db, 'UPDATE accounts_binder_stock_alerts
                    SET enabled=1, minimum=?, cooldown_hours=?, revision=?, next_check_at=0 WHERE user_id=? AND store=?',
                    [$minimum, $cooldown, accounts_uuid(), $user, $store]);
            }
        }
        return binder_stock_settings($db, $user);
    });
}
