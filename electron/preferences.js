const $ = id => document.getElementById(id);
const api = window.preferences;
const toggles = ["keepAwake", "notifications", "autostart", "kiosk"];
let settings;
let printers = [];
let busy = false;

function status(text, error = false) {
  $("status").textContent = text;
  $("status").classList.toggle("error", error);
}

function show(section) {
  for (const article of document.querySelectorAll("article")) article.hidden = article.id !== section;
  for (const button of document.querySelectorAll("[data-section]")) {
    if (button.dataset.section === section) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  if (["printing", "labels"].includes(section) && settings) refresh();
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

function render() {
  renderLabels();
  for (const key of toggles) $(key).checked = settings[key];
  $("startPage").value = settings.startPage;
  $("zoom").textContent = Math.round(settings.zoom * 100) + " %";
  $("plus").disabled = settings.zoom >= 3;
  $("minus").disabled = settings.zoom <= 0.5;
  $("autostart").disabled = !settings.autostartSupported;
  $("startupHint").textContent = settings.autostartSupported ? "" : "Indisponible dans cette version de l’application.";
  const missing = settings.printer && !printers.some(p => p.name === settings.printer);
  const select = $("printer");
  select.replaceChildren(new Option("Toujours demander", ""));
  if (missing) select.add(new Option(settings.printer + " (indisponible)", settings.printer));
  for (const p of printers) select.add(new Option(p.label + (p.isDefault ? " (par défaut)" : ""), p.name));
  select.value = settings.printer;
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

async function save(key, value, focus = key) {
  if (!settings || busy) return;
  busy = true;
  document.querySelector("main").inert = true;
  status("Enregistrement…");
  try {
    Object.assign(settings, await api.save(key, value));
    status(key === "profile" && value.key === "reset" ? "Papier et rendu réinitialisés" : "Modification enregistrée");
  } catch {
    status("Modification impossible. Vérifiez le poste et réessayez.", true);
  } finally {
    render();
    busy = false;
    document.querySelector("main").inert = false;
    $(focus).focus({ preventScroll: true });
  }
}

function shortcuts(mac) {
  const modifier = mac ? "⌘" : "Ctrl";
  $("kioskKey").textContent = modifier + " + Maj + K";
  const groups = [
    ["Navigation", [["Caisse", "1"], ["Cuisine", "2"], ["Tableau de bord", "3"], ["Journal fiscal", "4"], ["Contrôle des billets", "5"]]],
    ["Périphériques", [["Réglages d’impression", "Alt + P"], ["Étiquettes de prix", "Alt + L"], ["Terminal Caisse-AP", "6"], ["Imprimantes et ESC/POS", "Maj + I"], ["Ticket de démonstration", "Maj + P"]]],
    ["Poste", [["Réglages du poste", ","], ["Mode kiosque", "Maj + K"], ["Zoom à 100 %", "0"]]],
  ];
  for (const [title, rows] of groups) {
    const heading = document.createElement("h2");
    heading.textContent = title;
    const section = document.createElement("section");
    for (const [label, key] of rows) {
      const row = document.createElement("div");
      row.className = "row";
      const shortcut = document.createElement("kbd");
      shortcut.textContent = modifier + " + " + key;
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
for (const key of ["startPage", "printer"]) $(key).onchange = () => save(key, $(key).value);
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
}).catch(() => status("Impossible de lire les réglages.", true));
