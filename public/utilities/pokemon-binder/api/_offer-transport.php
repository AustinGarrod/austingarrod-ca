<?php

declare(strict_types=1);

require_once __DIR__.'/_offer-history.php';
require_once __DIR__.'/_offer-woocommerce.php';

const BINDER_OFFER_HOSTS_PER_WAVE = 4;
const BINDER_OFFER_SHARED_CONNECTIONS = 8;

// A host gets one in-flight request across web and cron workers; all retailers share a bounded pool.
function binder_offer_connection(string $host): ?array
{
    $hostLock = binder_offer_state_file('connection-'.hash('sha256', $host));
    if ($hostLock === false) return null;
    if (flock($hostLock, LOCK_EX | LOCK_NB)) {
        for ($i = 0; $i < BINDER_OFFER_SHARED_CONNECTIONS; $i++) {
            $slot = binder_offer_state_file('connection-slot-'.$i);
            if ($slot === false) break;
            if (flock($slot, LOCK_EX | LOCK_NB)) return [$hostLock, $slot];
            fclose($slot);
        }
    }
    fclose($hostLock);
    return null;
}

function binder_shopify_catalog(string $body): ?object
{
    if (!str_starts_with(ltrim($body), '{')) {
        preg_match('/^data:\s*({[^\r\n]+})\s*$/m', $body, $event);
        $body = $event[1] ?? '';
    }
    $envelope = json_decode($body, false, 64, JSON_BIGINT_AS_STRING);
    if (!is_object($envelope) || isset($envelope->error) || ($envelope->result->isError ?? false)) return null;
    $catalog = $envelope->result->structuredContent ?? null;
    if ($catalog === null && is_string($envelope->result->content[0]->text ?? null)) {
        $catalog = json_decode($envelope->result->content[0]->text, false, 64, JSON_BIGINT_AS_STRING);
    }
    return is_object($catalog) && is_array($catalog->products ?? null) ? $catalog : null;
}

function binder_shopify_product_list(?object $catalog, string $tool): ?array
{
    if ($catalog === null) return null;
    $status = $catalog->ucp->status ?? null;
    if ($status !== 'success' && !($tool === 'lookup_catalog' && is_object($catalog->ucp ?? null)
        && in_array($status, [null, 'partial'], true))) return null;
    return json_decode(json_encode($catalog->products, JSON_THROW_ON_ERROR), true, 64, JSON_THROW_ON_ERROR);
}

function binder_offer_request(array $store, string $tool, string|array $query, string $profile, ?array $auth,
    array $context, int $page, ?string $search = null): array
{
    $host = $store['host'];
    if (($store['provider'] ?? 'shopify') === 'shopify') {
        return ['url' => 'https://'.$host.'/api/ucp/mcp', 'operation' => $tool, 'query' => $query,
            'headers' => binder_offer_headers($auth, $tool), 'post' => binder_offer_payload($query, $profile)];
    }
    if ($store['provider'] !== 'woocommerce' || $tool !== 'search_catalog' || !isset($context['card']['name'])) {
        throw new LogicException('Unknown retailer operation.');
    }
    $parameters = ['search' => $search ?? $context['card']['name'], 'per_page' => BINDER_WOO_PAGE_SIZE, 'orderby' => 'id', 'order' => 'asc', 'page' => $page];
    return ['url' => 'https://'.$host.'/wp-json/wc/store/v1/products?'.http_build_query($parameters, '', '&', PHP_QUERY_RFC3986),
        'headers' => ['Accept: application/json', 'User-Agent: PokemonBinderTracker/1.0 (+https://austingarrod.ca/utilities/pokemon-binder/)'],
        'operation' => 'products', 'query' => $parameters];
}

