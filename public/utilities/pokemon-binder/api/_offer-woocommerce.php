<?php

declare(strict_types=1);

const BINDER_WOO_PAGE_SIZE = 30;
const BINDER_WOO_PAGE_LIMIT = 4;

// Woo searches literal substrings. An unpadded numerator also finds a padded one (5/025 matches 005/025).
// The denominator follows the slash, so 5/25 and 5/025 require different requests.
function binder_woo_number_queries(array $target): array
{
    $number = $target['card']['number'];
    $total = (string)($target['set']['printedTotal'] ?? '');
    if (!ctype_digit($number) || !ctype_digit($total)) {
        return array_values(array_unique([$number, binder_offer_number($number)]));
    }
    $prefix = binder_offer_number($number).'/';
    $total = binder_offer_number($total);
    return array_values(array_unique([$prefix.$total, $prefix.str_pad($total, 3, '0', STR_PAD_LEFT)]));
}

function binder_woo_fields(array $row): ?array
{
    $fields = [];
    foreach (is_array($row['attributes'] ?? null) ? $row['attributes'] : [] as $attribute) {
        if (!is_string($attribute['name'] ?? null)) continue;
        $field = binder_offer_text($attribute['name']);
        if (!in_array($field, ['condition', 'set', 'language', 'finish', 'rarity', 'edition'], true)) continue;
        $terms = array_unique(array_column(is_array($attribute['terms'] ?? null) ? $attribute['terms'] : [], 'name'));
        if (count($terms) !== 1 || !is_string($terms[0] ?? null) || trim($terms[0]) === ''
            || (isset($fields[$field]) && $fields[$field] !== $terms[0])) return null;
        $fields[$field] = $terms[0];
    }
    return isset($fields['set'], $fields['condition']) ? $fields : null;
}

function binder_woo_title_agrees(string $title, array $match, string $name, array $fields): bool
{
    $beforeNumber = binder_offer_text(substr($title, 0, $match[0][1]));
    $prefix = binder_offer_text($name).' ';
    if (!str_starts_with($beforeNumber, $prefix)) return false;
    // Utopia lists the full card name, rarity, sometimes a series prefix, and expansion before the number.
    // Compare the entire expansion to avoid accepting Base Set 2 as Base Set or Pikachu V as Pikachu.
    $expansion = substr($beforeNumber, strlen($prefix));
    $rarity = binder_offer_text($fields['rarity'] ?? '');
    if ($rarity !== '' && str_starts_with($expansion, $rarity.' ')) $expansion = substr($expansion, strlen($rarity) + 1);
    if (binder_offer_set_text($expansion) !== binder_offer_set_text($fields['set'])) return false;

    $tail = substr($title, $match[0][1] + strlen($match[0][0]));
    preg_match_all('/\b(near mint|nm|lightly played|light play|lp|slightly played|slight play|sp|moderately played|moderate play|mp|heavily played|heavy play|hp|damaged|dmg)\b/i',
        $tail, $labels);
    $condition = binder_offer_condition(['title' => $fields['condition']]);
    if ($condition === null) return false;
    foreach ($labels[1] as $label) {
        if (binder_offer_condition(['title' => $label]) !== $condition) return false;
    }
    // Compare explicit title finishes before joining them with option labels in the shared matcher.
    preg_match_all('/\b(reverse(?: holofoil| holo| foil)?|non holofoil|non holo|non foil|regular|normal|holofoil|holo|foil)\b/',
        binder_offer_text($tail), $finishLabels);
    $finishes = array_map('binder_offer_finish', $finishLabels[0]);
    if (isset($fields['finish'])) {
        $finish = binder_offer_finish($fields['finish']);
        if ($finish === null) return false;
        $finishes[] = $finish;
    }
    return count(array_unique($finishes)) <= 1;
}

function binder_woo_products(array $rows, array $target): array
{
    $products = [];
    foreach ($rows as $row) {
        if (!is_array($row) || ($row['type'] ?? '') !== 'simple' || !empty($row['variations'])
            || ($row['is_password_protected'] ?? false) || !is_string($row['name'] ?? null)) continue;
        $categories = array_filter(array_column(is_array($row['categories'] ?? null) ? $row['categories'] : [], 'slug'), 'is_string');
        if (!in_array('pokemon-singles', $categories, true)
            || preg_grep('/(?:^|-)(?:japanese|jpn|jp|french|german|spanish|italian|portuguese|dutch|chinese|korean|thai|indonesian|foreign|graded|slabs?|sealed|lots?|proxy)(?:-|$)/i', $categories)) continue;
        $fields = binder_woo_fields($row);
        if ($fields === null) continue;
        $title = html_entity_decode($row['name'], ENT_QUOTES | ENT_HTML5, 'UTF-8');
        if (!preg_match('/(?<![a-z0-9])([a-z]*\d+[a-z]*)\s*\/\s*([a-z]*\d+[a-z]*)(?![a-z0-9])/i', $title,
            $number, PREG_OFFSET_CAPTURE)) continue;
        $name = $target['card']['name'];
        if (!binder_woo_title_agrees($title, $number, $name, $fields)) continue;
        $prices = $row['prices'] ?? [];
        $amount = $prices['price'] ?? null;
        $options = [['name' => 'Condition', 'label' => $fields['condition']]];
        foreach (['language', 'finish', 'edition'] as $field) {
            if (isset($fields[$field])) $options[] = ['name' => $field, 'label' => $fields[$field]];
        }
        $products[] = [
            // Retain the original title after the shared identity so language, finish and specialty guards apply.
            'title' => $name.' '.$number[1][0].'/'.$number[2][0].' ['.$fields['set'].'] '.$title,
            'description' => ['html' => $row['description'] ?? ''],
            'url' => $row['permalink'] ?? null,
            'variants' => [[
                'options' => $options,
                'availability' => ['available' => ($row['is_in_stock'] ?? null) === true
                    && ($row['is_purchasable'] ?? null) === true && ($row['is_on_backorder'] ?? null) === false],
                'price' => ['currency' => $prices['currency_code'] ?? null,
                    'amount' => ($prices['currency_minor_unit'] ?? null) === 2 && is_string($amount)
                        && preg_match('/^\d{1,12}$/D', $amount) ? (int)$amount : null],
            ]],
        ];
    }
    return $products;
}
