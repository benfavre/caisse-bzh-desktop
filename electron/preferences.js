const $ = id => document.getElementById(id);
const api = window.preferences;
const toggles = ["keepAwake", "notifications", "autostart", "kiosk", "kioskTouchEscape", "trayEnabled"];
const AZERTY_MAP = { "&": "1", "é": "2", "\"": "3", "'": "4", "(": "5", "-": "6", "è": "7", "_": "8", "ç": "9", "à": "0" };
let settings;
let printers = [];
let busy = false;

function normalizeAzertyLocal(raw) {
  const s = String(raw || "").trim();
  if (!s || !/^[0-9&é"'(\-è_çà]+$/.test(s)) return s;
  let out = "";
  for (const ch of s) out += AZERTY_MAP[ch] ?? ch;
  return out;
}

function status(text, error = false) {
  $("status").textContent = text;
  $("status").classList.toggle("error", error);
}

function show(section) {
  const valid = ["general", "printing", "labels", "devices", "shortcuts", "system"];
  const target = valid.includes(section) ? section : (section === "printers" ? "printing" : "general");
  for (const article of document.querySelectorAll("article")) article.hidden = article.id !== target;
  for (const button of document.querySelectorAll("[data-section]")) {
    if (button.dataset.section === target) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  if (["printing", "labels"].includes(target) && settings) refresh();
  if (target === "devices" && settings) refreshTargets();
  if (target === "system" && settings) refreshSystem();
}

function renderLabels() {
  const { labels, formats, defaultFormat } = settings;
  const missing = labels.printer && !printers.some(p => p.name === labels.printer);
  const queue = $("labelPrinter");
  queue.replaceChildren(new Option("Toujours demander", ""));
  if (missing) queue.add(new Option(labels.printer + " (indisponible)", labels.printer));
  for (const p of printers) queue.add(new Option(p.label + (p.isDefault ? " (par défaut)" : ""), p.name));
  queue.value = labels.printer;
  $("labelHint").classList.toggle("error", !!missing);
  $("labelHint").textContent = missing ? "Imprimante introuvable. Vérifiez la file dans la boîte d’impression."
    : !labels.printer ? "Sélectionnez une imprimante pour les étiquettes du stock."
    : labels.confirm ? "Vérifiez le format dans la boîte d’impression." : "Envoi direct à cette imprimante.";
  $("labelConfirm").disabled = !labels.printer || !!missing;
  $("labelConfirm").checked = $("labelConfirm").disabled || labels.confirm;
  $("labelDriver").disabled = $("labelConfirm").disabled;
  $("labelDriver").checked = !$("labelDriver").disabled && labels.driverPaper;
  $("labelMono").checked = labels.mono;
  const format = $("labelFormat");
  format.replaceChildren(new Option("Dernier format du magasin", ""));
  for (const [id, f] of Object.entries(formats)) format.add(new Option(f.title, id));
  format.value = labels.format;
  const f = formats[labels.format || defaultFormat];
  const size = [f.width, f.height].map(n => n.toLocaleString("fr-FR")).join(" × ") + " mm";
  $("labelSize").textContent = !labels.format ? "Le test local utilise un rouleau de 50 × 30 mm."
    : f.sheet ? "Une étiquette de " + size + " dans la première case pour le test."
    : "Le format choisi dans le stock reste prioritaire pour chaque tirage.";
  const pattern = $("labelPattern").value;
  $("labelCaption").textContent = size;
  $("labelGuide").textContent = pattern === "price" ? "Scannez le code de test pour vérifier sa lisibilité."
    : "Vérifiez le cadre à 1 mm du bord et mesurez le trait de 10 mm.";
  const url = new URL("test-label.html", location.href);
  url.search = new URLSearchParams({ preview: "1", pattern, width: f.width, height: f.height });
  if ($("labelPreview").src !== url.href) $("labelPreview").src = url.href;
}

async function labelDemo(pdf) {
  $("labelTest").disabled = $("labelPdf").disabled = true;
  status("Préparation de l’étiquette…");
  try {
    const result = await api.labelTest($("labelPattern").value, pdf);
    if (result.canceled || /cancel/i.test(result.error || "")) status("Opération annulée.");
    else if (result.ok) status(pdf ? "Étiquette PDF enregistrée." : "Étiquette envoyée à l’impression.");
    else status(pdf ? "Échec de l’enregistrement." : "Aucune étiquette imprimée.", true);
  } catch {
    status("Essai impossible. Réessayez.", true);
  } finally {
    $("labelTest").disabled = $("labelPdf").disabled = false;
  }
}

function renderGeneralAndQoL() {
  for (const key of toggles) $(key).checked = !!settings[key];
  const validStarts = ["caisse", "ventes", "catalogue", "clients", "stats"];
  $("startPage").value = validStarts.includes(settings.startPage) ? settings.startPage : "caisse";
  $("theme").value = settings.theme || "light";
  $("idleLockMinutes").value = String(settings.idleLockMinutes || 0);
  $("zoom").textContent = Math.round(settings.zoom * 100) + " %";
  $("plus").disabled = settings.zoom >= 3;
  $("minus").disabled = settings.zoom <= 0.5;
  $("autostart").disabled = !settings.autostartSupported;
  $("startupHint").textContent = settings.autostartSupported ? "" : "Indisponible dans cette version de l’application.";

  const audio = settings.audio || { enabled: true, volume: 0.35 };
  $("audioEnabled").checked = audio.enabled !== false;
  const volPct = Math.round((audio.volume ?? 0.35) * 100);
  $("audioVolume").value = String(volPct);
  $("audioVolume").disabled = !audio.enabled;
  $("audioVolumeLabel").textContent = volPct + " %";

  const cd = settings.customerDisplay || { enabled: false, displayIndex: 1 };
  const displays = Array.isArray(settings.displays) ? settings.displays : [];
  $("customerDisplayEnabled").checked = !!cd.enabled;
  const sel = $("customerDisplayIndex");
  sel.replaceChildren();
  if (displays.length === 0) {
    sel.add(new Option("Écran secondaire (auto)", "1"));
  } else {
    displays.forEach((d, idx) => {
      sel.add(new Option(`Écran ${idx + 1} (${d.width}×${d.height}${d.primary ? ", principal" : ""})`, String(idx)));
    });
  }
  sel.value = String(Math.min(cd.displayIndex ?? 1, Math.max(0, displays.length - 1)));
  sel.disabled = !cd.enabled;
  $("displayHint").textContent = displays.length > 1
    ? `${displays.length} écrans détectés. L’afficheur s’ouvrira en plein écran sur l’écran sélectionné.`
    : "1 seul écran détecté : l’afficheur s’ouvrira dans une fenêtre dédiée pour prévisualisation.";
}

function renderPrintingAndDevices() {
  const missing = settings.printer && !printers.some(p => p.name === settings.printer);
  const select = $("printer");
  select.replaceChildren(new Option("Toujours demander", ""));
  if (missing) select.add(new Option(settings.printer + " (indisponible)", settings.printer));
  for (const p of printers) select.add(new Option(p.label + (p.isDefault ? " (par défaut)" : ""), p.name));
  select.value = settings.printer;

  $("receiptAutoPrint").value = settings.receiptAutoPrint || "auto";

  const netP = settings.networkPrinter || { enabled: false, host: "", port: 9100, width: 80 };
  $("netPrinterEnabled").checked = !!netP.enabled;
  if (document.activeElement !== $("netPrinterHost")) $("netPrinterHost").value = netP.host || "";
  if (document.activeElement !== $("netPrinterPort")) $("netPrinterPort").value = String(netP.port || 9100);
  $("netPrinterWidth").value = String(netP.width === 58 ? 58 : 80);
  $("netPrinterHint").textContent = netP.enabled && netP.host
    ? `Active : ${netP.host}:${netP.port} (${netP.width} mm).`
    : "Indiquez une adresse IPv4 locale privée (192.168.x.x, 10.x.x.x ou 172.16-31.x.x).";

  const drawer = settings.cashDrawer || { enabled: false, autoOpenOnCash: true, pin: 0 };
  $("drawerEnabled").checked = !!drawer.enabled;
  $("drawerAutoCash").checked = !!drawer.autoOpenOnCash;
  $("drawerAutoCash").disabled = !drawer.enabled;
  $("drawerPin").value = String(drawer.pin === 1 ? 1 : 0);
  $("drawerPin").disabled = !drawer.enabled;
  $("kickDrawerBtn").disabled = !drawer.enabled;

  const sc = settings.scanner || { enabled: true, maxIntervalMs: 90, minLength: 4, azertyNormalize: true };
  $("scannerEnabled").checked = sc.enabled !== false;
  $("scannerAzerty").checked = sc.azertyNormalize !== false;
  $("scannerInterval").value = String(sc.maxIntervalMs || 90);
  $("scannerMinLen").value = String(sc.minLength || 4);

  const profile = settings.profile;
  const roll = ["58", "80"].includes(profile.paper);
  for (const key of ["paper", "copies", "margins", "color", "background"]) $(key).value = String(profile[key]);
  $("length").disabled = !roll;
  $("length").value = roll ? profile.length : "auto";
  $("confirm").disabled = !settings.printer || !!missing;
  $("confirm").checked = $("confirm").disabled || profile.confirm;
  $("printerHint").classList.toggle("error", !!missing);
  $("printerHint").textContent = missing ? "Imprimante introuvable. La boîte d’impression s’ouvrira sans les réglages de cette imprimante."
    : settings.printer ? (profile.confirm ? "Vérifiez les options dans la boîte d’impression." : "Envoi direct à cette imprimante, sans confirmation.")
    : printers.length ? "Choisissez une imprimante pour activer l’envoi direct."
    : "Aucune imprimante détectée. Vérifiez le branchement, puis actualisez.";
  $("paperHint").textContent = roll ? "La longueur fixe la limite de chaque page. Choisissez un format reconnu par le pilote."
    : "Pour un rouleau, utilisez le format du pilote ou choisissez une largeur de 58 ou 80 mm.";
  const sample = $("sample");
  sample.classList.toggle("narrow", profile.paper === "58");
  const url = new URL("test-ticket.html", location.href);
  url.searchParams.set("v", settings.version);
  url.searchParams.set("printer", settings.printer);
  if (sample.src !== url.href) sample.src = url.href;
  $("pdf").title = "PDF de démonstration · " + (roll ? profile.paper + " × " + profile.length + " mm" :
    profile.paper === "A4" ? "A4" : "80 × 250 mm") + " · sans les marges du pilote";
}

function render() {
  renderGeneralAndQoL();
  renderLabels();
  renderPrintingAndDevices();
}

async function refresh() {
  if ($("refresh").disabled) return;
  $("refreshLabels").disabled = $("refresh").disabled = true;
  try {
    printers = await api.printers();
    render();
  } catch {
    $("labelHint").textContent = $("printerHint").textContent = "Liste indisponible. Réessayez dans quelques instants.";
  } finally {
    $("refreshLabels").disabled = $("refresh").disabled = false;
  }
}

async function refreshTargets() {
  const listEl = $("targetsList");
  try {
    const list = await api.targets();
    listEl.replaceChildren();
    if (!list || list.length === 0) {
      const empty = document.createElement("small");
      empty.style.padding = "12px 0";
      empty.textContent = "Aucun appareil réseau local autorisé pour le moment (imprimante 9100 ou TPE 8888).";
      listEl.append(empty);
      return;
    }
    for (const item of list) {
      const row = document.createElement("div");
      row.className = "target-row";
      const info = document.createElement("span");
      const label = document.createElement("b");
      label.textContent = `${item.host}:${item.port}`;
      const sub = document.createElement("small");
      sub.textContent = `${item.use || "Appareil LAN"}${item.at ? " · autorisé le " + item.at.slice(0, 10) : ""}`;
      info.append(label, sub);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "Révoquer";
      btn.onclick = async () => {
        await api.forgetTarget(`${item.host}:${item.port}`);
        status(`Autorisation révoquée pour ${item.host}:${item.port}`);
        refreshTargets();
      };
      row.append(info, btn);
      listEl.append(row);
    }
  } catch {
    listEl.textContent = "Impossible de lire les appareils autorisés.";
  }
}

async function refreshSystem() {
  const box = $("sysSummary");
  try {
    const st = await api.systemStatus();
    box.replaceChildren();
    const pairs = [
      ["Version", `${st.version || "?"} (Electron ${st.electron || "?"})`],
      ["Moteur PRISM AOT", st.workerRunning ? `Actif (${st.workerBin || "prism-worker"})` : "Arrêté"],
      ["Boutique", st.shopActive ? `${st.shopName || st.shopId}${st.offline ? " (hors ligne)" : " (en direct)"}` : "Mode formation"],
      ["File hors ligne", `${st.pendingCount || 0} en attente · ${st.heldCount || 0} à vérifier`],
      ["Mises à jour", `${st.updatePhase || "?"}${st.updateVersion ? " (" + st.updateVersion + ")" : ""}`],
      ["Dernier ticket scellé", st.hasLastReceipt ? "Disponible pour réimpression" : "Aucun depuis le démarrage"],
    ];
    for (const [k, v] of pairs) {
      const cell = document.createElement("div");
      cell.className = "sys-kv";
      const b = document.createElement("b");
      b.textContent = k;
      const span = document.createElement("span");
      span.textContent = v;
      cell.append(b, span);
      box.append(cell);
    }
  } catch {
    box.textContent = "Impossible de lire l’état système.";
  }
}

async function save(key, value, focus = key) {
  if (!settings || busy) return;
  busy = true;
  document.querySelector("main").inert = true;
  status("Enregistrement…");
  try {
    Object.assign(settings, await api.save(key, value));
    status(key === "profile" && value.key === "reset" ? "Papier et rendu réinitialisés" : "Modification enregistrée");
  } catch (e) {
    status(e?.message ? "Erreur : " + e.message : "Modification impossible. Vérifiez le poste et réessayez.", true);
  } finally {
    render();
    busy = false;
    document.querySelector("main").inert = false;
    if (focus && $(focus)) $(focus).focus({ preventScroll: true });
  }
}

function shortcuts(mac) {
  const modifier = mac ? "⌘" : "Ctrl";
  $("kioskKey").textContent = modifier + " + Maj + K";
  const groups = [
    ["Caisse (fenêtre principale)", [
      ["Rechercher un article", `${modifier} + F ou /`],
      ["Article libre (montant manuel)", "F2"],
      ["Remise sur le ticket", "F4"],
      ["Encaisser le ticket", `F8 ou ${modifier} + Entrée`],
      ["Fermer une fenêtre / Retour", "Échap"],
    ]],
    ["Matériel et impression", [
      ["Réimprimer le dernier ticket", `${modifier} + Maj + R`],
      ["Ouvrir le tiroir-caisse", `${modifier} + Maj + D`],
      ["Ticket de démonstration", `${modifier} + Maj + P`],
      ["Réglages d’impression", `${modifier} + Alt + P`],
      ["Étiquettes de prix", `${modifier} + Alt + L`],
      ["Terminal de paiement (TPE)", `${modifier} + 6`],
    ]],
    ["Poste et support", [
      ["Réglages du poste", `${modifier} + ,`],
      ["Mode kiosque", `${modifier} + Maj + K`],
      ["Agrandir / Réduire / 100 %", `${modifier} + = / - / 0`],
      ["Assistance à distance", `${modifier} + Maj + S`],
      ["Aide et raccourcis", "F1"],
    ]],
  ];
  for (const [title, rows] of groups) {
    const heading = document.createElement("h2");
    heading.textContent = title;
    const section = document.createElement("section");
    for (const [label, key] of rows) {
      const row = document.createElement("div");
      row.className = "row";
      const shortcut = document.createElement("kbd");
      shortcut.textContent = key;
      row.append(label, shortcut);
      section.append(row);
    }
    $("keys").append(heading, section);
  }
}

api.onSection(show);
for (const button of document.querySelectorAll("[data-section]"))
  button.onclick = () => show(button.dataset.section);
for (const button of document.querySelectorAll("[data-device]"))
  button.onclick = () => api.configure(button.dataset.device);
for (const key of toggles) $(key).onchange = () => save(key, $(key).checked);
for (const key of ["startPage", "printer", "theme", "receiptAutoPrint"]) $(key).onchange = () => save(key, $(key).value);
$("idleLockMinutes").onchange = () => save("idleLockMinutes", Number($("idleLockMinutes").value), "idleLockMinutes");

$("audioEnabled").onchange = () => save("audio", { enabled: $("audioEnabled").checked, volume: Number($("audioVolume").value) / 100 }, "audioEnabled");
$("audioVolume").oninput = () => { $("audioVolumeLabel").textContent = $("audioVolume").value + " %"; };
$("audioVolume").onchange = () => save("audio", { enabled: $("audioEnabled").checked, volume: Number($("audioVolume").value) / 100 }, "audioVolume");

$("customerDisplayEnabled").onchange = () => save("customerDisplay", { enabled: $("customerDisplayEnabled").checked, displayIndex: Number($("customerDisplayIndex").value || 1) }, "customerDisplayEnabled");
$("customerDisplayIndex").onchange = () => save("customerDisplay", { enabled: $("customerDisplayEnabled").checked, displayIndex: Number($("customerDisplayIndex").value || 1) }, "customerDisplayIndex");

const saveNetPrinter = () => save("networkPrinter", {
  enabled: $("netPrinterEnabled").checked,
  host: $("netPrinterHost").value.trim(),
  port: Number($("netPrinterPort").value || 9100),
  width: Number($("netPrinterWidth").value || 80),
}, "saveNetPrinter");
$("netPrinterEnabled").onchange = saveNetPrinter;
$("saveNetPrinter").onclick = saveNetPrinter;
$("probeNetPrinter").onclick = async () => {
  $("probeNetPrinter").disabled = true;
  status("Test de connexion TCP en cours…");
  try {
    const r = await api.probeNetworkPrinter();
    $("netPrinterHint").classList.toggle("error", !r.ok);
    $("netPrinterHint").textContent = r.ok ? `Connexion TCP réussie (${r.host}:${r.port}).` : `Échec TCP : ${r.error || "injoignable"}`;
    status(r.ok ? "Imprimante réseau joignable" : "Imprimante réseau injoignable", !r.ok);
  } catch {
    status("Test TCP impossible", true);
  } finally {
    $("probeNetPrinter").disabled = false;
  }
};

const saveDrawer = (focus) => save("cashDrawer", {
  enabled: $("drawerEnabled").checked,
  autoOpenOnCash: $("drawerAutoCash").checked,
  pin: Number($("drawerPin").value || 0),
}, focus);
$("drawerEnabled").onchange = () => saveDrawer("drawerEnabled");
$("drawerAutoCash").onchange = () => saveDrawer("drawerAutoCash");
$("drawerPin").onchange = () => saveDrawer("drawerPin");
$("kickDrawerBtn").onclick = async () => {
  $("kickDrawerBtn").disabled = true;
  status("Envoi de l’impulsion tiroir…");
  try {
    const r = await api.kickDrawer();
    status(r.ok ? "Impulsion tiroir envoyée" : `Échec tiroir : ${r.error || "non connecté"}`, !r.ok);
  } catch {
    status("Impossible d’ouvrir le tiroir", true);
  } finally {
    $("kickDrawerBtn").disabled = false;
  }
};

const saveScanner = (focus) => save("scanner", {
  enabled: $("scannerEnabled").checked,
  azertyNormalize: $("scannerAzerty").checked,
  maxIntervalMs: Number($("scannerInterval").value || 90),
  minLength: Number($("scannerMinLen").value || 4),
}, focus);
$("scannerEnabled").onchange = () => saveScanner("scannerEnabled");
$("scannerAzerty").onchange = () => saveScanner("scannerAzerty");
$("scannerInterval").onchange = () => saveScanner("scannerInterval");
$("scannerMinLen").onchange = () => saveScanner("scannerMinLen");

$("scannerTestInput").addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") {
    ev.preventDefault();
    const raw = $("scannerTestInput").value;
    const norm = $("scannerAzerty").checked ? normalizeAzertyLocal(raw) : raw.trim();
    $("scannerTestResult").textContent = raw.trim() === norm
      ? `Code détecté : ${norm} (${norm.length} car.)`
      : `Brut : ${raw.trim()} -> Normalisé AZERTY : ${norm} (${norm.length} car.)`;
    $("scannerTestInput").value = "";
  }
});

