import { execFileSync, spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import retailers from "../../public/utilities/pokemon-binder/retailers.json";
import { locationReview } from "../../server/pokedex-binder/retailer-qualification.json";
import { buyingStores } from "../../src/utilities/pokedex-binder/lib/buying-offers";
import { orderStores, retailerSearch, storeDistances, storeLocation, storeOptionLabel } from "../../src/utilities/pokedex-binder/lib/retailer-locations";
import { retailerChoices } from "../../src/utilities/pokedex-binder/lib/retailer-preferences";

it("records evidence for every shop and uses only reviewed coordinates", () => {
  expect(Object.keys(locationReview.retailers).sort()).toEqual([...buyingStores].sort());
  for (const store of buyingStores) {
    const { locations, country } = retailers[store];
    const review = locationReview.retailers[store];
    expect(review.sources.length, store).toBeGreaterThan(0);
    for (const source of review.sources) expect(new URL(source).protocol).toBe("https:");
    if (!locations.length) expect(review, store).toHaveProperty("note");
    const points = new Set<string>();
    for (const { city, region, lat, lng } of locations) {
      expect(city.trim(), store).toBeTruthy();
      expect(region, store).toMatch(country === "CA" ? /^(AB|BC|MB|NB|NS|ON|PE|QC)$/ : /^CT$/);
      expect(retailerSearch(region)(store), store).toBe(true);
      expect(retailerSearch(city + ", " + region)(store), store).toBe(true);
      expect(lat, store).toBeGreaterThan(40);
      expect(lat, store).toBeLessThan(84);
      expect(lng, store).toBeGreaterThan(-142);
      expect(lng, store).toBeLessThan(-52);
      points.add(lat + "," + lng);
    }
    expect(points.size, store).toBe(locations.length);
    expect(storeLocation(store), store).not.toMatch(/undefined|NaN/);
  }
});

it("matches names, every branch, accented towns and full regions without matching ON inside London", () => {
  expect(buyingStores.filter(retailerSearch("deck out"))).toEqual(["Deck Out Gaming"]);
  expect(retailerSearch("montreal")("Le Coin du Jeu")).toBe(true);
  expect(retailerSearch("Terrebonne Québec")("Le Coin du Jeu")).toBe(true);
  expect(retailerSearch("British Columbia")("Screen Free Games")).toBe(true);
  expect(retailerSearch("alberta")("Screen Free Games")).toBe(true);
  expect(retailerSearch("connecticut")("Pokemon Plug")).toBe(true);
  expect(retailerSearch("on")("GameZilla")).toBe(false);
  expect(retailerSearch("ON")("Corey's Cards and Games")).toBe(true);
  expect(retailerSearch("Oshawa BC")("Deck Out Gaming")).toBe(false);
  expect(buyingStores.filter(retailerSearch("401 Vaughan, ON"))).toEqual(["401 Games"]);
  expect(retailerSearch("")("Pokémon TCG Canada")).toBe(true);
  expect(storeLocation("retired retailer")).toBe("");
});

it("orders by the nearest branch, keeping one entry per retailer and the original save order", () => {
  const distances = storeDistances({ lat: 43.799, lng: -79.4991 });
  const sorted = orderStores(buyingStores, distances);
  expect(sorted[0]).toBe("401 Games");
  expect(new Set(sorted).size).toBe(buyingStores.length);
  expect(distances.get("401 Games")?.location.city).toBe("Vaughan");
  expect(retailerSearch("Vaughan", { primaryOnly: true })("401 Games")).toBe(false);
  expect(retailerSearch("Vaughan", { primaryOnly: true, distances })("401 Games")).toBe(true);
  expect(storeOptionLabel("401 Games", { distances })).toBe("401 Games · Vaughan, ON (<1 km) +1");
  expect(storeLocation("401 Games")).toBe("Toronto, ON · Vaughan, ON");
  expect(storeLocation("Kingdom of the Titans")).toBe("Chicoutimi, QC");
  expect(storeLocation("Pokemon Plug", distances.get("Pokemon Plug"))).toMatch(/Fairfield, CT \(.* km to city\) · Online only/);
  expect(storeLocation("Corey's Cards and Games")).toBe("ON, Canada · Online only");
  expect(storeLocation("Pokémon TCG Canada")).toBe("Canada · City unavailable");
  expect(sorted.slice(-2)).toEqual(["Corey's Cards and Games", "Pokémon TCG Canada"]);
  const oshawa = storeDistances({ lat: 43.8581, lng: -78.8758 });
  expect(orderStores(buyingStores, oshawa).slice(0, 2)).toEqual(["Deck Out Gaming", "MyPops.ca"]);
  expect(oshawa.get("Skyfox Games")!.meters).toBeCloseTo(4859, -2);
  expect(orderStores(buyingStores)).toBe(buyingStores);
  expect(retailerChoices("selected", sorted).stores).toEqual(buyingStores);
});

const php = process.env.PHP_BINARY || "php";
const version = spawnSync(php, ["-r", "echo PHP_VERSION_ID;"], { encoding: "utf8" });
it.skipIf(Number(version.stdout || 0) < 80400)("uses the same public locations for all email and Binder labels", () => {
  const labels = execFileSync(php, ["-r", `
    require 'public/utilities/pokemon-binder/api/_offers.php';
    require 'public/api/v1/_binder-stock-email.php';
    echo json_encode(array_map('binder_stock_email_location', array_column(BINDER_OFFER_STORES, 'name')), JSON_THROW_ON_ERROR);
  `], { encoding: "utf8" });
  expect(JSON.parse(labels)).toEqual(buyingStores.map(store => storeLocation(store)));
});
