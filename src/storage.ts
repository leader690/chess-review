export type StoredGame = { id:string; pgn:string; white:string; black:string; date:string; result:string; speed:string };
export type AnalysisSnapshot = {
  gameId:string;
  depth:number;
  scores:unknown[];
  labels:string[];
  moveLosses:number[];
  moveReviews:unknown[];
  openingAtPly:unknown[];
  updatedAt:number;
};

const DB_NAME = "chess-review";
const DB_VERSION = 1;
const GAMES = "games";
const ANALYSIS = "analysis";
let database: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (database) return database;
  database = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is unavailable in this browser."));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(GAMES)) db.createObjectStore(GAMES, { keyPath: "id" });
      if (!db.objectStoreNames.contains(ANALYSIS)) db.createObjectStore(ANALYSIS, { keyPath: "gameId" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Could not open local database."));
    request.onblocked = () => reject(new Error("The local database is blocked by another tab. Close other Chess Review tabs and retry."));
  }).catch(error => {
    database = null;
    throw error;
  });
  return database!;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Local database request failed."));
  });
}

export async function loadGames<T extends StoredGame = StoredGame>(): Promise<T[]> {
  const db = await openDatabase();
  const records = await requestResult(db.transaction(GAMES, "readonly").objectStore(GAMES).getAll()) as T[];
  if (records.length) return records;
  // One-time migration from the previous localStorage-backed release.
  try {
    const legacy = JSON.parse(localStorage.getItem("chess-review-games-v1") || "[]") as T[];
    if (Array.isArray(legacy) && legacy.length) {
      await saveGames(legacy);
      return legacy;
    }
  } catch {
    // Corrupt or unavailable legacy storage should not prevent the app opening.
  }
  return [];
}

export async function saveGames<T extends StoredGame>(games: T[]): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(GAMES, "readwrite");
    const store = tx.objectStore(GAMES);
    store.clear();
    for (const game of games) store.put(game);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("Could not save the game library."));
    tx.onabort = () => reject(tx.error || new Error("Saving the game library was cancelled."));
  });
}

export async function loadAnalysis<T extends AnalysisSnapshot = AnalysisSnapshot>(gameId: string): Promise<T | null> {
  const db = await openDatabase();
  const result = await requestResult(db.transaction(ANALYSIS, "readonly").objectStore(ANALYSIS).get(gameId));
  return (result as T | undefined) ?? null;
}

export async function saveAnalysis<T extends AnalysisSnapshot>(snapshot: T): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(ANALYSIS, "readwrite");
    tx.objectStore(ANALYSIS).put(snapshot);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("Could not save game analysis."));
    tx.onabort = () => reject(tx.error || new Error("Saving analysis was cancelled."));
  });
}