$("minus").onclick = () => save("zoom", Math.max(0.5, settings.zoom - 0.1));
$("plus").onclick = () => save("zoom", Math.min(3, settings.zoom + 0.1));
$("zoom").onclick = () => save("zoom", 1);
$("refresh").onclick = refresh;
$("toLabels").onclick = () => show("labels");
$("refreshLabels").onclick = refresh;
$("labelPattern").onchange = renderLabels;
$("labelTest").onclick = () => labelDemo(false);
$("labelPdf").onclick = () => labelDemo(true);
for (const [id, key] of Object.entries({ labelPrinter: "printer", labelFormat: "format",
    labelConfirm: "confirm", labelMono: "mono", labelDriver: "driverPaper" })) {
  $(id).onchange = () => save("labels", { key, value: $(id).type === "checkbox" ? $(id).checked : $(id).value }, id);
}
$("toPrinting").onclick = () => show("printing");
for (const key of ["confirm", "paper", "length", "copies", "margins", "color", "background", "reset"]) {
  const change = () => {
    const raw = $(key).value;
    const value = key === "confirm" ? $(key).checked : key === "background" ? raw === "true"
      : ["copies", "length"].includes(key) ? Number(raw) : raw;
    save("profile", { name: settings.printer, key, value }, key);
  };
  if (key === "reset") $(key).onclick = change;
  else $(key).onchange = change;
}

