# Private-key retirement

The former Binder API responds with HTTP 410 for every method. Guest progress is saved in IndexedDB. Account sync supports the National Pokédex and named set binders. An upgraded browser retains its last saved collection, including unsynced marks.

For the release, deploy the retired endpoint and account handlers first. Run `retire-keys.sql` in the existing Binder database with a maintenance account. It atomically clears active legacy payloads and their acknowledgments and tombstones their key digests. Re-running the script is safe. Previously migrated archives, account recovery copies, and existing revocations stay intact. Keep the retirement endpoint in place on any frontend rollback.

Run `npm run test:pokedex:api` with a loopback `POKEDEX_TEST_DSN` and optional `POKEDEX_TEST_USER` and `POKEDEX_TEST_PASSWORD` to rehearse retirement in a randomly named test database. The separate [accounts guide](../accounts/README.md) covers active sync and recovery.

The [market snapshot guide](market-prices.md) covers the private caches and their daily refresh.

## Stock alert worker

Buy cards offers opt-in emails for each supported store. The worker reads the current synced set binders and checks required missing cards. Each exact printing counts once across binders, and an any-finish slot can count once if a different eligible printing can fill it. Already collected or ordered cards and custom extras are skipped. The store minimum applies across all synced set binders. A follow-up email requires a new or restocked match, enough in-stock cards to meet the store minimum, and enough time since the previous alert to meet the configured wait. Each store defaults to 24 hours.

The default **All missing cards** scope follows the synced collection automatically. **Selected cards** uses one account-wide list across enabled stores. Selections identify the source set, collector number and required or any-finish slot. Ordered or collected picks stay saved and become eligible again if the slot is missing again. An empty list pauses selected-card emails. Each store minimum counts only eligible cards in the chosen scope.

Run the accounts CLI migration before deploying the worker or settings. Its repeatable [stock-alerts.sql](stock-alerts.sql) creates the selection table alongside subscriptions and observations. Give the account runtime user SELECT, INSERT, UPDATE and DELETE on the stock alert tables. Existing subscriptions default to all missing cards. The existing account SMTP configuration delivers the email.

On older installations the same CLI migration also applies [stock-alert-cooldown.sql](stock-alert-cooldown.sql) when `cooldown_hours` is absent, giving those subscriptions a 24-hour default and retaining their send history.

Schedule the following command once a minute through cPanel using the site's PHP 8.4 CLI. The entry point also lives behind the API's web deny rule and refuses HTTP execution. Keep output in the private directory. Each run visits due subscriptions within a shared 50-second budget and shares observations across accounts. A normal visit checks up to ten printings. When historical stock could meet a subscription's minimum, the worker gives it up to two confirmation batches at the start of subsequent runs for up to eight minutes. Other subscriptions take turns in due order, and non-Shopify stores can continue during a shared Shopify cooldown. Only quotes under ten minutes old count toward or appear in a message. Each listing includes its observation time. Failed lookups preserve earlier observations with their original timestamps.

```sh
umask 077; /opt/alt/php84/usr/bin/php "$HOME/public_html/api/v1/_binder-stock-cron.php" > "$HOME/private/binder-stock-alerts-status.log" 2>&1
```

Run the same PHP command with `--check` to verify the installed runtime, private account settings and schema without polling stores or sending email. A normal run reports `idle`, `checked` or `sent` without account or card details. Remove or pause the cPanel job to pause delivery.

## Store offers in CAD

Buy Cards and the alert worker use the same retailer registry, platform adapters, and printing matcher. Shopify Storefront Catalog and WooCommerce Store API lookups use each retailer's own listings. The card view links to the exact single at the quoted condition and CAD price. PHP 8.4 and cURL are required. The server can reuse a successful store check for nine minutes. All current quotes expire ten minutes after the retailer lookup. [Shopify Storefront Catalog](https://shopify.dev/docs/agents/catalog/storefront-catalog) · [WooCommerce Store API](https://developer.woocommerce.com/docs/apis/store-api/resources-endpoints/products/)

