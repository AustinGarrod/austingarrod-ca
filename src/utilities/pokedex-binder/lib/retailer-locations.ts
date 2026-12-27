import retailers from "../../../../public/utilities/pokemon-binder/retailers.json";
import type { Coordinates } from "../../radius-map/lib/distance";
import { greatCircleDistanceMeters } from "../../radius-map/lib/triangulation";
import { buyingStores, isCrossBorder, type BuyingStore } from "./buying-offers";
import { normalizeSearch } from "./model";

interface Location extends Coordinates {
  city: string;
  region: string;
  cityOnly?: boolean;
}

interface Retailer {
  country: string;
  locations: readonly Location[];
  region?: string;
  onlineOnly?: boolean;
  pickupOnly?: boolean;
}

const directory: Record<BuyingStore, Retailer> = retailers;
const regions: Record<string, string> = {
  AB: "Alberta", BC: "British Columbia", MB: "Manitoba", NB: "New Brunswick",
  NS: "Nova Scotia", ON: "Ontario", PE: "Prince Edward Island", QC: "Québec",
  CT: "Connecticut",
};
const town = ({ city, region }: Location) => city + ", " + region;

export interface NearestLocation {
  location: Location;
  meters: number;
}
export type StoreDistances = ReadonlyMap<BuyingStore, NearestLocation>;

// Retain distances to public shops only. The user's coordinates are never part of the result.
export function storeDistances(origin: Coordinates): StoreDistances {
  const result = new Map<BuyingStore, NearestLocation>();
  for (const store of buyingStores) {
    for (const location of directory[store].locations) {
      const meters = greatCircleDistanceMeters(origin, location);
      if (meters < (result.get(store)?.meters ?? Infinity)) result.set(store, { location, meters });
    }
  }
  return result;
}

export function orderStores(stores: readonly BuyingStore[], distances?: StoreDistances): readonly BuyingStore[] {
  if (!distances) return stores;
  const distance = (store: BuyingStore) => distances.get(store)?.meters ?? Infinity;
  return [...stores].sort((a, b) => {
    const left = distance(a), right = distance(b);
    return left === right ? 0 : left - right;
  });
}

const kilometers = new Intl.NumberFormat("en-CA", { maximumFractionDigits: 0 });
export function storePlaces(store: BuyingStore, nearest?: NearestLocation) {
  const { country, locations, region, onlineOnly, pickupOnly } = directory[store];
  const cities = new Set(locations.map(town));
  const primary = nearest?.location ?? locations[0];
  const countryName = country === "CA" ? "Canada" : country;
  const place = primary ? town(primary) : region ? region + ", " + countryName : countryName + " · City unavailable";
  if (primary) cities.delete(town(primary));
  const distance = nearest ? (nearest.meters < 1000 ? "<1" : kilometers.format(nearest.meters / 1000)) + " km" : "";
  const note = onlineOnly ? "Online only" : pickupOnly ? "Pickup by order" : "";
  return { place, others: [...cities], distance, note };
}

export function storeLocation(store: string, nearest?: NearestLocation, compact = false): string {
  if (!Object.hasOwn(directory, store)) return "";
  const { place, others, distance, note } = storePlaces(store as BuyingStore, nearest);
  let label = place;
  if (nearest) label += " (" + distance + (nearest.location.cityOnly ? " to city" : "") + ")";
  if (others.length) label += compact ? " +" + others.length : " · " + others.join(" · ");
  return note ? label + " · " + note : label;
}

export function storeOptionTitle(store: BuyingStore, summary?: string) {
  const name = store + (isCrossBorder(store) ? " (cross-border)" : "");
  return summary ? name + " · " + summary : name;
}

export function storeOptionLabel(store: BuyingStore, { distances, summary }: { distances?: StoreDistances; summary?: string } = {}) {
  return storeOptionTitle(store, summary) + " · " + storeLocation(store, distances?.get(store), true);
}

export function retailerSearch(query: string, { primaryOnly, distances }: { primaryOnly?: boolean; distances?: StoreDistances } = {}) {
  const words = query.split(/[\s,]+/).filter(Boolean);
  const code = words.at(-1)?.toUpperCase();
  const region = code && Object.hasOwn(regions, code) ? code : undefined;
  if (region) words.pop();
  const terms = words.map(normalizeSearch);
  return (store: BuyingStore) => {
    const retailer = directory[store];
    const name = normalizeSearch(store);
    const matches = (city: string, area?: string) => (!region || region === area)
      && terms.every(term => name.includes(term) || normalizeSearch(city).includes(term)
        || (area && normalizeSearch(regions[area]).includes(term)));
    if (!retailer.locations.length) return matches("", retailer.region);
    if (primaryOnly) {
      const primary = distances?.get(store)?.location ?? retailer.locations[0];
      return matches(primary.city, primary.region);
    }
    return retailer.locations.some(location => matches(location.city, location.region));
  };
}