function binder_offer_source_response(array $store, array $request, int $at, int $http, ?string $transportError,
    string $body, array $headers): array
{
    $host = $store['host'];
    $woo = ($store['provider'] ?? 'shopify') === 'woocommerce';
    $catalog = null;
    $products = null;
    $outcome = $transportError ?? 'http_error';
    if ($transportError === null && $http === 200) {
        $catalog = $woo ? json_decode($body, false, 64, JSON_BIGINT_AS_STRING) : binder_shopify_catalog($body);
        if ($woo) {
            if (is_array($catalog)) {
                if (array_all($catalog, static fn($row): bool => is_object($row) && is_string($row->name ?? null))) {
                    $products = json_decode(json_encode($catalog, JSON_THROW_ON_ERROR), true, 64, JSON_THROW_ON_ERROR);
                }
            } else {
                $catalog = null;
            }
        } else {
            $products = binder_shopify_product_list($catalog, $request['operation']);
        }
        $outcome = $products === null ? 'invalid_response' : 'ok';
        if (!$woo && ($catalog->ucp->status ?? null) === 'partial') $outcome = 'partial';
    }

    $retryAt = $retryAfter = null;
    if ($http === 429) {
        $outcome = 'rate_limited';
        $header = $headers['retry-after'] ?? null;
        $specified = binder_offer_retry_delay($header, $at);
        $retryAfter = $specified === null ? null : $header;
        $retryAt = $at + (binder_offer_store_wait($host, $at, true, $header) ?? $specified ?? 10);
    }
    try {
        binder_history_record(binder_history_connect(dirname(__DIR__, 3)), $store, $request['operation'],
            $request['query'], $at, $http, $outcome, $catalog, $retryAfter, $retryAt);
    } catch (Throwable $error) {
        // The shopper can still use the live response. No response body or account context goes to error logs.
        error_log('Binder retailer history write failed for '.$host.' ('.$error::class.', code '.$error->getCode().').');
        binder_history_mark_failure(dirname(__DIR__, 3), $host, $error);
    }
    $response = ['status' => $http, 'checkedAt' => $at, 'products' => $products];
    if ($woo && ctype_digit($headers['x-wp-totalpages'] ?? '')) {
        $response['pages'] = (int)$headers['x-wp-totalpages'];
    }
    if ($retryAt !== null) $response['retryAt'] = $retryAt;
    return $response;
}

// One wave is small enough to keep the shared-host PHP process within its memory and connection budgets.
function binder_offer_http_wave(array $stores, array $requests, float $deadline): array
{
    $multi = curl_multi_init();
    $handles = $bodies = $headers = $locks = $responses = $started = [];
    $maxBytes = 2_000_000;
    try {
        foreach ($requests as $host => $request) {
            $timeout = min(5000, (int)(($deadline - microtime(true)) * 1000));
            if ($timeout < 250 || ($locks[$host] = binder_offer_connection($host)) === null) {
                $responses[$host] = ['retryAt' => time() + 2];
                continue;
            }
            $handle = curl_init($request['url']);
            if ($handle === false) continue;
            $handles[$host] = $handle;
            $bodies[$host] = '';
            $options = [
                CURLOPT_PROTOCOLS => CURLPROTO_HTTPS, CURLOPT_CONNECTTIMEOUT_MS => min(2500, $timeout),
                CURLOPT_TIMEOUT_MS => $timeout, CURLOPT_FOLLOWLOCATION => false, CURLOPT_ENCODING => '',
                CURLOPT_HTTPHEADER => $request['headers'],
                CURLOPT_HEADERFUNCTION => static function ($handle, string $line) use (&$headers, $host): int {
                    if (str_starts_with($line, 'HTTP/')) $headers[$host] = [];
                    elseif (strlen($line) <= 128 && preg_match('/^(Retry-After|X-WP-TotalPages):\s*(.*?)\s*$/i', $line, $match)) {
                        $headers[$host][strtolower($match[1])] = $match[2];
                    }
                    return strlen($line);
                },
                CURLOPT_WRITEFUNCTION => static function ($handle, string $chunk) use (&$bodies, $host, $maxBytes): int {
                    if (strlen($bodies[$host]) + strlen($chunk) > $maxBytes) return 0;
                    $bodies[$host] .= $chunk;
                    return strlen($chunk);
                },
            ];
            if (isset($request['post'])) $options[CURLOPT_POSTFIELDS] = $request['post'];
            curl_setopt_array($handle, $options);
            $started[$host] = microtime(true);
            curl_multi_add_handle($multi, $handle);
        }

        do {
            $status = curl_multi_exec($multi, $running);
            while ($message = curl_multi_info_read($multi)) {
                $host = array_search($message['handle'], $handles, true);
                if ($host === false) continue;
                $at = min(time(), (int)($started[$host] + curl_getinfo($message['handle'], CURLINFO_TOTAL_TIME)));
                $http = (int)curl_getinfo($message['handle'], CURLINFO_RESPONSE_CODE);
                $transportError = match ($message['result']) {
                    CURLE_OK => null, CURLE_WRITE_ERROR => 'incomplete_response', default => 'transport_error',
                };
                $responses[$host] = binder_offer_source_response($stores[$host], $requests[$host], $at, $http,
                    $transportError, $bodies[$host], $headers[$host] ?? []);
                unset($bodies[$host]);
                curl_multi_remove_handle($multi, $message['handle']);
                unset($handles[$host], $locks[$host]);
            }
            if ($status === CURLM_OK && $running && curl_multi_select($multi, 0.25) === -1) usleep(10000);
        } while ($status === CURLM_OK && $running);
        return $responses;
    } finally {
        foreach ($handles as $handle) curl_multi_remove_handle($multi, $handle);
        unset($handles, $locks, $multi);
    }
}

