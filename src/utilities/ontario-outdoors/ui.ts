import { formatDate, normal, type Source } from "./model";

export const get = <T extends HTMLElement = HTMLElement>(id: string) => {
  const target = document.getElementById(id);
  if (!target) throw new Error("Missing guide control " + id);
  return target as T;
};
export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls = "",
  ...content: (string | Node)[]
) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  node.append(...content);
  return node;
}
export const div = (cls: string, ...items: (string | Node)[]) => element("div", cls, ...items);
export const fine = (text: string) => element("p", "od-fine", text);
export const title = (text: string) => element("h2", "", text);
export const errorText = (e: unknown) =>
  e instanceof DOMException && e.name === "QuotaExceededError"
    ? "This device is out of space. Remove a map or free up storage, then resume."
    : e instanceof Error && e.name === "Error"
      ? e.message
      : "That didn’t work. Check your connection or device storage.";
export function icon(name: string) {
  const item = get<HTMLTemplateElement>("od-icons").content.querySelector('[data-icon="' + name + '"]')!;
  const copy = item.cloneNode(true) as HTMLElement;
  copy.setAttribute("aria-hidden", "true");
  return copy;
}
export function button(label: string, run: () => unknown, cls = "od-button") {
  const b = element("button", cls, label);
  b.type = "button";
  b.addEventListener("click", () => {
    void run();
  });
  return b;
}
export function external(text: string, url: string) {
  const a = element("a", "od-link", text, icon("external"));
  if (url.startsWith("https://")) {
    a.href = url;
    a.rel = "noreferrer noopener";
    a.target = "_blank";
  }
  return a;
}
export const sourceLink = (source: Source) => external(source.title, source.url);
export function disclosure(label: string, ...content: (Node | string)[]) {
  return element("details", "od-disclosure", element("summary", "", label), div("od-detail", ...content));
}
export function flag(text: string, type = "") {
  return element("span", "od-flag " + type, text);
}
export function dated(from: string, through: string) {
  return formatDate(from) + (from === through ? "" : " – " + formatDate(through));
}
export function checked(seconds?: number | null) {
  if (!seconds) return "Awaiting a source check";
  return (
    "Checked " +
    new Date(seconds * 1000).toLocaleString("en-CA", {
      timeZone: "America/Toronto",
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZoneName: "short",
    })
  );
}
export function choice(label: string, hint: string, select: () => unknown) {
  const b = button("", select, "od-choice");
  const text = element("span", "od-choice-copy", element("strong", "", label));
  if (hint) text.append(element("small", "", hint));
  b.append(text, icon("next"));
  return b;
}
export function pageable<T>(
  items: T[],
  apply: (t: T) => Node,
  options?: {
    label: string;
    text: (t: T) => string;
    size?: number;
    search?: string;
    onSearch?: (value: string) => void;
  },
) {
  const size = options?.size ?? 12;
  const root = div("od-pages"),
    list = div("od-list");
  const more = button("Show more", () => draw(), "od-button od-wide");
  let shown = 0,
    results = items;
  function draw() {
    const batch = results.slice(shown, shown + size);
    list.append(...batch.map(apply));
    shown += batch.length;
    if (!shown) list.append(fine("No matches. Try another name or clear the filter."));
    more.hidden = shown >= results.length;
    more.textContent = "Show more (" + (results.length - shown) + ")";
  }
  if (options && items.length > size) {
    const input = element("input", "od-text");
    input.type = "search";
    input.placeholder = options.label;
    input.setAttribute("aria-label", options.label);
    input.autocomplete = "off";
    const entries = items.map((t) => [t, normal(options.text(t))] as const);
    input.value = options.search ?? "";
    const filter = () => {
      const q = normal(input.value);
      results = entries.filter(([, s]) => s.includes(q)).map(([t]) => t);
      shown = 0;
      list.replaceChildren();
    };
    input.addEventListener("input", () => {
      options.onSearch?.(input.value);
      filter();
      draw();
    });
    if (input.value) filter();
    root.append(input);
  }
  root.append(list, more);
  draw();
  return root;
}
