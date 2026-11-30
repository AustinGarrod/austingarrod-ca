<?php

declare(strict_types=1);

/** Carry explicit variant metadata into every title format, including already normalized titles. */
function binder_offer_normalize_shopify_title(array $target, array $product): ?string
{
    $title = $product['title'] ?? null;
    if (!is_string($title)) {
        return null;
    }
    $set = $target['set'];
    $setName = binder_offer_set_text($set['name']);
    $expectedFinish = explode('+', $target['variant']['id'])[0];
    $tags = array_filter(is_array($product['tags'] ?? null) ? $product['tags'] : [], 'is_string');
    $single = false;
    $setLabel = null;
    $markers = [];
    $description = $product['description']['html'] ?? '';
    if (is_string($description)
        && preg_match('/^Set Name (.+?) Card Number ([A-Z]*\d+[A-Z]*)\/(\d+) (?:Release Date|Rarity)\b/i', $description, $fields)) {
        if (binder_offer_set_text($fields[1]) !== $setName
            || binder_offer_number($fields[2]) !== binder_offer_number($target['card']['number'])
            || (isset($set['printedTotal']) && binder_offer_number($fields[3]) !== (string) $set['printedTotal'])) {
            return null;
        }
        $markers[$fields[1]] = true;
    }
    foreach ($tags as $tag) {
        if (preg_match('/^Type[:_]Single$/iD', $tag)) {
            $single = true;
            continue;
        }
        if (!preg_match('/^(Set|Finish|Printing|Language|Edition)[:_]\s*(.+)$/iD', $tag, $parts)) {
            continue;
        }
        $field = strtolower($parts[1]);
        $label = $parts[2];
        if ($field === 'set') {
            if (binder_offer_set_text($label) !== $setName) {
                return null;
            }
            $setLabel = $label;
        } elseif ($field === 'language') {
            if (!in_array(binder_offer_text($label), ['en', 'english'], true)) {
                return null;
            }
        } elseif ($field === 'finish' || $field === 'printing') {
            if (binder_offer_finish($label) !== $expectedFinish) {
                return null;
            }
        }
        // Preserve specialty, edition and promotional markers, including evidence found only in a tag.
        $markers[$label] = true;
    }
    $title = binder_offer_expand_printing_title($set, $title, $product, $single ? $setLabel : null);
    return $title === null || !$markers ? $title : $title . ' ' . implode(' ', array_keys($markers));
}

/** Read titles whose merchant places the set and number outside the usual Title (number) [Set] format. */
function binder_offer_expand_printing_title(array $set, string $title, array $product, ?string $setLabel): ?string
{
    // e.g. Aerodactyl [MEW - 142/165] or Charizard ex - 199/165 [MEW - 199/165].
    if (preg_match('/^(.+?)\s+\[([A-Z0-9.:-]+) - ([A-Z]*\d+[A-Z]*)\/(\d+)\]$/iDu', $title, $parts)) {
        if (strcasecmp($parts[2], $set['code'] ?? '') !== 0
            || (string) ($set['printedTotal'] ?? '') !== binder_offer_number($parts[4])) {
            return null;
        }
        $name = $parts[1];
        if (preg_match('/^(.+?)\s+-\s+([A-Z]*\d+[A-Z]*)\/(\d+)$/iDu', $name, $repeated)) {
            if (binder_offer_number($repeated[2]) !== binder_offer_number($parts[3])
                || binder_offer_number($repeated[3]) !== binder_offer_number($parts[4])) {
                return null;
            }
            $name = $repeated[1];
        }
        return $name . ' (' . $parts[3] . '/' . $parts[4] . ') [' . $set['name'] . ']';
    }

    if ($setLabel !== null && !str_contains($title, '[')) {
        return $title . ' [' . $setLabel . ']';
    }

    // A store may print the complete expansion between the name and number and repeat it in labeled metadata.
    $description = $product['description']['html'] ?? '';
    if (is_string($description) && preg_match('/^Set Name (.+?) Card Number ([A-Z]*\d+[A-Z]*\/\d+) (?:Release Date|Rarity)\b/i', $description, $fields)
        && binder_offer_set_text($fields[1]) === binder_offer_set_text($set['name'])
        && preg_match('/^(.+?) ' . preg_quote($fields[1], '/') . ' \(' . preg_quote($fields[2], '/') . '\)(.*)$/iDu', $title, $parts)) {
        return $parts[1] . ' (' . $fields[2] . ') [' . $fields[1] . ']' . $parts[2];
    }

    return $title;
}