Set up a Catalog API identity in Shopify Dev Dashboard under **Agents**. Provision its `client_id` and `client_secret` in `~/private/shopify-catalog.json` with owner-only permissions outside `public_html`. PHP exchanges the credentials for a short-lived token and keeps it in `~/private/shopify-catalog-token.json`. Keep both files out of release artifacts and public backups. Authenticated storefront calls send the web server's validated public buyer IP to Shopify. [Shopify authentication](https://shopify.dev/docs/agents/get-started/authentication) · [Shopify buyer IP and rate limits](https://shopify.dev/docs/agents/profiles/auth-and-rate-limiting)

Authenticated checks follow Shopify's per-retailer `Retry-After` responses with a shared cooldown across PHP workers. Buy Cards keeps checking available retailers, retains fresh quotes, and retries only the deferred stores. Unauthenticated fallback has a shared rolling limit of 24 uncached printings per minute. The response uses `retryAfter` for that shared wait and `storeRetryAfter` for retailer-specific waits. An optional `stores` query limits a retry to named supported stores.

Buy Cards checks missing printings in the selected binder scope against the account's recommended, all, or custom list. Price details can expand a single printing to all stores. Recently checked printings on the visible Buy Cards page refresh after expiry while the tab is visible.

**Build a cart** appears when a missing card has a fresh Shopify offer with an exact variant. Choose a store, review the matching cards across all filtered pages, then open or copy the link. The stock email uses only the listings shown in that message. Both include one copy per distinct variant and keep individual product links available. Opening a link may replace the shopper's existing cart. The retailer confirms stock, prices and shipping.

The [Shopify cart permalink](https://shopify.dev/docs/apps/build/checkout/create-cart-permalinks) uses the registered storefront host, numeric variant IDs and `?storefront=true` for cart review. This format works without a per-store UCP permalink capability check. Generating or copying a URL makes no store request and includes no account, binder or attribution fields. Buy Cards asks for a smaller selection if the URL would exceed 2,048 characters. Emails mark any omitted rows as “Listing only”. WooCommerce offers retain their product links.

Browser batches request `application/x-ndjson` and show each printing as it arrives. After a hosting change, verify through public HTTPS that an early result arrives while later printings are still running. If the host buffers responses, build with `PUBLIC_BINDER_OFFER_STREAMING=false` to use sequential JSON batches of up to three. Browsers also use JSON when the endpoint returns it.

## Private retailer history

Web and scheduled lookups share `~/private/pokemon-binder-retailer-history.sqlite`. Enable PDO SQLite and zlib for web and CLI PHP. The hosting account needs write access to the private directory. The optional `POKEMON_BINDER_RETAILER_ARCHIVE` override must be an absolute path outside the webroot. Shopify data is retained under the site's retention permission. Other sources declare their retention policy in the registry. Each upstream lookup records its timestamp, source, public query and outcome. Identical permitted catalog responses share one compressed payload. A PHP error log entry identifies a failed archive write.

Install `server/pokedex-binder/retailer-history.php` in the hosting account's private directory. Run `status` with the webroot to check observation counts and the most recent write. Schedule `rotate-backup` once daily to keep seven private weekday snapshots. Each snapshot includes committed WAL data and passes SQLite integrity verification before replacing the previous copy. For a separate snapshot, use `backup WEBROOT NEW_PRIVATE_FILE`. Monitor disk usage as the history grows.

In Utility Admin, open **Retailer observation history** to see the latest archive write failure alongside observation and backup times. The marker records the UTC time, registered retailer host and error category in the private offer-state directory, so it remains available if the archive cannot be opened. A successful lookup leaves the latest failure visible. If the host clears its temporary state directory, check the PHP error log for earlier failures.

```sh
umask 077
/opt/alt/php84/usr/bin/php "$HOME/private/retailer-history.php" status "$HOME/public_html"
/opt/alt/php84/usr/bin/php "$HOME/private/retailer-history.php" rotate-backup "$HOME/public_html"
```

After deployment, confirm that `/utilities/pokemon-binder/shopify-profile.json` is publicly reachable over HTTPS with `Cache-Control: public, max-age=3600`. Open Buy Cards and compare exact printings. For example, check 30th Celebration Pikachu #027 stamped holo at Swirl Café & Games and Diamond & Pearl Weavile #40 reverse holo at Pokemon Plug. Check the finish, condition, CAD price, and selected variant on each store page. Use another currently stocked printing if inventory has changed. [UCP profile hosting requirements](https://ucp.dev/specification/overview/#hosting)
