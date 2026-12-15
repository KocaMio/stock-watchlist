import type { ExtensionState, ItemRecord, TabRecord } from "./types";

const DB_NAME = "stock-watchlist-extension";
const STORE = "state";
const KEY = "main";

function seedState(): ExtensionState {
  const tabs: TabRecord[] = [
    { id: 1, name: "庫存清單", kind: "holdings", sortOrder: 0, hidden: false },
    { id: 2, name: "台股指數", kind: "watch", sortOrder: 1, hidden: false },
    { id: 3, name: "美股指數", kind: "watch", sortOrder: 2, hidden: false },
  ];
  const seed: Array<[number, string, string, string]> = [
    [2, "^TWII", "^TWII", "加權指數"],
    [2, "^TWOII", "^TWOII", "櫃買指數"],
    [2, "^TFNI", "^TFNI", "金融類指數"],
    [2, "TXF", "TXF.TAIFEX", "台指期近月"],
    [3, "^DJI", "^DJI", "道瓊工業"],
    [3, "^IXIC", "^IXIC", "那斯達克"],
    [3, "^GSPC", "^GSPC", "S&P 500"],
    [3, "^SOX", "^SOX", "費城半導體"],
    [3, "^VIX", "^VIX", "VIX 恐慌指數"],
    [3, "^RUT", "^RUT", "羅素 2000"],
  ];
  const items: ItemRecord[] = seed.map(([tabId, code, symbol, name], i) => ({
    id: i + 1,
    tabId,
    code,
    symbol,
    name,
    shares: null,
    costPrice: null,
    sortOrder: seed.slice(0, i).filter(([t]) => t === tabId).length,
  }));
  return {
    version: 1,
    nextTabId: 4,
    nextItemId: items.length + 1,
    tabs,
    items,
    quotes: {},
    industry: null,
  };
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(): Promise<ExtensionState | null> {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const req = db.transaction(STORE, "readonly").objectStore(STORE).get(KEY);
      req.onsuccess = () => resolve((req.result as ExtensionState | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

async function idbPut(state: ExtensionState): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(state, KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

let cached: ExtensionState | null = null;
let loadPromise: Promise<ExtensionState> | null = null;
let writeChain: Promise<void> = Promise.resolve();

export async function loadState(): Promise<ExtensionState> {
  if (cached) return cached;
  if (!loadPromise) {
    loadPromise = (async () => {
      const stored = await idbGet().catch(() => null);
      cached = stored && stored.version === 1 ? stored : seedState();
      if (!stored) await idbPut(cached).catch(() => undefined);
      return cached;
    })();
  }
  return loadPromise;
}

/** 序列化寫入，避免盤中刷新與使用者操作同時寫 IndexedDB 互相覆寫。 */
export async function saveState(state: ExtensionState): Promise<void> {
  cached = state;
  writeChain = writeChain.then(() => idbPut(state)).catch(() => undefined);
  await writeChain;
}

export async function mutateState<T>(fn: (state: ExtensionState) => T): Promise<T> {
  const state = await loadState();
  const result = fn(state);
  await saveState(state);
  return result;
}
