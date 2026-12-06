import { createVaultRemote } from "./sync-remote.js";
import { syncVaultPass } from "./sync-reconcile.js";
import { vaultStore } from "./sync-store.js";

const remote = createVaultRemote("https://krxynzwatuetakwbqeca.supabase.co", "sb_publishable_75tjx2rvC8FlK1LabIIE-w_JT5N5b3V");
const SESSION = "emailVaultSyncSession";
const STATUS = "emailVaultSyncStatus";
const ALARM = "email-vault-sync";
const storageReady = chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
let queue = Promise.resolve();
let job;

function serialize(action) {
  const run = queue.then(action);
  queue = run.catch(() => {});
  return run;
}

async function stored(key) {
  await storageReady;
  return (await chrome.storage.local.get(key))[key];
}

async function set(key, value) {
  await storageReady;
  await chrome.storage.local.set({ [key]: value });
}

async function ensureAlarm() {
  if (!await chrome.alarms.get(ALARM)) await chrome.alarms.create(ALARM, { periodInMinutes: 1 });
}

async function saveSession(token) {
  if (!token?.access_token || !token.refresh_token || !token.user?.id) throw new Error("Google sign-in did not return a valid session.");
  const session = {
    access: token.access_token, refresh: token.refresh_token,
    expires: token.expires_at ? token.expires_at * 1000 : Date.now() + token.expires_in * 1000,
    owner: token.user.id, email: token.user.email
  };
  const linked = await vaultStore.owner();
  if (linked && linked !== session.owner) {
    await remote.signOut(session.access).catch(() => {});
    throw new Error("Sign in with the Google account linked to this vault.");
  }
  await set(SESSION, session);
  return session;
}

async function validSession() {
  const session = await stored(SESSION);
  if (!session || session.expires > Date.now() + 60000) return session;
  try {
    return await saveSession(await remote.refresh(session.refresh));
  } catch (error) {
    if (error.status === 400 || error.status === 401) await chrome.storage.local.remove(SESSION);
    throw error;
  }
}

async function syncStatus() {
  const [session, status, owner] = await Promise.all([stored(SESSION), stored(STATUS), vaultStore.owner()]);
  return {
    email: session?.email || "", signedIn: Boolean(session), enabled: Boolean(session && owner === session.owner),
    lastSync: status?.lastSync || null, error: status?.error || "", cloudUpdate: status?.cloudUpdate || null,
    redirectUrl: chrome.identity.getRedirectURL("email-vault-auth")
  };
}

async function runSync() {
  try {
    const session = await validSession();
    if (!session || await vaultStore.owner() !== session.owner) return;
    const { cloudChanged } = await syncVaultPass({ remote, token: session.access, repository: vaultStore });
    const now = new Date().toISOString();
    const previous = await stored(STATUS);
    await set(STATUS, { lastSync: now, error: "", cloudUpdate: cloudChanged ? now : previous?.cloudUpdate || null });
  } catch (error) {
    await set(STATUS, { ...(await stored(STATUS)), error: error.message });
    throw error;
  }
}

export function scheduleSync() {
  if (!job) {
    job = serialize(runSync).finally(() => { job = null; });
    job.catch(() => {});
  }
  return job;
}

export async function handleSyncMessage(type) {
  if (type === "SYNC_STATUS") return syncStatus();
  if (type === "SYNC_NOW") {
    await scheduleSync();
    return syncStatus();
  }
  await serialize(async () => {
    if (type === "SYNC_SIGN_IN") {
      await saveSession(await remote.signIn(chrome.identity));
      await set(STATUS, {});
    } else if (type === "SYNC_ENABLE") {
      const session = await validSession();
      if (!session) throw new Error("Sign in before enabling sync.");
      await vaultStore.link(session.owner);
      await ensureAlarm();
    } else if (type === "SYNC_SIGN_OUT") {
      const session = await stored(SESSION);
      await chrome.storage.local.remove([SESSION, STATUS]);
      if (session) await remote.signOut(session.access).catch(() => {});
    } else {
      throw new Error("Unknown sync action.");
    }
  });
  if (type === "SYNC_SIGN_IN" || type === "SYNC_ENABLE") {
    await ensureAlarm();
    scheduleSync();
  }
  return syncStatus();
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) scheduleSync();
});
chrome.runtime.onStartup.addListener(() => ensureAlarm().catch(() => {}));