function binder_offer_fetch(array $queries, string $tool, string $profile, ?array $auth,
    array $contexts = [], ?float $deadline = null, ?callable $http = null): array
{
    if ($http === null && !function_exists('curl_multi_init')) return [];
    $http ??= 'binder_offer_http_wave';
    $deadline ??= microtime(true) + BINDER_OFFER_BATCH_BUDGET;
    $registry = array_column(BINDER_OFFER_STORES, null, 'host');
    $requests = $results = $wooRows = $firstCheck = $numberPages = $numberBudget = [];
    foreach ($queries as $host => $query) {
        $requests[$host] = binder_offer_request($registry[$host], $tool, $query, $profile, $auth, $contexts[$host] ?? [], 1);
    }
    while ($requests) {
        $sent = $requests;
        $responses = $http($registry, $sent, $deadline);
        $responses += array_fill_keys(array_keys($requests), ['status' => 0, 'products' => null]);
        $requests = [];
        foreach ($responses as $host => $response) {
            $results[$host] = $response;
            $store = $registry[$host];
            if (($store['provider'] ?? 'shopify') !== 'woocommerce') continue;
            $target = $contexts[$host];
            if (is_array($response['products'] ?? null)) {
                $firstCheck[$host] ??= $response['checkedAt'];
                foreach (binder_woo_products($response['products'], $target) as $product) {
                    if (is_string($product['url'])) $wooRows[$host][$product['url']] = $product;
                }
                $parameters = $sent[$host]['query'];
                $page = $parameters['page'];
                $more = isset($response['pages']) ? $page < $response['pages'] : count($response['products']) === BINDER_WOO_PAGE_SIZE;
                if (!isset($numberPages[$host])) {
                    if (!$more) {
                        $results[$host]['products'] = array_values($wooRows[$host] ?? []);
                        $results[$host]['checkedAt'] = $firstCheck[$host];
                        continue;
                    }
                    if ($page < BINDER_WOO_PAGE_LIMIT) {
                        $requests[$host] = binder_offer_request($store, $tool, $queries[$host], $profile, null, $target, $page + 1);
                        continue;
                    }
                    $numberPages[$host] = array_map(static fn(string $search): array => [$search, 1], binder_woo_number_queries($target));
                    $numberBudget[$host] = BINDER_WOO_PAGE_LIMIT;
                } elseif ($more) {
                    // Round-robin spellings, advancing each cursor from the page this host actually received.
                    $numberPages[$host][] = [$parameters['search'], $page + 1];
                }
                if ($numberPages[$host] && $numberBudget[$host] > 0) {
                    [$search, $nextPage] = array_shift($numberPages[$host]);
                    $numberBudget[$host]--;
                    $requests[$host] = binder_offer_request($store, $tool, $queries[$host], $profile, null, $target, $nextPage, $search);
                    continue;
                }
            }
            // Truncation or a later page failure does not invalidate an already observed exact offer.
            // An incomplete search without any such evidence remains unavailable, never a confirmed absence.
            $rows = array_values($wooRows[$host] ?? []);
            $at = $firstCheck[$host] ?? time();
            $results[$host]['products'] = binder_offer_rows($target, $store, $rows, $at) ? $rows : null;
            $results[$host]['incomplete'] = true;
            $results[$host]['checkedAt'] = $at;
        }
    }
    return $results;
}
