import { handleSyncMessage, scheduleSync } from "./sync-service.js";
import { vaultStore } from "./sync-store.js";

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const run = async () => {
    const type = message?.type;
    if (type?.startsWith("SYNC_")) {
      if (sender.url !== chrome.runtime.getURL("library.html")) throw new Error("Open the Email Vault library to manage sync.");
      return { ok: true, status: await handleSyncMessage(type) };
    }
    if (type === "SAVE_EMAIL" || type === "UPDATE_EMAIL") {
      const result = await vaultStore.save(message.email, message.skipExisting);
      if (!result.duplicate) scheduleSync();
      return { ok: true, id: message.email.id, ...result };
    }
    if (type === "LIST_EMAILS") {
      const emails = await vaultStore.list();
      return { ok: true, emails: emails.sort((a, b) => b.capturedAt.localeCompare(a.capturedAt)) };
    }
    if (type === "DELETE_EMAIL") {
      await vaultStore.remove(message.id);
      scheduleSync();
      return { ok: true };
    }
    if (type === "OPEN_LIBRARY") {
      await chrome.tabs.create({ url: chrome.runtime.getURL("library.html") });
      return { ok: true };
    }
    return { ok: false, error: "Unknown request" };
  };

  run().then(sendResponse).catch((error) => sendResponse({ ok: false, error: error.message }));
  return true;
});
