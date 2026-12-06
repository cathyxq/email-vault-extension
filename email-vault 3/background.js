const DB_NAME = "email-vault";
const DB_VERSION = 1;
const STORE = "emails";

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: "id" });
        store.createIndex("capturedAt", "capturedAt");
        store.createIndex("company", "company");
        store.createIndex("lifecycleType", "lifecycleType");
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transact(mode, action) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const result = action(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(result?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  }).finally(() => db.close());
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const run = async () => {
    if (message.type === "SAVE_EMAIL") {
      if (message.skipExisting) {
        const result = await transact("readwrite", (store) => {
          const lookup = store.getKey(message.email.id);
          lookup.onsuccess = () => {
            if (lookup.result === undefined) store.add(message.email);
          };
          return lookup;
        });
        return { ok: true, duplicate: result !== undefined };
      }
      await transact("readwrite", (store) => store.put(message.email));
      return { ok: true, id: message.email.id };
    }
    if (message.type === "LIST_EMAILS") {
      const rows = await transact("readonly", (store) => store.getAll());
      return { ok: true, emails: (rows || []).sort((a, b) => b.capturedAt.localeCompare(a.capturedAt)) };
    }
    if (message.type === "UPDATE_EMAIL") {
      await transact("readwrite", (store) => store.put(message.email));
      return { ok: true };
    }
    if (message.type === "DELETE_EMAIL") {
      await transact("readwrite", (store) => store.delete(message.id));
      return { ok: true };
    }
    if (message.type === "OPEN_LIBRARY") {
      await chrome.tabs.create({ url: chrome.runtime.getURL("library.html") });
      return { ok: true };
    }
    return { ok: false, error: "Unknown request" };
  };

  run().then(sendResponse).catch((error) => sendResponse({ ok: false, error: error.message }));
  return true;
});
