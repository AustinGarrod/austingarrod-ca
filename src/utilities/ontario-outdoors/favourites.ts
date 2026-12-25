import {
  createOutdoorsLibrary,
  mergeLibraries,
  readLibrary,
  toggleFavourite,
  type Category,
  type Filters,
  type Library,
  type OutdoorView,
} from "./library";
import { button, choice, div, element, errorText, fine, get, icon, title } from "./ui";
import { filterLabel } from "./seasons";
import type { Place, Places } from "./places";

const signIn = "/account/?returnTo=%2Futilities%2Fontario-outdoors%2F";
const names: Record<Category, string> = {
  zones: "Wildlife management units",
  waters: "Named waters",
  species: "Species",
};
const label: Record<string, string> = {
  "filters.activity": "Activity, species and season",
  "filters.licence": "Fishing licence",
  "filters.residency": "Residency",
  "filters.onlyActive": "In-season filter",
  "filters.contours": "Terrain contours",
  "filters.showAccess": "Access points",
  "filters.showParks": "Park markers",
  "filters.showWaters": "Named waters",
  ...names,
};
function value(library: Library, key: string) {
  if (key === "filters.activity")
    return [
      library.filters.species.replace(/[:-]/g, " ") || library.filters.activity,
      library.filters.seasonType && filterLabel(library.filters.seasonType),
    ]
      .filter(Boolean)
      .join(" · ");
  if (key.startsWith("filters.")) {
    const field = library.filters[key.slice(8) as keyof Filters];
    return typeof field === "boolean" ? (field ? "On" : "Off") : field;
  }
  return String(library[key as Category].length) + " items";
}

export class Favourites {
  private view: OutdoorView | undefined;
  // A storage lock may publish an earlier edit while later edits are still queued.
  // Present the uncommitted choices in order, scoped to this account only.
  private pendingFilters = new Set<Partial<Filters>>();
  private visibleFilters(): Filters | null {
    if (!this.view?.library) return null;
    return Object.assign({}, this.view.library.filters, ...this.pendingFilters);
  }
  private client = createOutdoorsLibrary((next) => {
    const prior = this.view;
    if (prior?.accountId !== next.accountId) this.pendingFilters.clear();
    this.view = next;
    const link = get<HTMLAnchorElement>("outdoors-account");
    link.textContent = next.accountId ? "Account" : "Sign in";
    link.href = next.accountId ? "/account/" : signIn;
    const changed =
      prior?.accountId !== next.accountId || JSON.stringify(prior?.library) !== JSON.stringify(next.library);
    if (changed) this.render(this.visibleFilters(), !!prior?.accountId && prior.accountId !== next.accountId);
    else this.render(undefined);
  });
  private writes = 0;
  constructor(
    readonly render: (filters: Filters | null | undefined, changedAccount?: boolean) => void,
    readonly notify: (message: string) => void,
    readonly open: () => void,
  ) {}
  start() {
    this.client.start();
  }
  busy() {
    return !!this.view?.inProgress || !!this.writes;
  }
  private edit(fn: (state: Library) => Library, patch?: Partial<Filters>) {
    if (!this.view?.library) return this.open();
    if (patch) this.pendingFilters.add(patch);
    this.writes++;
    void this.client
      .change(fn)
      .then(() => {
        if (patch) this.pendingFilters.delete(patch);
      })
      .catch((e) => {
        if (patch && this.pendingFilters.delete(patch)) this.render(this.visibleFilters());
        this.notify(errorText(e));
      })
      .finally(() => this.writes--);
  }
  filters(patch: Partial<Filters>) {
    if (!this.view?.library) return;
    this.edit((current) => readLibrary({ ...current, filters: { ...current.filters, ...patch } }), patch);
  }
  save(group: Category, id: string, name: string) {
    const saved = this.view?.library?.[group].includes(id) ?? false;
    const b = button("", () => this.edit((state) => toggleFavourite(state, group, id)), "od-icon od-save");
    b.title = (this.view?.library ? (saved ? "Remove " : "Save ") : "Sign in to save ") + name;
    b.setAttribute("aria-label", b.title);
    b.setAttribute("aria-pressed", String(saved));
    b.append(icon(saved ? "saved" : "bookmark"));
    return b;
  }
  panel(places: Places, choose: (p: Place) => void) {
    const root = div("od-content", title("Saved"));
    const view = this.view;
    if (!view?.library) {
      const link = element("a", "od-button od-primary", "Sign in to save");
      link.href = signIn;
      root.append(
        element(
          "p",
          "",
          "Keep your favourite units, fishing zones, waters and species together. Your residency and display preferences follow your account.",
        ),
        link,
        fine(view?.status ?? "Checking your account…"),
        fine("You can browse and download maps without signing in."),
      );
      return root;
    }
    const sync = button(view.inProgress ? "Syncing…" : "Sync now", () => this.client.sync());
    sync.disabled = !view.canSync || view.inProgress;
    root.append(div("od-row", fine(view.status), sync));
    if (view.prepared) {
      const resume = button("Resume review", () => this.client.resume(), "od-button od-primary");
      resume.disabled = view.inProgress || !view.canSync;
      root.append(fine("An interrupted review is saved on this device."), resume);
    } else if (view.conflict) {
      const review = view.conflict;
      const { conflicts } = mergeLibraries(review.base, review.working, review.baseline.state);
      const form = element(
        "form",
        "od-stack",
        element("h3", "", "Choose which changes to keep"),
        fine("Non-conflicting favourites are combined. Both copies are saved before the review is applied."),
      );
      const selected = new Map<string, "account" | "browser">();
      for (const key of conflicts) {
        const sel = element("select");
        sel.required = true;
        sel.add(new Option("Choose a version", ""));
        sel.add(new Option("This device · " + value(review.working, key), "browser"));
        sel.add(new Option("Account · " + value(review.baseline.state, key), "account"));
        sel.onchange = () => {
          if (sel.value === "browser" || sel.value === "account") selected.set(key, sel.value);
          else selected.delete(key);
        };
        form.append(element("label", "", label[key] ?? key, sel));
      }
      const resolve = element("button", "od-button od-primary", "Apply review");
      resolve.disabled = view.inProgress || !view.canSync;
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        void this.client.resolve(review, selected);
      });
      form.append(resolve);
      root.append(form);
    }
    const fishing = !!places.book.data.fishing.rules.length;
    const groups: Category[] = fishing ? ["zones", "waters", "species"] : ["zones", "species"];
    for (const group of groups) {
      const prefix = group === "zones" ? (fishing ? "fmz:" : "wmu:") : fishing ? "fishing:" : "hunting:";
      const saved = view.library[group].filter((id) => group === "waters" || id.startsWith(prefix));
      root.append(
        element(
          "h3",
          "od-heading",
          fishing && group === "zones" ? "Fisheries management zones" : names[group],
        ),
      );
      if (!saved.length) root.append(fine("Use the bookmark beside an item to save it here."));
      for (const id of saved) {
        const p = places.all.get(group === "waters" ? "water:" + id : id);
        root.append(
          div(
            "od-row",
            p ? choice(p.label, p.hint, () => choose(p)) : fine("Outside the current guide · " + id),
            this.save(group, id, p?.label ?? id),
          ),
        );
      }
    }
    root.append(fine("Map downloads stay on this device. Searches and exact positions aren’t synced."));
    return root;
  }
}
