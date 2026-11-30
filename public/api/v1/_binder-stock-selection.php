<?php

declare(strict_types=1);

require_once __DIR__.'/_sync.php';

function binder_stock_selection(PDO $db, string $user): array
{
    $row = accounts_query($db, 'SELECT mode,slots_json,revision FROM accounts_binder_stock_selection WHERE user_id=?', [$user])->fetch();
    return $row
        ? ['mode' => $row['mode'], 'slots' => json_decode($row['slots_json'], true, 4, JSON_THROW_ON_ERROR), 'revision' => $row['revision']]
        : ['mode' => 'all', 'slots' => [], 'revision' => ''];
}

/** The picker and the worker share the same source IDs, binder goals and supported finishes. */
function binder_stock_missing_slots(string $root, ?array $document, array $sets, ?array $selected = null): Generator
{
    if ($document === null || $selected === []) return;
    $state = json_decode($document['state_json'], false, 64, JSON_THROW_ON_ERROR);
    foreach ($state->binders as $binder) {
        if (!isset($sets[$binder->setId])) continue;
        $cards = master_binder_cards($root, $binder->setId, $sets, $binder->settings->includeRelated ?? false);
        $byKey = [];
        foreach ($cards as $card) $byKey[master_card_prefix($card)] = $card;
        foreach (master_slots($binder, $cards) as $slot) {
            if (!$slot['required'] || $slot['status'] !== 'missing' || str_starts_with($slot['key'], 'extra:')) continue;
            [$prefix, $finish] = explode(':', $slot['key'], 2);
            $card = $byKey[$prefix.':'];
            $setId = $card->sourceSetId ?? $binder->setId;
            $key = $setId.'/'.$card->number.':'.$finish;
            if ($selected !== null && !isset($selected[$key])) continue;
            $variants = array_filter($card->variants, static fn($v) => ($finish === '*' || $v->id === $finish)
                && preg_match('/^(?:normal|holo|reverse)(?:\+|$)/', $v->id));
            if ($variants) yield $key => [$binder, $card, $setId, $finish, $slot['finish'], $variants];
        }
    }
}

function binder_stock_choices(string $root, ?array $document, array $saved, bool $savedOnly = false): array
{
    if ($savedOnly && !$saved) return [];
    $sets = master_set_index($root);
    $choices = [];
    $selected = $savedOnly ? array_fill_keys($saved, true) : null;
    foreach (binder_stock_missing_slots($root, $document, $sets, $selected) as $key => [, $card, $setId, , $label]) {
        $choices[$key] = ['key' => $key, 'name' => $card->name, 'setName' => $sets[$setId]->name, 'setId' => $setId,
            'number' => $card->number, 'finish' => $label, 'missing' => true];
    }
    // Inactive picks remain identifiable and removable even after a binder is deleted.
    $lastSet = null;
    foreach (array_diff_key(array_fill_keys($saved, true), $choices) as $key => $_) {
        [$setId, $slot] = explode('/', $key, 2);
        [$number, $finish] = explode(':', $slot, 2);
        if ($setId !== $lastSet) {
            $cards = isset($sets[$setId]) ? array_column(master_cards($root, $setId, $sets), null, 'number') : [];
            $lastSet = $setId;
        }
        $card = $cards[$number] ?? null;
        $variants = array_column($card->variants ?? [], 'label', 'id');
        $choices[$key] = ['key' => $key, 'name' => $card->name ?? $number, 'setName' => $sets[$setId]->name ?? $setId,
            'setId' => $setId, 'number' => $number, 'finish' => $finish === '*' ? 'Any finish' : ($variants[$finish] ?? $finish),
            'missing' => false];
    }
    return array_values($choices);
}

function binder_stock_save_selection(PDO $db, string $user, mixed $selection, array $previous): void
{
    if (!accounts_fields($selection, ['mode', 'slots']) || !in_array($selection->mode, ['all','selected'], true)
        || !master_strings($selection->slots, 256)) {
        accounts_fail(422, 'invalid_selection', 'Choose a valid list of missing binder cards.');
    }
    $slots = $selection->slots;
    sort($slots, SORT_STRING);
    if ($selection->mode === $previous['mode'] && $slots === $previous['slots']) return;
    // Keep previously chosen cards when they become ordered, collected or leave the binder.
    $added = array_diff_key(array_fill_keys($slots, true), array_fill_keys($previous['slots'], true));
    if ($added) {
        $root = dirname(__DIR__, 2);
        $document = accounts_document($db, $user, 'pokedex-binder', 'master-sets');
        foreach (binder_stock_missing_slots($root, $document, master_set_index($root), $added) as $key => $_) {
            unset($added[$key]);
            if (!$added) break;
        }
        if ($added) accounts_fail(422, 'invalid_selection', 'Some cards are no longer missing. Reload the card picker and try again.');
    }
    $revision = accounts_uuid();
    $json = json_encode($slots, JSON_THROW_ON_ERROR);
    accounts_query($db, 'INSERT INTO accounts_binder_stock_selection (user_id,mode,slots_json,revision) VALUES (?,?,?,?)
        ON DUPLICATE KEY UPDATE mode=?,slots_json=?,revision=?', [$user,$selection->mode,$json,$revision,$selection->mode,$json,$revision]);
    // Invalidate in-flight work before it reserves or sends an email and check the new scope promptly.
    accounts_query($db, 'UPDATE accounts_binder_stock_alerts SET revision=?, next_check_at=0 WHERE user_id=? AND enabled=1',
        [$revision, $user]);
}
