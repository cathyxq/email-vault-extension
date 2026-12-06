const EMAILS = "emails";
const CHANGES = "sync_changes";
const SETTINGS = "sync_settings";
const OWNER = "owner";

export function openVaultDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("email-vault", 2);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(EMAILS)) {
        const emails = db.createObjectStore(EMAILS, { keyPath: "id" });
        for (const field of ["capturedAt", "company", "lifecycleType"]) emails.createIndex(field, field);
      }
      if (!db.objectStoreNames.contains(CHANGES)) db.createObjectStore(CHANGES, { keyPath: "id" });
      if (!db.objectStoreNames.contains(SETTINGS)) db.createObjectStore(SETTINGS);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Close older Email Vault tabs, then reopen the library."));
  });
}

function value(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transact(mode, operation) {
  const db = await openVaultDb();
  try {
    const tx = db.transaction([EMAILS, CHANGES, SETTINGS], mode);
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || new Error("Email Vault storage operation was canceled."));
      tx.onerror = () => reject(tx.error);
    });
    const stores = [EMAILS, CHANGES, SETTINGS].map((name) => tx.objectStore(name));
    try {
      const result = await operation(...stores);
      await done;
      return result;
    } catch (error) {
      try { tx.abort(); } catch { /* transaction already finished */ }
      await done.catch(() => {});
      throw error;
    }
  } finally {
    db.close();
  }
}

function pending(id, old, deleted = false) {
  return { id, revision: old?.revision ?? null, deleted, dirty: true, token: crypto.randomUUID() };
}

function sameVersion(actual, expected) {
  if (!actual || !expected) return actual === expected;
  return actual.revision === expected.revision && actual.token === expected.token;
}

function equalJson(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && equalJson(a[key], b[key]));
}

export const vaultStore = {
  list: () => transact("readonly", (emails) => value(emails.getAll())),
  owner: () => transact("readonly", (_emails, _changes, settings) => value(settings.get(OWNER))),
  link: (owner) => transact("readwrite", async (emails, changes, settings) => {
    const linked = await value(settings.get(OWNER));
    if (linked && linked !== owner) throw new Error("This Chrome profile already has a vault linked to another account.");
    if (linked) return;
    const ids = await value(emails.getAllKeys());
    ids.forEach((id) => changes.put(pending(id)));
    settings.put(owner, OWNER);
  }),

  save: (email, onlyIfNew = false) => transact("readwrite", async (emails, changes, settings) => {
    if (onlyIfNew && await value(emails.getKey(email.id)) !== undefined) return { duplicate: true };
    const owner = await value(settings.get(OWNER));
    const current = owner ? await value(changes.get(email.id)) : null;
    emails.put(email);
    if (owner) changes.put(pending(email.id, current));
    return { duplicate: false };
  }),

  remove: (id) => transact("readwrite", async (emails, changes, settings) => {
    if (await value(settings.get(OWNER))) changes.put(pending(id, await value(changes.get(id)), true));
    emails.delete(id);
  }),

  index: () => transact("readonly", (_emails, changes) => value(changes.getAll())),
  readPending: (id, token) => transact("readonly", async (emails, changes) => {
    const current = await value(changes.get(id));
    return current?.token === token ? value(emails.get(id)) : null;
  }),

  acknowledge: (expected, remote) => transact("readwrite", async (_emails, changes) => {
    const current = await value(changes.get(expected.id));
    if (!current) return;
    if (sameVersion(current, expected)) {
      changes.put({ id: expected.id, deleted: remote.is_deleted, revision: remote.revision });
    } else if (current.revision === expected.revision) {
      changes.put({ ...current, revision: remote.revision });
    }
  }),

  clearPending: (expected) => transact("readwrite", async (_emails, changes) => {
    if (sameVersion(await value(changes.get(expected.id)), expected)) changes.delete(expected.id);
  }),

  applyRemote: (remote, expected) => replaceFromCloud(remote, expected, false),
  resolveConflict: (expected, remote) => replaceFromCloud(remote, expected, true)
};

function replaceFromCloud(remote, expected, preserveConflict) {
  const id = remote?.capture_id || expected.id;
  return transact("readwrite", async (emails, changes) => {
    if (!sameVersion(await value(changes.get(id)), expected)) return;
    if (preserveConflict && !expected.deleted) {
      const local = await value(emails.get(id));
      if (local && !equalJson(local, remote?.payload)) {
        const copyId = crypto.randomUUID();
        const suffix = "Saved as a separate copy after a sync conflict.";
        emails.add({ ...local, id: copyId, notes: [local.notes, suffix].filter(Boolean).join("\n\n") });
        changes.add(pending(copyId));
      }
    }
    if (!remote || remote.is_deleted) emails.delete(id);
    else emails.put(remote.payload);
    if (remote) changes.put({ id, deleted: remote.is_deleted, revision: remote.revision });
    else changes.delete(id);
  });
}
