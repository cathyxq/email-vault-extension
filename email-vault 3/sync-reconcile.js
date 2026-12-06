/**
 * Build a sync pass from local change markers and the server's capture index.
 * A dirty marker includes the revision the device last saw and a unique
 * mutation token so the storage layer can detect edits made during a sync.
 */
export function planVaultSync(local, remote) {
  const byId = new Map(remote.map((row) => [row.capture_id, row]));
  const actions = [];
  for (const row of local) {
    const current = byId.get(row.id);
    byId.delete(row.id);
    if (row.dirty) {
      if (!current && row.deleted && row.revision == null) {
        actions.push({ kind: "clear", local: row });
      } else if (!current && row.revision == null) {
        actions.push({ kind: "push", local: row });
      } else if (current?.revision === row.revision) {
        actions.push({ kind: "push", local: row, remote: current });
      } else if (current?.is_deleted && row.deleted) {
        actions.push({ kind: "pull", local: row, remote: current });
      } else {
        // A matching ID on a newly linked device may already have local edits.
        actions.push({ kind: "conflict", local: row, remote: current });
      }
    } else if (current && current.revision !== row.revision) {
      actions.push({ kind: "pull", local: row, remote: current });
    }
  }
  for (const row of byId.values()) actions.push({ kind: "pull", remote: row });
  return actions;
}

export async function syncVaultPass({ remote, token, repository }) {
  const [local, cloud] = await Promise.all([repository.index(), remote.listCaptures(token)]);
  const actions = planVaultSync(local, cloud);
  let cloudChanged = false;
  for (const action of actions) {
    const { kind, local: row, remote: cloudRow } = action;
    if (kind === "push") {
      const payload = row.deleted ? null : await repository.readPending(row.id, row.token);
      if (!row.deleted && !payload) continue;
      const result = await remote.writeCapture(token, row.id, payload, cloudRow?.revision);
      if (result) await repository.acknowledge(row, result);
      // A competing server write failed the revision check; revisit on the next pass.
    } else if (kind === "clear") {
      await repository.clearPending(row);
    } else {
      const snapshot = cloudRow && (cloudRow.is_deleted ? cloudRow :
        await remote.readCapture(token, cloudRow.capture_id, cloudRow.revision));
      if (cloudRow && !snapshot) continue;
      if (kind === "conflict") await repository.resolveConflict(row, snapshot);
      else await repository.applyRemote(snapshot, row);
      cloudChanged = true;
    }
  }
  return { cloudChanged };
}
