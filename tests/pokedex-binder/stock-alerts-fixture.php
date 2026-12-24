<?php

declare(strict_types=1);

if (PHP_SAPI !== 'cli') exit(1);

$root = dirname(__DIR__, 2).'/public';
require_once $root.'/api/v1/_binder-stock-worker.php';

$config = accounts_config($root);
$database = (string)getenv('ACCOUNTS_TEST_DATABASE');
if (!$config || !preg_match('/^accounts_test_[a-z0-9_]+$/D', $database)
    || !preg_match('/^mysql:host=(?:127\.0\.0\.1|localhost|::1);(?:[^;]+;)*dbname='.preg_quote($database, '/').'$/D', $config['dsn'])
    || $config['smtp']['host'] !== '127.0.0.1') {
    throw new RuntimeException('Run only with the loopback accounts fixture.');
}
$db = accounts_database($config);
$user = accounts_id($argv[1] ?? null);
$phase = $argv[2] ?? '';
if (accounts_query($db, 'SELECT email FROM accounts_users WHERE id=?', [$user])->fetchColumn() !== 'alerts@example.test') {
    throw new RuntimeException('Stock alerts fixture user is missing.');
}

accounts_query($db, 'UPDATE accounts_binder_stock_alerts SET next_check_at=0 WHERE user_id=?', [$user]);
$db->exec('UPDATE accounts_binder_stock_observations SET next_check_at=0');
if (isset($argv[3])) {
    accounts_query($db, 'UPDATE accounts_binder_stock_alerts SET last_sent_at=? WHERE user_id=?',
        [time() - (int)$argv[3] * 3600, $user]);
}
if ($phase === 'one-card') {
    require_once __DIR__.'/stock-scheduling-fixture.php';
    test_stock_scheduling($db, $config, $root, $user);
    $relatedBinder = ['id' => 'related-binder', 'setId' => '30th', 'goal' => 'variants', 'order' => 'together',
        'settings' => ['includeRelated' => true, 'rows' => 3, 'columns' => 3, 'leadingBlankPockets' => 0, 'useBackSides' => true],
        'owned' => [], 'ordered' => [], 'specialties' => [], 'extras' => []];
    $relatedDocument = ['state_json' => json_encode(['binders' => [$relatedBinder]], JSON_THROW_ON_ERROR)];
    $selectedFinish = 'mee/009:holo+stamp=30th-anniversary';
    [$relatedGroups, $relatedTargets] = binder_stock_targets($root, $relatedDocument, [$selectedFinish => true]);
    if (array_keys($relatedGroups) !== ['mee/009'] || count($relatedTargets) !== 1
        || reset($relatedTargets)['variant']['id'] !== 'holo+stamp=30th-anniversary') {
        throw new RuntimeException('A selected related-set slot checks only its exact stamped printing in the source set.');
    }
    $overdue = array_fill_keys(range('a', 'j'), ['next_check_at' => 0]);
    $cold = array_fill_keys(range('k', 't'), true);
    $selected = binder_stock_batch($overdue + $cold, $overdue);
    if (count(array_intersect_key($selected, $cold)) !== 5 || count($selected) !== 10) {
        throw new RuntimeException('Refreshes and new printings must both get a share of a busy batch.');
    }
    $groups = ['sv03.5/001' => ['*' => ['key' => ['fixture-binder' => 'Scarlet & Violet—151']]]];
    $targets = ['key' => ['variant' => ['id' => 'normal']]];
    $observations = ['key' => ['checked_at' => time(), 'offer_json' => '{}']];
    [$matches, $possible] = binder_stock_matches($groups, $targets, $observations, time());
    if ($matches['sv03.5/001:*']['printing'] !== 'sv03.5/001:normal' || !isset($possible['sv03.5/001:normal'])) {
        throw new RuntimeException('A wildcard match must retain the same physical printing key as an exact slot.');
    }
}

$lookup = static function (array $requests) use ($db, $user, $phase): array {
    $selected = in_array($phase, ['selected-card', 'selection-change', 'selected-sold-out'], true);
    if ($phase === 'no-cards') throw new RuntimeException('Empty or dormant selections must not fetch offers.');
    if (count($requests) !== ($selected ? 2 : 6)) throw new RuntimeException('Unexpected number of eligible printing lookups.');
    if ($phase === 'selection-change') {
        accounts_transaction($db, static function () use ($db, $user) {
            accounts_lock_user($db, $user);
            binder_stock_save_selection($db, $user, (object)['mode' => 'selected', 'slots' => []], binder_stock_selection($db, $user));
        });
    }
    if ($phase === 'binder-change') {
        accounts_query($db, "UPDATE accounts_documents SET revision=revision+1
            WHERE user_id=? AND app='pokedex-binder' AND document='master-sets'", [$user]);
    }
    $results = [];
    foreach ($requests as $request) {
        $number = $request['target']['card']['number'];
        if ($request['stores'] !== [BINDER_OFFER_STORES[0]] || !in_array($number, $selected ? ['002'] : ['001', '002'], true)) {
            throw new RuntimeException('Only missing printings at the enabled store should be checked.');
        }
        $finish = $request['target']['variant']['id'];
        if (in_array($finish, ['normal', 'reverse'], true)) {
            $product = ['title' => $request['target']['card']['name'].' '.$number.' [Scarlet & Violet—151]'];
            $variant = ['title' => $finish === 'reverse' ? 'Reverse Holofoil' : 'Normal'];
            if (!binder_offer_matches($request['target'], $product, $variant)) {
                throw new RuntimeException('The worker target must work with the real offer matcher.');
            }
            $variant['title'] = $finish === 'reverse' ? 'Normal' : 'Reverse Holofoil';
            if (binder_offer_matches($request['target'], $product, $variant)) {
                throw new RuntimeException('The exact matcher must reject a different finish.');
            }
        }
        $checked = $phase !== 'unavailable';
        $inStock = $checked && ($number === '001' || !in_array($phase, ['one-card', 'sold-out', 'selected-sold-out'], true));
        $variantId = ($number === '001' ? '123' : '456').($finish === 'reverse' ? '9' : '');
        $results[] = [
            'checkedStores' => (object)($checked ? ['401 Games' => gmdate(DATE_ATOM)] : []),
            'offers' => $inStock ? [['store' => '401 Games', 'priceCents' => 100, 'condition' => 'Near Mint',
                'url' => 'https://store.401games.ca/products/fixture?variant='.$variantId]] : [],
        ];
    }
    return $results;
};
echo binder_stock_run($db, $config, $root, $lookup);
