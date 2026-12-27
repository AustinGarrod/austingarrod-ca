# Pokémon singles retailer qualification

The private [qualification ledger](retailer-qualification.json) records each candidate's status, reason, first-party evidence and sample binder printing. The [runtime registry](../../public/utilities/pokemon-binder/retailers.json) lists active merchants.

The November 29, 2026 search covered 261 candidate storefronts, including 247 in Canada and 14 abroad. It added 93 merchants to the nine already supported. 10 candidates were already listed or used another storefront. The ledger records the reason for each of the 158 deferred candidates. All 104 stores listed by Snapcaster have an outcome. Geographic searches supplemented the directories, including TrackaCard's 39 entries and 112 distinct merchant hostnames tagged for Pokémon and singles or online sales among 373 HobbyWatch locations. [Snapcaster vendor list](https://www.snapcaster.ca/about) · [HobbyWatch](https://hobbywatch.ca/stores) · [TrackaCard](https://trackacard.ca/stores)

## How stores qualify

Shopify qualification used the same Canadian market, exact printing query, link restrictions and PHP variant matcher as Buy Cards. Each enabled sample produced a buyable variant ID, CAD amount, recognized condition and matching set, collector number and finish. WooCommerce qualification used the public Store API and the common PHP offer matcher. [Shopify Storefront Catalog](https://shopify.dev/docs/agents/catalog/storefront-catalog) · [WooCommerce Products API](https://developer.woocommerce.com/docs/apis/store-api/resources-endpoints/products/)

Utopia Collectibles returned an in-stock Lightly Played Weedle from Base Set 2. The store's terms restrict crawling and scraping. Individual card searches use the WooCommerce Store API and retain request metadata in long-term history. [Weedle listing](https://booyahs.ca/product/weedle-common-base-set-2-100-130-lp/) · [Store terms](https://booyahs.ca/terms-of-service/)

## Maintaining store locations

Keep the store name and registry order stable. The Binder uses these names for saved choices, offers, carts and stock alerts. Put each public branch in the store’s `locations` array with its `city`, two-letter `region`, and decimal `lat` and `lng`. Check the street, municipality and direction against the retailer’s listing. Record sources and any exceptions under `locationReview` in the qualification ledger. Add new region names to the Binder’s [location search](../../src/utilities/pokedex-binder/lib/retailer-locations.ts).

Use `cityOnly: true` for a town centre when a storefront can’t be verified. Keep private mailing addresses out of the registry. If a merchant gives no city, use an empty array and include a top-level `region` only if confirmed. Mark online-only shops and pickup restrictions when the retailer states them.

Nearest first uses the closest branch for each retailer and keeps stores with no coordinates at the end. The browser calculates straight-line distances locally on request. No user coordinates belong in the registry, account settings or alert emails. Store stock and pricing still apply to the merchant as a whole.

## Rechecking an individual card

Run the operator command from the repository with PHP 8.4 and cURL, the exact retailer name, set ID, collector number and finish. It uses the normal lookup, cache, cooldown and archive configuration. A completed check exits successfully even if the card has since sold out. An unavailable retailer or retry exits with code 1. An invalid retailer, printing or invocation exits with code 2.

```sh
php scripts/check-pokemon-retailer.php "Utopia Collectibles" base4 100 normal
```
