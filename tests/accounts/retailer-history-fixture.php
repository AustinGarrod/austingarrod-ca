<?php

declare(strict_types=1);

if (PHP_SAPI !== 'cli' || !preg_match('/^accounts_test_[a-zA-Z0-9_]+$/D', getenv('ACCOUNTS_TEST_DATABASE') ?: '')
    || !getenv('POKEMON_BINDER_RETAILER_ARCHIVE')) exit(1);
$root = dirname(__DIR__, 2).'/public';
require_once $root.'/utilities/pokemon-binder/api/_offers.php';
$db = binder_history_connect($root);
$shop = BINDER_OFFER_STORES[0];
$woo = binder_offer_stores('Utopia Collectibles')[0];
binder_history_mark_failure($root, $woo['host'], new PDOException('Private fixture detail'));
$at = strtotime('2026-07-15T16:00:00Z');
$catalog = (object)['products' => [(object)['id' => 'archived-f001', 'title' => '<unmatched fixture>',
    'vendorExtension' => (object)['customFlag' => true], 'variants' => [(object)['condition' => 'Lightly Played',
        'available' => false, 'price' => (object)['amount' => 250, 'currency' => 'CAD']]]]]];
for ($i=0; $i<27; $i++) {
    binder_history_record($db, $shop, 'search_catalog', 'Fixture card '.$i, $at + $i, 200, 'ok', $catalog);
}
binder_history_record($db, $woo, 'products', ['search' => 'Weedle', 'page' => 1], $at + 86400, 200, 'ok', [(object)['name' => 'private store content']]);
binder_history_record($db, $shop, 'lookup_catalog', ['variant-fixture'], $at + 86401, 429, 'rate_limited', null, '60', $at + 86461);