async function demo(pdf) {
  $("test").disabled = $("pdf").disabled = true;
  status("Préparation du ticket…");
  try {
    const result = await (pdf ? api.pdf() : api.print());
    if (result.canceled || /cancel/i.test(result.error || "")) status("Opération annulée.");
    else if (result.ok) status(pdf ? "PDF enregistré." : "Ticket envoyé à l’impression.");
    else status(pdf ? "Impossible d’enregistrer le PDF." : "Aucun ticket imprimé.", true);
  } catch {
    status("Ticket indisponible. Réessayez.", true);
  } finally {
    $("test").disabled = $("pdf").disabled = false;
  }
}
$("test").onclick = () => demo(false);
$("pdf").onclick = () => demo(true);
$("reprintLast").onclick = async () => {
  $("reprintLast").disabled = true;
  status("Réimpression du dernier ticket…");
  try {
    const r = await api.reprintLast();
    status(r.ok ? "Dernier ticket envoyé à l’impression" : (r.error || "Aucun ticket scellé récent"), !r.ok);
  } finally {
    $("reprintLast").disabled = false;
  }
};

$("sysRefresh").onclick = refreshSystem;
$("sysUpdate").onclick = async () => {
  status("Recherche de mise à jour…");
  await api.checkUpdates();
  refreshSystem();
};
$("sysRestartWorker").onclick = async () => {
  $("sysRestartWorker").disabled = true;
  status("Redémarrage du moteur AOT…");
  try {
    const r = await api.restartWorker();
    status(r.ok ? "Moteur AOT redémarré" : "Redémarrage échoué", !r.ok);
    refreshSystem();
  } finally {
    $("sysRestartWorker").disabled = false;
  }
};
$("sysExportDiag").onclick = async () => {
  const r = await api.exportDiagnostics();
  if (!r?.canceled) status(r?.ok ? "Pack de diagnostic enregistré" : "Échec de l’export", !r?.ok);
};
$("sysExportCfg").onclick = async () => {
  const r = await api.exportConfig();
  if (!r?.canceled) status(r?.ok ? "Configuration du poste exportée" : "Échec de l’export", !r?.ok);
};
$("sysImportCfg").onclick = async () => {
  const r = await api.importConfig();
  if (r?.ok && r.snapshot) {
    Object.assign(settings, r.snapshot);
    render();
    status("Configuration importée et appliquée");
  } else if (!r?.canceled) {
    status(r?.error || "Fichier de configuration invalide", true);
  }
};

$("done").onclick = () => window.close();
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !busy) window.close();
});

api.read().then(data => {
  settings = data;
  $("version").textContent = "Version " + data.version;
  shortcuts(data.mac);
  render();
  status("Enregistrement automatique");
  if (!$("printing").hidden || !$("labels").hidden) refresh();
  if (!$("devices").hidden) refreshTargets();
  if (!$("system").hidden) refreshSystem();
}).catch(() => status("Impossible de lire les réglages.", true));
