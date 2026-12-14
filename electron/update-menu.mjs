// The command keeps its name when automatic checks change the status.
// Only a user-initiated check shows a dialog. Installation stays separate.
export function updateCheckItem(phase, store, click) {
  return {
    label: store ? "Mises à jour via Microsoft Store" : "Rechercher des mises à jour…",
    enabled: !store && phase !== "disabled" && phase !== "installing",
    click,
  };
}

export function updateStatus(state) {
  switch (state.phase) {
    case "checking": return "Recherche en cours…";
    case "current": return "caisse.bzh est à jour";
    case "downloading": return "Téléchargement de la version " + state.version + " (" + Math.round(state.percent) + " %)";
    case "ready": return "La version " + state.version + " est prête à installer";
    case "installing": return "Installation en cours…";
    case "error": return "Mise à jour indisponible";
    default: return "";
  }
}

export function manualCheck(controller, version, show) {
  let active = false;
  return async () => {
    if (active || !controller.enabled) return;
    active = true;
    try {
      const state = await controller.check();
      const hint = state.phase === "ready"
        ? "Après synchronisation et clôture du service, choisissez « Redémarrer et installer » dans le menu caisse.bzh."
        : state.phase === "downloading"
          ? "Le téléchargement continue en arrière-plan. Vous pouvez continuer à utiliser la caisse."
          : state.phase === "error" ? state.message + " Relancez la recherche depuis le menu caisse.bzh." : "";
      await show({
        type: state.phase === "error" ? "warning" : "info",
        title: "Mises à jour de caisse.bzh",
        message: updateStatus(state) || "Vérification indisponible",
        detail: ["Version installée · " + version, hint].filter(Boolean).join("\n\n"),
        buttons: ["Fermer"],
      });
    } finally {
      active = false;
    }
  };
}
