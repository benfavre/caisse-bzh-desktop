// Fail closed when the renderer is gone or its last report is stale. Pending
// records survive ordinary exit, but an updater must not interrupt recovery.
export function recoveryReport(input, now = Date.now()) {
  if (!input || typeof input !== "object" || !Number.isSafeInteger(input.pending) || input.pending < 0 ||
      !Number.isSafeInteger(input.openTickets) || input.openTickets < 0 ||
      ["uncertain", "storageError", "busy", "shiftOpen"].some(key => typeof input[key] !== "boolean")) return null;
  return { pending: input.pending, openTickets: input.openTickets, uncertain: input.uncertain, storageError: input.storageError, busy: input.busy, shiftOpen: input.shiftOpen, at: now };
}
export function updateSafe(report, now = Date.now()) {
  return !!report && now >= report.at && now - report.at < 30000 && report.pending === 0 && report.openTickets === 0 &&
    !report.uncertain && !report.storageError && !report.busy && !report.shiftOpen;
}

// No customer or ticket data on the lock screen. Report transitions only.
export function alertFor(report, online) {
  if (!report) return "";
  if (report.storageError) return "Stockage local indisponible. Vérifiez le poste avant de poursuivre.";
  if (!online) return "Réseau déconnecté. Vérifiez le mode hors ligne de la caisse.";
  if (report.pending > 0) return "Des opérations attendent la synchronisation.";
  if (report.uncertain || report.busy) return "";
  return "La caisse est connectée. Aucune opération en attente.";
}

export function needsConfirmation(report) {
  return !!report && !!(report.storageError || report.busy || report.pending || report.openTickets);
}
