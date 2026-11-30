/** Browser storage (IndexedDB): projects, photos (shared by all projects), settings. */
import type { FamilyEvent, PhotoRec, Project } from './model.ts';
import { familyToEvents } from './model.ts';

const DB_NAME = 'fotokalendar';
let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('projects', { keyPath: 'id' });
      db.createObjectStore('photos', { keyPath: 'id' });
      db.createObjectStore('settings');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req ? req.result : (undefined as T));
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/**
 * Older data: one app-wide list of family anniversaries + a per-calendar on/off switch.
 * Now every calendar has its own list of events; old calendars get a copy of the old list.
 */
async function upgrade(p: Project | undefined): Promise<Project | undefined> {
  if (!p || Array.isArray(p.events)) return p;
  const old = p as Project & { family?: boolean };
  const family = old.family !== false ? await db.getFamily() : [];
  delete old.family;
  return { ...old, events: familyToEvents(family) };
}

export const db = {
  listProjects: async () =>
    (await Promise.all((await run<Project[]>('projects', 'readonly', (s) => s.getAll())).map(upgrade))) as Project[],
  getProject: async (id: string) => upgrade(await run<Project | undefined>('projects', 'readonly', (s) => s.get(id))),
  putProject: (p: Project) => run('projects', 'readwrite', (s) => void s.put(p)),
  deleteProject: (id: string) => run('projects', 'readwrite', (s) => void s.delete(id)),

  getPhoto: (id: string) => run<PhotoRec | undefined>('photos', 'readonly', (s) => s.get(id)),
  hasPhoto: async (id: string) => (await run<number>('photos', 'readonly', (s) => s.count(id))) > 0,
  putPhoto: (p: PhotoRec) => run('photos', 'readwrite', (s) => void s.put(p)),
  photoIds: () => run<IDBValidKey[]>('photos', 'readonly', (s) => s.getAllKeys()),
  deletePhoto: (id: string) => run('photos', 'readwrite', (s) => void s.delete(id)),

  /** the user's own pictures offered in the events dialog (undefined = never saved yet) */
  getIcons: () => run<string[] | undefined>('settings', 'readonly', (s) => s.get('icons')),
  putIcons: (list: string[]) => run('settings', 'readwrite', (s) => void s.put(list, 'icons')),

  /** folder chosen for "Zálohovat vše" (Edge/Chrome; a FileSystemDirectoryHandle) */
  getBackupDir: () => run<unknown>('settings', 'readonly', (s) => s.get('backupDir')),
  putBackupDir: (dir: unknown) => run('settings', 'readwrite', (s) => void s.put(dir, 'backupDir')),

  /** old app-wide family anniversaries (read only for migrating older calendars) */
  getFamily: async () =>
    (await run<FamilyEvent[] | undefined>('settings', 'readonly', (s) => s.get('family'))) ?? [],
};

/**
 * Saves a calendar from the editor, but only if it still exists: a calendar deleted in another tab must not
 * come back. Returns false when it was gone (nothing written).
 */
export async function saveExisting(p: Project): Promise<boolean> {
  const d = await open();
  return new Promise((resolve, reject) => {
    const tx = d.transaction('projects', 'readwrite');
    const store = tx.objectStore('projects');
    let ok = false;
    const get = store.getKey(p.id);
    get.onsuccess = () => {
      if (get.result === undefined) return;
      ok = true;
      store.put(p);
    };
    tx.oncomplete = () => resolve(ok);
    tx.onerror = () => reject(tx.error);
  });
}

// ---- one editor per calendar (across tabs/windows), via the Web Locks API ----------------------------
const lockName = (id: string) => `fotokalendar:${id}`;

/** Is this calendar open in an editor (in any tab)? */
export async function isOpenInEditor(id: string): Promise<boolean> {
  const q = await navigator.locks?.query?.();
  return !!q?.held?.some((l) => l.name === lockName(id));
}

/**
 * Holds the editing lock of a calendar until release() is called. `steal` takes it from another tab
 * (that tab's onLost runs). Resolves null when the calendar is open elsewhere (and steal is false).
 * Without the Web Locks API (old browsers) editing is simply allowed.
 */
export function lockCalendar(id: string, steal: boolean, onLost: () => void): Promise<{ release: () => void } | null> {
  if (!navigator.locks) return Promise.resolve({ release: () => {} });
  return new Promise((resolve) => {
    let released = false;
    navigator.locks.request(lockName(id), steal ? { steal: true } : { ifAvailable: true }, (lock) => {
      if (!lock) { resolve(null); return; }
      return new Promise<void>((done) => resolve({ release: () => { released = true; done(); } }));
    }).catch(() => { if (!released) onLost(); }); // AbortError: another tab took the lock
  });
}

/** Deletes photos no project uses any more. */
export async function cleanupPhotos() {
  const used = new Set((await db.listProjects()).flatMap((p) => p.photos));
  for (const id of await db.photoIds()) if (!used.has(String(id))) await db.deletePhoto(String(id));
}

/** Ask the browser not to clear our storage on its own. */
export async function requestPersistence(): Promise<boolean> {
  try {
    if (await navigator.storage?.persisted?.()) return true;
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}
