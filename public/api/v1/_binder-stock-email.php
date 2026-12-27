<?php

declare(strict_types=1);

function binder_stock_email_set_name(array $set): string
{
    return $set['id'] === 'sv03.5' ? 'Scarlet & Violet—151' : $set['name'];
}

function binder_stock_email_location(string $store): string
{
    $retailer = binder_offer_stores($store)[0] ?? null;
    if (!$retailer || $retailer['name'] !== $store) return '';
    $towns = array_map(static fn(array $location): string => $location['city'].', '.$location['region'], $retailer['locations'] ?? []);
    $country = $retailer['country'] === 'CA' ? 'Canada' : $retailer['country'];
    $location = $towns ? implode(' · ', array_unique($towns))
        : (isset($retailer['region']) ? $retailer['region'].', '.$country : $country.' · City unavailable');
    if (!empty($retailer['onlineOnly'])) $location .= ' · Online only';
    if (!empty($retailer['pickupOnly'])) $location .= ' · Pickup by order';
    return $location;
}

/** Include one copy of each exact Shopify variant the recipient can review in this email. */
function binder_stock_email_cart(string $store, array $visible): ?array
{
    $retailer = binder_offer_stores($store)[0] ?? null;
    if (!$retailer || $retailer['name'] !== $store || ($retailer['provider'] ?? 'shopify') !== 'shopify') return null;

    $base = 'https://'.$retailer['host'].'/cart/';
    $suffix = '?storefront=true';
    $items = [];
    $included = [];
    $cents = 0;
    $length = strlen($base.$suffix);
    foreach ($visible as $slot => $match) {
        $offer = $match['offer'];
        if (($offer['store'] ?? null) !== $store) continue;
        $url = binder_offer_listing_url($offer, $retailer);
        // binder_offer_product_link appends the verified variant after any attribution fields.
        if (!$url || isset($url['fragment'])
            || !preg_match('/^(?:(?:shcgid|shclid)=[^&]*&)*variant=([1-9][0-9]{0,19})$/D', $url['query'] ?? '', $id)) continue;
        $variant = $id[1];
        $item = $variant.':1';
        $extra = strlen($item) + ($items ? 1 : 0);
        if (isset($items[$variant]) || $length + $extra > 2048) continue;
        $length += $extra;
        $items[$variant] = $item;
        $included[$slot] = true;
        $cents += $offer['priceCents'];
    }
    if (!$items) return null;
    return ['url' => $base.implode(',', $items).$suffix, 'included' => $included, 'cents' => $cents];
}

