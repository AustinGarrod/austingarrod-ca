import { root } from "./model";

type State = "saving" | "ready" | "different" | "unavailable";
const script = root + "sw.js";

// An older worker can still control a page that just loaded a new release.
// Only the worker that finished installing can confirm its offline version.
function installed(worker: ServiceWorker, version?: string): Promise<string | null> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    function finish(version: string | null) {
      window.clearTimeout(timer);
      port1.close();
      resolve(version);
    }
    const timer = window.setTimeout(() => finish(null), 3000);
    port1.onmessage = (e) => finish(typeof e.data === "string" ? e.data : null);
    try {
      worker.postMessage(
        { type: "outdoors:installed-release", repair: navigator.onLine ? version : undefined },
        [port2],
      );
    } catch {
      finish(null);
    }
  });
}

function activated(worker: ServiceWorker): Promise<boolean> {
  return new Promise((resolve) => {
    function finish(ok: boolean) {
      window.clearTimeout(timer);
      worker.removeEventListener("statechange", check);
      resolve(ok);
    }
    function check() {
      if (worker.state === "activated" || worker.state === "redundant") finish(worker.state === "activated");
    }
    const timer = window.setTimeout(() => finish(false), 30000);
    worker.addEventListener("statechange", check);
    check();
  });
}

export class OfflineShell {
  state: State = "saving";
  private registration?: ServiceWorkerRegistration;
  private serial = 0;
  private started = false;
  private checking?: Promise<void>;

  constructor(private draw: () => void) {}

  private set(state: State) {
    if (state === this.state) return;
    this.state = state;
    this.draw();
  }

  private inspect = async () => {
    const serial = ++this.serial;
    const registration = this.registration;
    const next = registration?.installing ?? registration?.waiting ?? registration?.active;
    if (next && next.state !== "activated" && next.state !== "redundant") {
      next.addEventListener("statechange", this.inspect, { once: true });
      this.set("saving");
      return;
    }
    const worker = navigator.serviceWorker.controller;
    const page = document.querySelector<HTMLElement>("[data-utility-version]")?.dataset.utilityVersion;
    const version = worker ? await installed(worker, page) : null;
    if (serial !== this.serial || worker !== navigator.serviceWorker.controller) return;
    this.set(!version ? "unavailable" : page === version ? "ready" : "different");
  };

  start() {
    if (!import.meta.env.PROD || !("serviceWorker" in navigator)) {
      this.set("unavailable");
      return;
    }
    this.started = true;
    navigator.serviceWorker.addEventListener("controllerchange", this.inspect);
    window.addEventListener("online", () => this.retry());
    this.retry();
  }

  retry() {
    if (!this.started || this.checking) return;
    this.checking = this.connect().finally(() => {
      this.checking = undefined;
    });
  }

  private async connect() {
    try {
      if (!this.registration) {
        const r = await navigator.serviceWorker.register(script, { scope: root, updateViaCache: "none" });
        this.registration = r;
        r.addEventListener("updatefound", this.inspect);
      } else if (navigator.onLine && !this.registration.installing && !this.registration.waiting) {
        await this.registration.update();
      }
    } catch {
      // A failed request does not invalidate an already saved copy.
    }
    await this.inspect();
  }

  async prepare(version: string): Promise<boolean> {
    if (!this.started || !navigator.serviceWorker.controller) return true;
    try {
      const registration = this.registration ?? (await navigator.serviceWorker.getRegistration(root));
      if (!registration || registration.scope !== location.origin + root) return false;
      if (!registration.installing && !registration.waiting) await registration.update();
      const worker = registration.installing ?? registration.waiting ?? registration.active;
      if (!worker || !(await activated(worker))) return false;
      return (await installed(worker, version)) === version && worker === navigator.serviceWorker.controller;
    } catch {
      return false;
    }
  }
}
