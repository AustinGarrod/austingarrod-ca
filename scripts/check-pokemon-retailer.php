<?php

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

if ($argc !== 5 || !extension_loaded('curl')) {
    fwrite(STDERR, "Use PHP 8.4 with cURL: php scripts/check-pokemon-retailer.php \"Retailer\" SET NUMBER FINISH\n");
    exit(2);
}

$webroot = dirname(__DIR__) . '/public';
require_once $webroot . '/utilities/pokemon-binder/api/_offers.php';
[, $name, $set, $number, $variant] = $argv;
$store = array_find(BINDER_OFFER_STORES, static fn(array $candidate): bool => $candidate['name'] === $name);
$target = binder_offer_target($webroot, ['set' => $set, 'number' => $number, 'variant' => $variant]);
if ($store === null || $target === null || !preg_match('/^(normal|holo|reverse)(\+|$)/', $variant)) {
    fwrite(STDERR, "Unknown retailer or unsupported binder printing. See server/pokedex-binder/retailer-qualification.md.\n");
    exit(2);
}

$result = binder_offer_lookup($target, BINDER_OFFER_PROFILE, [$store]);
echo json_encode($result, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR), "\n";
exit(isset($result['checkedStores']->{$name}) ? 0 : 1);
