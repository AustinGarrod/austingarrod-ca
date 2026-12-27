import { binderViewForUrl, binderViewPaths, legacyBinderView, type BinderView } from "../lib/view-routes";

type ViewListener = (view: BinderView) => void;

function viewFromHistory(): BinderView {
  const url = new URL(location.href);
  const legacy = legacyBinderView(url);
  if (legacy) {
    url.pathname = binderViewPaths[legacy];
    url.searchParams.delete("view");
    history.replaceState(history.state, "", url);
  }
  return binderViewForUrl(url);
}

export function binderViews() {
  // The page has one h1. It moves to the open view's header, and data-view shows its part for that
  // view: in Binders the home title or the open binder's name (kept by master-ui), else "Buy cards".
  const heading = document.getElementById("binder-view-title")!;
  for (const label of heading.querySelectorAll<HTMLElement>("[data-label]")) {
    label.textContent = label.dataset.label!;
  }
  const views = {
    binders: {
      workspace: document.getElementById("binders-workspace")!,
      header: document.querySelector<HTMLElement>("#binder-bar .dex-appbar-title")!,
      link: document.getElementById("binders-open")!,
    },
    "buy-cards": {
      workspace: document.getElementById("buy-cards-workspace")!,
      header: document.getElementById("buy-cards-heading")!,
      link: document.getElementById("buy-cards-open")!,
    },
    settings: {
      workspace: document.getElementById("binder-settings")!,
      header: document.getElementById("binder-settings-heading")!,
      link: document.getElementById("settings-open")!,
    },
  };
  const positions = new Map<BinderView, { scroll: number; focus?: HTMLElement }>();
  const metadata = document.getElementById("dex-app")!.dataset;
  const descriptions = document.head.querySelectorAll<HTMLMetaElement>(
    'meta[name="description"], meta[property="og:description"], meta[name="twitter:description"]'
  );
  const canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]')!;
  const openGraphUrl = document.head.querySelector<HTMLMetaElement>('meta[property="og:url"]')!;
  const shareTitles = document.head.querySelectorAll<HTMLMetaElement>('meta[property="og:title"], meta[name="twitter:title"]');
  let selected: BinderView | undefined;
  let listener: ViewListener | undefined;
  let home: (() => void) | undefined;
  let binderHistory: unknown = null;

  function show(view: BinderView) {
    if (view === selected) return;
    const prior = selected;
    if (prior) {
      const active = document.activeElement;
      const focus = active instanceof HTMLElement && views[prior].workspace.contains(active) ? active : undefined;
      positions.set(prior, { scroll: window.scrollY, focus });
    }
    selected = view;
    if (view === "binders") binderHistory = history.state;
    document.title = view === "buy-cards" ? metadata.buyingTitle!
      : (view === "settings" ? "Settings | " : "") + metadata.bindersTitle!;
    for (const description of descriptions) {
      description.content = view === "buy-cards" ? metadata.buyingDescription! : metadata.bindersDescription!;
    }
    const robots = document.head.querySelector<HTMLMetaElement>('meta[name="robots"]');
    if (view === "settings" && !robots) {
      const tag = document.createElement("meta");
      tag.name = "robots";
      tag.content = "noindex";
      document.head.append(tag);
    } else if (view !== "settings") robots?.remove();
    canonical.href = new URL(binderViewPaths[view], canonical.href).href;
    openGraphUrl.content = canonical.href;
    for (const title of shareTitles) title.content = document.title;
    heading.dataset.view = view;
    if (heading.parentElement !== views[view].header) {
      // In Binders the h1 follows the set label; in Buy cards it leads the header.
      if (view === "binders") document.getElementById("master-set-label")!.after(heading);
      else views[view].header.prepend(heading);
    }
    for (const [id, { workspace, link }] of Object.entries(views)) {
      workspace.hidden = id !== view;
      if (id === view) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
    listener?.(view);
    if (prior) {
      const position = positions.get(view);
      const focus = position?.focus;
      (focus?.isConnected && focus.getClientRects().length ? focus : heading).focus({ preventScroll: true });
      window.scrollTo({ top: position?.scroll ?? 0, behavior: "instant" });
    }
  }

  history.scrollRestoration = "manual";
  function go(view: BinderView, href: string) {
    if (view === selected) {
      if (view === "binders") home?.();
      return;
    }
    if (selected === "binders") binderHistory = history.state;
    history.pushState(view === "binders" && selected === "settings" ? binderHistory : null, "", href);
    show(view);
  }
  show(viewFromHistory());
  window.addEventListener("popstate", () => show(viewFromHistory()));
  document.addEventListener("click", event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = (event.target as Element).closest<HTMLAnchorElement>("a[data-binder-view]");
    const view = link?.dataset.binderView;
    if (!link || (view !== "binders" && view !== "buy-cards" && view !== "settings")) return;
    event.preventDefault();
    go(view, link.href);
  });

  return {
    openSettings: () => go("settings", binderViewPaths.settings),
    subscribe(callback: ViewListener) {
      listener = callback;
      callback(selected!);
    },
    onHome(callback: () => void) {
      home = callback;
    },
  };
}
