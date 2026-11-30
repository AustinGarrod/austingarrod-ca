<?php

declare(strict_types=1);

/** Invoked inside the isolated accounts/MySQL harness, before its first email. */
function test_stock_scheduling(PDO $db, array $config, string $root, string $user): void
{
    $expect = static function (bool $condition, string $message): void {
        if (!$condition) throw new RuntimeException($message);
    };
    $document = accounts_document($db, $user, 'pokedex-binder', 'master-sets');
    $state = json_decode($document['state_json'], true, 64, JSON_THROW_ON_ERROR);
    $state['binders'] = [$state['binders'][0]];
    $state['binders'][0]['owned'] = $state['binders'][0]['ordered'] = [];
    $original = accounts_query($db, 'SELECT * FROM accounts_binder_stock_alerts WHERE user_id=? AND store=?', [$user, '401 Games'])->fetch();
    $updateDocument = static fn(string $json) => accounts_query($db,
        "UPDATE accounts_documents SET state_json=? WHERE user_id=? AND app='pokedex-binder' AND document='master-sets'", [$json, $user]);
    $now = time();
    $offer = ['priceCents' => 100, 'url' => 'https://store.401games.ca/products/fixture?variant=123', 'condition' => 'Near Mint'];
    $global = BINDER_OFFER_RATE_LIMIT;
    $seen = [];
    $sent = [];
    $cooldownStore = BINDER_OFFER_STORES[1]['name'];
    $woo = array_find(BINDER_OFFER_STORES, static fn(array $s): bool => ($s['provider'] ?? '') === 'woocommerce')['name'];
    $focus = null;
    try {
        $updateDocument(json_encode($state, JSON_THROW_ON_ERROR));
        [$groups, $targets] = binder_stock_targets($root, accounts_document($db, $user, 'pokedex-binder', 'master-sets'));
        $hints = [];
        foreach (array_slice($groups, 0, 100) as $finishes) {
            $key = array_key_first($finishes['*']);
            $hints[$key] = true;
            accounts_query($db, 'INSERT INTO accounts_binder_stock_observations (store,printing,checked_at,next_check_at,offer_json)
                VALUES (?,?,?,?,?)', ['401 Games', $key, $now - 43200, $now + 3600, json_encode($offer, JSON_THROW_ON_ERROR)]);
        }
        $expect(count($hints) === 100, 'A genuine 100-card collection is required for the timing test.');
        $args = [100, $user, '401 Games'];
        accounts_query($db, 'UPDATE accounts_binder_stock_alerts SET minimum=?,next_check_at=0 WHERE user_id=? AND store=?', $args);
        foreach (BINDER_OFFER_STORES as $store) {
            if ($store['name'] !== '401 Games') {
                accounts_query($db, 'INSERT INTO accounts_binder_stock_alerts (user_id,store,minimum,revision,next_check_at,notified_json)
                    VALUES (?,?,?,?,?,?)', [$user, $store['name'], 100, accounts_uuid(), $store['name'] === $cooldownStore ? 1 : 2, '{}']);
            }
        }
        $lookup = static function (array $requests, float $deadline) use (&$global, &$seen, $hints, $offer, $woo, $cooldownStore, $expect): array {
            $expect($deadline > microtime(true) && $deadline <= microtime(true) + BINDER_OFFER_BATCH_BUDGET, 'Every lookup requires a bounded deadline.');
            $out = [];
            foreach ($requests as $request) {
                $name = $request['stores'][0]['name'];
                $seen[$name] = ($seen[$name] ?? 0) + 1;
                $result = ['checkedStores' => (object)[], 'offers' => []];
                if ($name === $cooldownStore) {
                    $result['storeRetryAfter'] = (object)[$name => 3600];
                } elseif ($name !== $woo && $global <= 0) {
                    $result['retryAfter'] = 60;
                } else {
                    if ($name !== $woo) $global--;
                    $result['checkedStores']->{$name} = gmdate(DATE_ATOM);
                    if ($name === '401 Games' && isset($hints[binder_offer_printing_key($request['target'])])) $result['offers'] = [$offer];
                }
                $out[] = $result;
            }
            return $out;
        };
        $send = static function ($config, $root, $email, $store, $minimum, $matches, $targets, float $deadline) use (&$sent, $expect): void {
            $expect($deadline > microtime(true) && $store === '401 Games' && $minimum === 100 && count($matches) === 100,
                'Only a fully confirmed high-threshold store may send.');
            $expect(min(array_column($matches, 'checkedAt')) > time() - 600, 'All 100 email matches must still be fresh.');
            $sent[] = $store;
        };
        $deadline = microtime(true) + 3;
        $expect(binder_stock_drain($db, $config, $root, $focus, $lookup, $send, $deadline) === [] && !$seen,
            'A worker without enough time must not start another lookup.');
        for ($minute = 0; $minute < 9 && !$sent; $minute++) {
            // Age observations and their individual retry windows by an actual cron interval without sleeping.
            if ($minute > 0) {
                foreach (['accounts_binder_stock_alerts', 'accounts_binder_stock_observations'] as $table) {
                    $db->exec("UPDATE $table SET next_check_at=IF(next_check_at>60,next_check_at-60,0)");
                }
                $db->exec('UPDATE accounts_binder_stock_observations SET checked_at=checked_at-60 WHERE checked_at IS NOT NULL');
                if ($focus !== null) $focus['until'] -= 60;
            }
            $global = BINDER_OFFER_RATE_LIMIT;
            binder_stock_drain($db, $config, $root, $focus, $lookup, $send);
            if ($minute === 0) {
                $expect(isset($seen[$woo], $seen[$cooldownStore]) && count($seen) < count(BINDER_OFFER_STORES) / 2,
                    'WooCommerce must progress during Shopify throttling, while unvisited Shopify stores keep their queue positions.');
                $expect(($focus['store'] ?? '') === '401 Games', 'The subscription nearing its threshold needs consecutive confirmation windows.');
            }
        }
        $expect($sent === ['401 Games'] && $minute <= 7, 'A 100-card threshold must be confirmable under 24 requests/minute inside ten minutes.');
        $expect(count($seen) >= 7 && $seen[$cooldownStore] === BINDER_OFFER_BATCH_SIZE,
            'Other stores must get turns during confirmation and a retailer cooldown must apply across printings.');
        $key = array_key_first($hints);
        $existing = binder_stock_observations($db, '401 Games', [$key]);
        $prior = (int)$existing[$key]['checked_at'];
        binder_stock_refresh($db, BINDER_OFFER_STORES[0], [$key => $targets[$key]], $existing,
            static fn() => [['offers' => [], 'checkedStores' => (object)[]]], microtime(true) + 10);
        $saved = binder_stock_observations($db, '401 Games', [$key])[$key];
        $expect((int)$saved['checked_at'] === $prior && json_decode($saved['offer_json'], true)['confirmAfter'] > time(),
            'Temporary errors must preserve a dated positive hint and apply a retry window.');
        $group = ['card' => ['*' => ['first' => [], 'second' => []]]];
        $alternates = ['first' => ['variant' => ['id' => 'normal']], 'second' => ['variant' => ['id' => 'reverse']]];
        $waiting = ['first' => ['checked_at' => $now - 3600, 'offer_json' => $saved['offer_json']],
            'second' => ['checked_at' => $now - 3600, 'offer_json' => '{}']];
        $alert = array_replace($original, ['minimum' => 1]);
        $expect(array_keys(binder_stock_confirm_candidates($alert, $group, $alternates, $waiting, $now)) === ['second'],
            'A wildcard must use another known finish while an older listing is deferred.');
    } finally {
        $updateDocument($document['state_json']);
        accounts_query($db, 'DELETE FROM accounts_binder_stock_alerts WHERE user_id=?', [$user]);
        $db->exec('DELETE FROM accounts_binder_stock_observations');
        accounts_query($db, 'INSERT INTO accounts_binder_stock_alerts ('.implode(',', array_keys($original)).')
            VALUES ('.implode(',', array_fill(0, count($original), '?')).')', array_values($original));
    }
}
