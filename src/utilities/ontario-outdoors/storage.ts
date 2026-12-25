// Account data is deliberately kept in the separate shared account repository.
export type Store = "guide" | "chunks" | "downloads";
let database: Promise<IDBDatabase> | undefined;
export function databaseForFieldGuide() {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("austingarrod.ontario-outdoors.field.v1", 1);
    request.onupgradeneeded = () => {
      for (const name of ["guide", "chunks", "downloads"]) request.result.createObjectStore(name);
    };
    request.onblocked = () => reject(new Error("Close other copies of Ontario Hunting & Fishing Map and retry."));
    request.onsuccess = () => {
      request.result.onversionchange = () => {
        request.result.close();
        database = undefined;
      };
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  }));
}
function completed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("Device storage is unavailable."));
    tx.onerror = () => reject(tx.error);
  });
}
export async function read<T>(store: Store, key: IDBValidKey): Promise<T | undefined> {
  const db = await databaseForFieldGuide();
  const tx = db.transaction(store, "readonly");
  const request = tx.objectStore(store).get(key);
  await completed(tx);
  return request.result;
}
export async function list<T>(store: Store): Promise<T[]> {
  const db = await databaseForFieldGuide();
  const tx = db.transaction(store, "readonly");
  const request = tx.objectStore(store).getAll();
  await completed(tx);
  return request.result;
}
export async function write(stores: Store[], apply: (tx: IDBTransaction) => void) {
  const db = await databaseForFieldGuide();
  const tx = db.transaction(stores, "readwrite");
  const promise = completed(tx);
  try {
    apply(tx);
  } catch (e) {
    tx.abort();
    await promise.catch(() => {});
    throw e;
  }
  await promise;
}
export function put(store: Store, key: IDBValidKey, value: unknown) {
  return write([store], (tx) => {
    tx.objectStore(store).put(value, key);
  });
}
export async function sha256(data: ArrayBuffer) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return [...bytes].map((n) => n.toString(16).padStart(2, "0")).join("");
}
export async function checkedJSON<T>(response: Response, digest: string, expectedBytes?: number): Promise<T> {
  if (!response.ok || response.redirected) throw new Error("A guide file is unavailable.");
  const bytes = await response.arrayBuffer();
  if ((expectedBytes && bytes.byteLength !== expectedBytes) || (await sha256(bytes)) !== digest) {
    throw new Error("An incomplete guide update was ignored.");
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}
export function openPublic(url: string, timeout = 18000) {
  return fetch(url, {
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(timeout),
  });
}