function binder_stock_email_message(string $store, int $minimum, array $matches, array $targets, string $manageUrl): array
{
    $count = count($matches);
    $cardLabel = $count === 1 ? 'card' : 'cards';
    $headline = "$count missing $cardLabel";
    $storeLine = "in stock at $store";
    $subject = "$headline $storeLine";
    $visible = array_slice($matches, 0, max(12, $minimum));
    $shown = count($visible);
    $remaining = $count - $shown;
    $listingCount = match (true) {
        $count === 1 => '1 listing',
        $remaining > 0 => "$shown of $count listings",
        default => "$count listings",
    };

    $binders = [];
    foreach ($matches as $match) {
        $binders += $match['binders'];
    }
    $binderCount = count($binders);
    $source = $binderCount === 1 ? 'your '.reset($binders).' binder' : "$binderCount of your set binders";
    $scope = "From $source.";
    $availabilityNote = 'Stock and prices reflect the time shown for each listing.';
    $manageNote = "Change your minimum, adjust email timing, or turn off alerts for $store in Buy Cards.";
    $location = binder_stock_email_location($store);
    $lines = [$subject, $location, $scope, ''];
    $rows = '';
    $names = [];
    $preview = '';
    $escape = static fn(string $value): string => htmlspecialchars($value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
    $mono = "'JetBrains Mono',Consolas,'Courier New',monospace";

    $cart = binder_stock_email_cart($store, $visible);
    $cartHtml = '';
    if ($cart !== null) {
        $size = count($cart['included']);
        $cartLabel = 'Open cart with '.$size.($size === 1 ? ' card' : ' cards');
        $subtotal = '$'.number_format($cart['cents'] / 100, 2).' CAD before shipping and tax.';
        $contents = $size < $shown ? 'Cards marked “Listing only” are excluded.'
            : ($size === 1 ? 'One copy of the card below.' : 'One copy of each card shown below.');
        $cartNote = "$contents Opening this link may replace your current cart at $store.";
        array_push($lines, $cartLabel, $cart['url'], $subtotal, $cartNote, '');
        $cartHref = $escape($cart['url']);
        $cartNote = $escape($cartNote);
        $cartHtml = <<<HTML
          <p style="margin:20px 0 8px"><a href="$cartHref" style="display:inline-block;padding:12px 16px;background:#000;color:#fff;font:bold 15px/20px Inter,Arial,sans-serif;text-decoration:none">$cartLabel</a></p>
          <p style="margin:0;color:#45464d;font-size:13px;line-height:18px"><strong>$subtotal</strong> $cartNote</p>
HTML;
    }
    array_push($lines, "In stock · $listingCount", '');
    foreach ($visible as $slot => $match) {
        $target = $targets[$match['key']];
        $offer = $match['offer'];
        $name = $target['card']['name'];
        $set = binder_stock_email_set_name($target['set']);
        $number = binder_offer_printed_number($target);
        $finish = match ($target['variant']['label']) {
            'Regular' => 'Normal',
            'Reverse holo' => 'Reverse Holo',
            default => $target['variant']['label'],
        };
        $condition = $offer['condition'];
        $price = '$'.number_format($offer['priceCents'] / 100, 2);
        $observed = gmdate('M j, Y H:i', $match['checkedAt']).' UTC';
        $lines[] = "$name — $set $number, $finish — $price CAD ($condition)";
        $lines[] = "Checked $observed";
        $listingOnly = $cart !== null && !isset($cart['included'][$slot]);
        if ($listingOnly) $lines[] = 'Listing only';
        $cartStatus = $listingOnly ? '<br><span class="row-meta">Listing only</span>' : '';
        $lines[] = $offer['url'];
        $lines[] = '';
        if (count($names) < 3) $names[$name] = true;
        if ($count === 1) $preview = "$name $number from $set. $finish, $condition, $price CAD.";

        $finishStyle = match (true) {
            str_starts_with($target['variant']['id'], 'reverse') => 'color:#fff;background:#006a61;border-color:#006a61',
            str_starts_with($target['variant']['id'], 'holo') => 'color:#0b1c30;background:#eff4ff;border-color:#c6c6cd',
            default => 'color:#0b1c30;background:#fff;border-color:#c6c6cd',
        };
        $linkLabel = $escape("View listing for $name $number, $finish");
        $href = $escape($offer['url']);
        [$name, $set, $number, $finish, $condition] = array_map($escape, [$name, $set, $number, $finish, $condition]);
        $rows .= <<<HTML
          <tr>
            <td class="row-details" valign="top">
              <strong class="row-title">$name</strong><br>
              <span class="row-meta">$set · <strong class="row-number">$number</strong></span><br>
              <span class="finish" style="$finishStyle">$finish</span>
              <span class="row-meta">$condition</span><br>
              <span class="row-meta">Checked $observed</span>
            </td>
            <td class="row-action" align="right" valign="top">
              <strong class="row-title">$price <span class="currency">CAD</span></strong><br>
              <a class="listing-link" href="$href" aria-label="$linkLabel">View listing</a>$cartStatus
            </td>
          </tr>

HTML;
    }

    if ($count > 1) {
        $preview = implode(', ', array_keys($names));
        $preview .= count($names) < $count ? ", and more from $source." : " from $source.";
        $preview .= ' Prices in CAD.';
    }
    if ($remaining > 0) {
        $overflow = '+'.$remaining.' more '.($remaining === 1 ? 'match' : 'matches');
        array_push($lines, $overflow, 'Not shown in this email.', '');
        $rows .= <<<HTML
          <tr><td class="email-pad" colspan="2" style="padding:14px 32px;border-bottom:1px solid #c6c6cd">
            <strong style="font-size:15px;line-height:20px">$overflow</strong><br>
            <span style="font-size:13px;line-height:18px;color:#45464d">Not shown in this email.</span>
          </td></tr>
HTML;
    }
    array_push($lines, $availabilityNote, '', 'Manage stock alerts: '.$manageUrl, $manageNote);

    $title = $escape($subject);
    $headline = $escape($headline);
    $storeLine = $escape($storeLine);
    $location = $escape($location);
    $scope = $escape($scope);
    $preview = $escape($preview);
    $manageNote = $escape($manageNote);
    $manageHref = $escape($manageUrl);
    $html = <<<HTML
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="format-detection" content="telephone=no,date=no,address=no,email=no,url=no">
  <title>$title</title>
  <style>
    .row-details, .row-action { border-bottom:1px solid #c6c6cd; }
    .row-details { padding:16px 8px 16px 32px; }
    .row-action { padding:16px 32px 16px 4px; white-space:nowrap; }
    .row-title { font-size:16px; line-height:22px; }
    .row-meta { font-size:13px; line-height:20px; color:#45464d; }
    .row-number { font-family:$mono; color:#0b1c30; }
    .finish {
      display:inline-block; margin:6px 4px 0 0; padding:2px 7px; border:1px solid;
      font:600 12px/16px $mono;
    }
    .currency { font:600 11px/16px $mono; color:#45464d; }
    .listing-link {
      display:inline-block; margin-top:8px; padding:11px 14px; border:1px solid #0b1c30;
      color:#0b1c30; font:bold 14px/20px Inter,Arial,sans-serif; text-decoration:none;
    }
    @media only screen and (max-width:480px) {
      .email-shell { padding:24px 0 !important; }
      .email-pad, .headline-cell { padding-left:20px !important; padding-right:20px !important; }
      .headline-cell { padding-top:24px !important; padding-bottom:24px !important; }
      .email-heading { font-size:26px !important; line-height:30px !important; }
      .row-details { padding-left:20px !important; }
      .row-action { padding-right:20px !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background:#f8f9ff;color:#0b1c30;font-family:Inter,Arial,sans-serif;font-size:15px;line-height:22px;-webkit-text-size-adjust:100%">
  <div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all">$preview</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#f8f9ff" style="background:#f8f9ff">
    <tr><td class="email-shell" align="center" style="padding:32px 16px">
      <!--[if mso]><table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0"><tr><td><![endif]-->
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#ffffff" style="width:100%;max-width:600px;border:1px solid #c6c6cd;border-collapse:collapse;background:#fff;color:#0b1c30;font-family:Inter,Arial,sans-serif">
        <tr>
          <td class="email-pad" colspan="2" style="padding:16px 32px;border-bottom:1px solid #c6c6cd">
            <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
              <tr><td style="font-size:15px;line-height:20px;font-weight:800">Pokémon Binder</td>
              <td align="right" style="color:#006a61;font:bold 11px/16px $mono">STOCK ALERT</td></tr>
            </table>
          </td>
        </tr>
        <tr><td class="headline-cell" colspan="2" style="padding:32px">
          <h1 class="email-heading" style="margin:0;padding-left:16px;border-left:5px solid #000;font-size:32px;line-height:38px;font-weight:800">$headline<br>$storeLine</h1>
          <p style="margin:8px 0 0;color:#45464d;font-size:14px;line-height:20px">$location</p>
          <p style="margin:16px 0 0;color:#45464d;font-size:15px;line-height:22px">$scope</p>
$cartHtml
        </td></tr>
        <tr><td class="email-pad" colspan="2" bgcolor="#eff4ff" style="padding:10px 32px;border-top:1px solid #c6c6cd;border-bottom:1px solid #c6c6cd;background:#eff4ff">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
            <tr><td><h2 style="margin:0;font:bold 11px/16px $mono">IN STOCK</h2></td>
            <td align="right" style="color:#45464d;font:bold 11px/16px $mono;text-transform:uppercase">$listingCount</td></tr>
          </table>
        </td></tr>
$rows
        <tr><td class="email-pad" colspan="2" bgcolor="#eff4ff" style="padding:20px 32px 24px;background:#eff4ff">
          <p style="margin:0 0 8px;color:#45464d;font-size:13px;line-height:18px">$availabilityNote</p>
          <a href="$manageHref" style="display:inline-block;padding:12px 0;color:#006a61;font:bold 15px/20px Inter,Arial,sans-serif;text-decoration:underline;text-underline-offset:3px">Manage stock alerts</a>
          <p style="margin:0;color:#45464d;font-size:13px;line-height:18px">$manageNote</p>
        </td></tr>
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td></tr>
  </table>
</body>
</html>
HTML;

    return ['subject' => $subject, 'html' => $html, 'text' => implode("\n", $lines)];
}
