(() => {
  const el = id => document.getElementById(id);
  const dialog = document.querySelector("dialog");
  const tablet = location.pathname === "/join/";
  const storage = tablet ? localStorage : sessionStorage;
  const slot = tablet ? "caisse.tablet" : "service";
  const invitation = location.hash.slice(1);
  let key = invitation || storage.getItem(slot);
  history.replaceState(null, "", location.pathname);
  if (tablet) {
    const link = document.createElement("link");
    link.rel = "manifest";
    link.href = "manifest.webmanifest";
    document.head.append(link);
    navigator.serviceWorker?.register("sw.js", { scope: "./" }).catch(() => {});
  }
  let ws, info, state, selected, pending, filter = "", expiry, view = "floor";
  let spatial = false, battery, retry, watchdog, lastSeen, turn = 0, route;
  if (!invitation && key) {
    try {
      const queued = JSON.parse(sessionStorage.getItem(slot + ".pending"));
      if (queued?.key === key) pending = queued.change;
    } catch { /* No pending change. */ }
  }
  function clearPairing() {
    if (storage.getItem(slot) === key) {
      storage.removeItem(slot);
      storage.removeItem(slot + ".lan");
    }
    sessionStorage.removeItem(slot + ".pending");
    key = null;
    pending = null;
    clearTimeout(retry);
  }
  function presence() {
    if (info && ws.readyState === WebSocket.OPEN)
      ws.send(JSON.stringify({ op: "presence", id: view === "floor" ? selected : null, battery }));
  }
  navigator.getBattery?.().then(b => {
    const update = () => { battery = Math.round(100 * b.level); presence(); };
    b.addEventListener("levelchange", update);
    update();
  }).catch(() => {});
  const roles = { manager: "Responsable", kitchen: "Cuisine", waiter: "Service", cashier: "Caisse" };
  const cashier = () => ["manager", "cashier"].includes(info?.role);
  const rights = {
    kitchen: "Consulte les commandes et avance leur préparation.",
    waiter: "Prend les commandes, change de table et suit la préparation.",
    cashier: "Peut aussi séparer, réunir et transmettre les tickets et traiter les commandes web.",
    manager: "Droits de caisse et archivage. Les invitations sont réservées au poste principal.",
  };
  const stages = { open: "En commande", preparing: "En préparation", ready: "Prêt", served: "Servi" };
  const labels = { open: "En préparation", preparing: "Prêt", ready: "Servi" };
  const transfers = { sending: "Transmission en cours", queued: "Dans la file de la caisse", sent: "Transmis à la caisse", review: "À vérifier sur la caisse" };
  const errors = {
    empty: "Gardez au moins un article sur la note initiale.",
    variant: "Choisissez une variante.",
    modifiers: "Vérifiez les options obligatoires.",
    capacity: "Limite atteinte. Retirez les appareils inutilisés.",
    lan: "Échec de l’activation du Wi-Fi. Vérifiez le réseau local.",
    storage: "Écriture impossible. Vérifiez le stockage de la caisse.",
    web: "Actualisez la commande web sur la caisse avant de poursuivre.",
    stale: "Ticket modifié sur un autre poste. Vérifiez la dernière version avant de réessayer.",
    occupied: "Table déjà occupée. Sélectionnez une autre table.",
    locked: "Cette action est réservée à la caisse principale ou le ticket est déjà transmis.",
    catalogue: "Le catalogue a changé. Vérifiez les prix sur la caisse.",
  };
  const price = cents => (cents / 100).toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
  const total = row => price(row.items.reduce((sum, i) => sum + i.qty * i.cents, 0));
  const table = row => info.tables.find(t => t.id === row.table)?.label || (row.takeaway ? "À emporter" : "Comptoir");
  const label = row => table(row) + " · n° " + row.number;
  function node(tag, text, cls = "") {
    const n = document.createElement(tag);
    n.textContent = text;
    n.className = cls;
    return n;
  }
  function button(text, fn, cls) {
    const b = node("button", text, cls);
    b.onclick = fn;
    b.disabled = !info || !!pending;
    return b;
  }
  function choose(row) {
    selected = row.id;
    presence();
    filter = "";
    render();
    if (innerWidth <= 740) el("detail").scrollIntoView();
  }
  function edit(op, row, extra = {}) {
    if (!info || pending || ws.readyState !== WebSocket.OPEN) return;
    el("notice").textContent = "";
    pending = { request: crypto.randomUUID(), op, id: row?.id, revision: row?.revision, ...extra };
    if (op === "open") pending.baseNumber = state.number;
    sessionStorage.setItem(slot + ".pending", JSON.stringify({ key, change: pending }));
    ws.send(JSON.stringify(pending));
    render();
  }
  function render() {
    el("manage").hidden = el("join").hidden = el("revoke").hidden = !info?.owner;
    document.querySelector("nav").hidden = !info;
    document.querySelector("main").hidden = !info || view !== "floor";
    el("kds").hidden = !info || view === "floor";
    el("kds").replaceChildren();
    el("new").replaceChildren();
    const root = el("detail");
    const searching = document.activeElement?.type === "search" ? document.activeElement : null;
    const tickets = el("tickets"), tables = el("tables");
    root.replaceChildren();
    tickets.replaceChildren();
    tables.replaceChildren();
    el("forget").hidden = !tablet || !info;
    el("approval").hidden = !info?.requests?.length;
    el("approval").replaceChildren();
    if (!state || !info) return;
    if (info.owner) for (const request of info.requests || []) {
      const title = node("strong", "Autoriser " + request.name + " ?");
      const role = node("select", "");
      for (const [id, label] of Object.entries(roles)) role.add(new Option(label, id));
      role.value = request.role;
      const decide = allow => ws.send(JSON.stringify({ op: "approve", id: request.id, role: role.value, allow }));
      el("approval").append(title, role, button("Autoriser", () => decide(true), "primary"),
        button("Refuser", () => decide(false)));
    }
    el("shop").textContent = state.shop + (state.training ? " · Formation" : "");
    el("status").classList.toggle("warn", state.linked && !state.online);
    el("status").textContent = !state.linked ? "Démo partagée · aucune vente réelle" :
      state.online ? "Service connecté · encaissement sur la caisse principale" :
        "Service local actif · synchronisation au retour de la connexion";
    if (state.host) el("status").textContent += " · Hôte " + state.host + " · Majorité active";
    if (info.owner) showDevices();
    el("floor").hidden = info.role === "kitchen";
    for (const id of ["floor", "kitchen", "online"]) el(id).classList.toggle("selected", id === view);
    el("online").textContent = "Commandes web · " + state.web.length;
    const queued = Math.max(state.drafts || 0, state.tickets.filter(t => t.transfer === "queued" || t.transfer === "sending").length);
    const review = state.tickets.filter(t => t.transfer === "review").length;
    el("sync").textContent = [info.name, roles[info.role], info.route || route, new Date().toLocaleTimeString("fr-FR"),
      (queued + state.webWaiting + (state.sales || 0)) + " en attente", review ? review + " à vérifier" : "",
      state.prints ? state.prints + " impression(s)" + (state.checkPrinter ? " à vérifier" : " en file") : ""].filter(Boolean).join(" · ");
    if (view !== "floor") return kitchen();
    el("new").append(button("+ Comptoir", () => edit("open", null, { table: "" })),
      button("+ À emporter", () => edit("open", null, { table: "", takeaway: true })));
    el("layout").hidden = !info.floor;
    el("layout").textContent = spatial ? "Grille" : "Plan";
    tables.classList.toggle("spatial", !!(info.floor && spatial));
    const scale = info.floor && spatial ? Math.max(...info.tables.map(t => Math.max(108 / t.w, 80 / t.h))) : 0;
    tables.style.width = scale ? Math.min(8000, Math.ceil(info.floor.width * scale)) + "px" : "";
    tables.style.height = scale ? Math.min(8000, Math.ceil(info.floor.height * scale)) + "px" : "";
    for (const t of info.tables) {
      const current = state.tickets.find(r => r.table === t.id);
      const busy = state.occupied.includes(t.id);
      const target = button(t.label + (current ? " · n° " + current.number : busy ? " · Occupée" : ""),
        () => current ? choose(current) : edit("open", null, { table: t.id }), current ? "placed" : "");
      if (busy && !current) target.disabled = true;
      if (current) target.classList.add(current.stage);
      if (t.seats || current) target.append(node("small", current ? stages[current.stage] : t.seats + " places"));
      if (scale) {
        target.style.left = Math.max(0, t.x * scale) + "px";
        target.style.top = Math.max(0, t.y * scale) + "px";
        target.style.width = t.w * scale + "px";
        target.style.height = t.h * scale + "px";
      }
      tables.append(target);
    }
    for (const t of state.tickets) {
      const caption = [label(t), stages[t.stage], total(t), transfers[t.transfer]].filter(Boolean).join("  ·  ");
      tickets.append(button(caption, () => choose(t), (t.id === selected ? "selected " : "") + t.stage));
    }
    if (!state.tickets.length) tickets.append(node("p", "Sélectionnez une table ou ouvrez un ticket au comptoir."));
    const row = state.tickets.find(t => t.id === selected);
    if (!row) {
      root.append(node("h2", "Détail du ticket"), node("p", "Sélectionnez un ticket pour le compléter ou suivre sa préparation."));
      return;
    }
    root.append(node("h2", label(row) + " · " + stages[row.stage]));
    const staff = (state.editing || []).filter(p => p.id === row.id).map(p => p.name);
    if (staff.length) root.append(node("p", "Sur ce ticket · " + staff.join(", "), "staff"));
    const editable = !row.transfer && row.stage === "open";
    const item = (product, delta) => edit("item", row, { product: product.id, lineId: product.lineId, delta });
    for (const i of row.items) {
      const line = node("div", "", "row");
      line.append(node("span", i.qty + " × " + i.name), node("strong", price(i.qty * i.cents)));
      if (editable) line.append(button("−", () => item(i, -1)), button("+", () => item(i, 1)));
      if (editable) line.append(button("Note", () => modal(i.name, d => {
        const note = noteField(i.note);
        d.append(note, button("Enregistrer", () => {
          d.close();
          edit("note", row, { lineId: i.lineId, note: note.value });
        }, "primary"));
      })));
      if (cashier() && !row.transfer && (row.items.length > 1 || i.qty > 1))
        line.append(button("Séparer", () => split(row, i)));
      root.append(line);
      if (i.note) root.append(node("p", i.note, "note"));
    }
    root.append(node("p", "Total indicatif · " + total(row), "total"));
    if (editable) {
      const search = node("input", "");
      search.type = "search";
      search.placeholder = "Rechercher un article";
      search.value = filter;
      const products = node("div", "", "products");
      search.oninput = () => {
        filter = search.value;
        const found = info.menu.filter(p => p.name.toLowerCase().includes(filter.toLowerCase())).slice(0, 30);
        products.replaceChildren(...found.map(p => button(p.name + " · " + price(p.cents), () => productDialog(row, p))));
      };
      search.oninput();
      root.append(search, products);
      if (searching) {
        search.focus({ preventScroll: true });
        search.setSelectionRange(searching.selectionStart, searching.selectionEnd);
      }
    }
    if (!row.transfer && info.tables.length) {
      const select = node("select", "");
      select.setAttribute("aria-label", "Déplacer le ticket");
      for (const t of [{ id: "", label: "Comptoir" }, ...info.tables]) {
        const option = new Option(t.label, t.id, false, t.id === row.table);
        option.disabled = t.id && (state.occupied.includes(t.id) || state.tickets.some(r => r !== row && r.table === t.id));
        select.add(option);
      }
      select.disabled = !!pending;
      select.onchange = () => edit("move", row, { table: select.value });
      root.append(select);
    }
    const actions = node("div", "", "actions");
    if (row.items.length && labels[row.stage]) actions.append(button(labels[row.stage], () => edit("advance", row), "primary"));
    if (cashier() && !row.transfer && state.tickets.some(t => t !== row && !t.transfer && t.stage === row.stage))
      actions.append(button("Réunir", () => merge(row)));
    if (cashier() && state.linked && !row.transfer && row.items.length)
      actions.append(button("Transmettre en caisse", () => {
        if (confirm("Transmettre ce brouillon à la caisse et verrouiller les articles ?")) edit("transfer", row);
      }));
    if (info.role === "manager" && (!row.transfer || row.transfer === "sent"))
      actions.append(button("Archiver", () => { if (confirm("Retirer ce ticket de la liste du service ?")) edit("close", row); }));
    root.append(actions);
    if (row.transfer) root.append(node("p", transfers[row.transfer]));
  }

  function modal(title, build) {
    const d = el("edit");
    d.replaceChildren(node("h2", title));
    build(d);
    d.append(button("Annuler", () => d.close()));
    d.showModal();
  }
  function split(row, line) {
    modal("Séparer sur une nouvelle note", d => {
      const qty = node("select", "");
      for (let n = 1; n <= line.qty - (row.items.length === 1 ? 1 : 0); n++)
        qty.add(new Option(n + " × " + line.name, n));
      d.append(qty, button("Séparer", () => {
        d.close();
        edit("split", row, { lineId: line.lineId, qty: Number(qty.value) });
      }, "primary"));
    });
  }
  function merge(row) {
    modal("Réunir sur " + label(row), d => {
      for (const other of state.tickets) if (other !== row && other.stage === row.stage && !other.transfer)
        d.append(button(label(other) + " · " + total(other), () => {
          d.close();
          edit("merge", row, { other: other.id, otherRevision: other.revision });
        }));
    });
  }
  function productDialog(row, p) {
    if (!p.variants.length && !p.groups.length) return edit("item", row, { product: p.id, delta: 1 });
    modal(p.name, d => {
      const variants = node("select", "");
      for (const v of p.variants) variants.add(new Option(v.name + " · " + price(v.cents), v.id));
      if (p.variants.length) d.append(variants);
      p.groups.forEach((g, index) => {
        d.append(node("h3", g.name + (g.required ? " *" : "")));
        for (const o of g.options) {
          const label = node("label", "");
          const input = node("input", "");
          input.type = g.multi && !g.required ? "checkbox" : "radio";
          input.name = "option" + index;
          input.value = o.id;
          label.append(input, document.createTextNode(o.name + (o.cents ? " · +" + price(o.cents) : "")));
          d.append(label);
        }
      });
      const note = noteField();
      d.append(note, button("Ajouter", () => {
        const mods = [...d.querySelectorAll("input:checked")].map(n => n.value);
        d.close();
        edit("item", row, { product: p.id, delta: 1, mods, note: note.value, variantId: variants.value || undefined });
      }, "primary"));
    });
  }
  function noteField(value = "") {
    const input = node("input", "");
    input.placeholder = "Instructions pour la cuisine";
    input.maxLength = 140;
    input.value = value;
    return input;
  }
  function kitchen() {
    const root = el("kds");
    function card(title, stage, items, next, advance, since) {
      const box = node("section", "", stage);
      box.append(node("small", stages[stage] || "Reçue"), node("h2", title));
      if (since) {
        const clock = node("strong", "", "timer");
        clock.dataset.since = since;
        box.append(clock);
      }
      const courses = { starter: "Entrées", main: "Plats", dessert: "Desserts", drink: "Boissons", drinks: "Boissons" };
      let previous;
      for (const i of [...items].sort((a, b) => courseRank(a) - courseRank(b))) {
        if (i.course && i.course !== previous) box.append(node("h3", courses[i.course] || i.course));
        previous = i.course;
        box.append(node("p", i.qty + " × " + i.name));
        if (i.note) box.append(node("p", i.note, "note"));
      }
      if (next) box.append(button(next, advance, "primary"));
      root.append(box);
    }
    if (view === "kitchen") for (const t of state.tickets) {
      if (!t.items.length || t.stage === "served") continue;
      card(label(t), t.stage, t.items, labels[t.stage], () => edit("advance", t), t.preparingAt || t.openedAt);
    }
    for (const t of state.web) {
      const action = t.next === "collected" ? "Retirée" : stages[t.next];
      card("Web n° " + t.number + (t.pickup ? " · Retrait" : ""), t.stage, t.items,
        cashier() && state.online && action, () => {
          if (confirm("Confirmer cette étape auprès de la boutique en ligne ?")) edit("web", t);
        });
    }
    clocks();
    if (!root.childElementCount) root.append(node("p", "Aucune commande en cours."));
  }
  function courseRank(item) {
    return ({ drink: 0, drinks: 0, starter: 1, main: 2, dessert: 3 })[item.course] ?? 4;
  }
  function clocks() {
    for (const timer of document.querySelectorAll(".timer")) {
      const elapsed = Math.max(0, Math.floor((Date.now() - Number(timer.dataset.since)) / 1000));
      const late = elapsed >= 900 && !timer.parentElement.classList.contains("ready");
      timer.parentElement.classList.toggle("late", late);
      timer.textContent = (late ? "En retard · " : "") + Math.floor(elapsed / 60) + " min " + String(elapsed % 60).padStart(2, "0") + " s";
    }
  }
  setInterval(clocks, 1000);
  function invite(wifi) {
    el("devices").close();
    ws.send(JSON.stringify({ op: "invite", role: el("role").value, name: el("name").value, wifi, tablet: !wifi || (!info.lan && !info.localOnly) }));
    el("role").value = "waiter";
    el("name").value = "";
    el("role").onchange();
  }
  function showDevices() {
    el("network").textContent = info.lan ? "Wi-Fi actif · " + info.lan.host + " · " + info.lan.fingerprint :
      info.adapters?.length ? "Choisissez le réseau privé du commerce." : "Aucune interface Wi-Fi ou Ethernet privée détectée.";
    el("adapters").replaceChildren();
    if (!info.lan) for (const nic of info.adapters || []) {
      el("adapters").append(button("Activer · " + nic.name + " · " + nic.host, () => {
        ws.send(JSON.stringify({ op: "lan", host: nic.host }));
      }));
    }
    el("web-link").hidden = info.localOnly;
    el("relay").textContent = info.localOnly ? "Accès tablette HTTPS non configuré." :
      state.relayReady ? "Relais tablette connecté" : info.relay ? "Relais tablette indisponible" : "Accès tablette par HTTPS";
    el("web-link").disabled = !!info.relay && !state.relayReady;
    el("members").replaceChildren();
    for (const m of info.devices) {
      const entry = node("div", "", "row");
      entry.append(node("span", [m.name, roles[m.role], m.connected ? "En ligne" : "Hors ligne", Number.isInteger(m.battery) ? m.battery + " %" : "Batterie inconnue",
        new Date(m.lastSync).toLocaleTimeString("fr-FR")].join(" · ")),
        button("Retirer", () => ws.send(JSON.stringify({ op: "revoke", id: m.id }))));
      el("members").append(entry);
    }
    if (!info.devices.length) el("members").append(node("p", "Aucun appareil associé."));
  }

  let invitationUsed = !!invitation;
  function connect() {
    el("pairing").hidden = !tablet || !!key;
    if (!key) { el("status").textContent = "Demandez un nouveau lien à la caisse."; return; }
    let local = [];
    if (tablet && !invitationUsed) {
      try {
        local = JSON.parse(storage.getItem(slot + ".lan") || "[]")
          .filter(value => { const url = new URL(value); return url.protocol === "https:" && url.origin === value; });
      } catch { local = []; }
    }
    const choices = navigator.onLine ? [location.origin, ...local] : [...local, location.origin];
    const target = choices[turn++ % choices.length];
    const direct = target !== location.origin;
    route = tablet ? (direct ? "Wi-Fi" : "Web") : location.protocol === "https:" ? "Web" : "Local";
    ws = new WebSocket(target.replace(/^http/, "ws") + (tablet && !direct ? "/join/events" : "/events"));
    let approving = false;
    lastSeen = Date.now();
    watchdog = setInterval(() => {
      if (Date.now() - lastSeen > (info ? 18000 : approving ? 130000 : 8500)) ws.close();
      else if (info && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op: "ping" }));
    }, 4000);
    ws.onopen = () => ws.send(JSON.stringify({ key }));
    ws.onmessage = event => {
      lastSeen = Date.now();
      const m = JSON.parse(event.data);
      if (m.type === "waiting") {
        el("status").textContent = "En attente de l’accord de la caisse · " + m.name;
        approving = true;
        return;
      }
      if (m.type === "welcome") {
        info = m;
        if (info.role === "kitchen") view = "kitchen";
        key = m.key;
        invitationUsed = false;
        storage.setItem(slot, key);
        if (tablet) {
          storage.setItem(slot + ".lan", JSON.stringify(m.tabletRoutes || []));
          turn = direct ? 0 : 1;
        }
        presence();
        if (pending) ws.send(JSON.stringify(pending));
      } else if (m.type === "state") {
        state = m.snapshot;
        if (dialog.open && m.count > info.count) dialog.close();
        info.count = m.count;
        info.devices = m.devices || [];
        info.requests = m.requests || [];
        if (info.requests.length) {
          dialog.close();
          el("devices").close();
        }
        info.lan = m.lan;
        el("peers").textContent = m.count === 1 ? "1 appareil associé" : m.count + " appareils associés";
        render();
      } else if (m.type === "ack" && pending?.request === m.request) {
        const opened = state.tickets.find(t => t.id === m.opened);
        pending = null;
        sessionStorage.removeItem(slot + ".pending");
        if (opened) choose(opened);
        else render();
      } else if (m.type === "error") {
        pending = null;
        sessionStorage.removeItem(slot + ".pending");
        if (m.snapshot) state = m.snapshot;
        el("notice").textContent = errors[m.reason] || "Modification refusée. Vérifiez le ticket sur la caisse.";
        render();
      } else if (m.type === "invite") {
        el("wifi-code").textContent = m.code ? "Empreinte " + m.fingerprint + " · Code " + m.code : "";
        el("route").textContent = m.code ? "Sur l’autre poste, choisissez Rejoindre un service, puis scannez ce QR. Validité 2 min." : info.localOnly ? "Test sur cet ordinateur uniquement. Configurez HTTPS pour une tablette." :
          "Scannez ce code sur un appareil de confiance. Ce lien à usage unique expire dans deux minutes.";
        dialog.querySelector("img").src = m.image;
        el("link").value = m.link;
        dialog.showModal();
        expiry = setTimeout(() => dialog.close(), 120000);
      }
    };
    ws.onclose = e => {
      clearInterval(watchdog);
      info = state = null;
      for (const d of document.querySelectorAll("dialog")) d.close();
      el("shop").textContent = "Service partagé";
      el("members").replaceChildren();
      el("edit").replaceChildren();
      render();
      el("status").classList.add("warn");
      el("peers").textContent = "";
      el("sync").textContent = "";
      if (e.code === 4001) {
        el("status").textContent = "Cette association est ouverte dans une autre fenêtre.";
      } else if (!key || e.code === 4003) {
        clearPairing();
        el("pairing").hidden = !tablet;
        el("status").textContent = "Lien expiré ou accès révoqué. Demandez un nouveau lien.";
      } else {
        el("status").textContent = "Hors ligne · recherche d’une caisse…" + (pending ? " · 1 modification en attente" : "");
        retry = setTimeout(connect, 1500);
      }
    };
  }
  el("enter").onclick = () => {
    try {
      const url = new URL(el("url").value.trim());
      if (url.origin !== location.origin || url.pathname !== "/join/" || !/^#[\w-]{43}$/.test(url.hash)) throw Error();
      key = url.hash.slice(1);
      invitationUsed = true;
      el("url").value = "";
      connect();
    } catch { el("notice").textContent = "Vérifiez votre lien d’association."; }
  };
  el("forget").onclick = () => {
    if (confirm("Oublier cette association sur la tablette ?")) {
      clearPairing();
      ws.close();
    }
  };
  el("join").onclick = () => invite(true);
  el("layout").onclick = () => { spatial = !spatial; render(); };
  el("manage").onclick = () => { showDevices(); el("devices").showModal(); };
  el("cancel").onclick = () => el("devices").close();
  el("issue").onclick = () => invite(true);
  el("web-link").onclick = () => invite(false);
  el("role").onchange = () => { el("rights").textContent = rights[el("role").value]; };
  el("role").onchange();
  for (const id of ["floor", "kitchen", "online"]) el(id).onclick = () => { view = id; presence(); render(); };
  el("revoke").onclick = () => {
    if (confirm("Déconnecter tous les appareils associés ?")) ws.send(JSON.stringify({ op: "revoke" }));
  };
  el("done").onclick = () => dialog.close();
  dialog.onclose = () => { clearTimeout(expiry); el("wifi-code").textContent = ""; el("link").value = ""; dialog.querySelector("img").removeAttribute("src"); };
  el("copy").onclick = async () => {
    try { await navigator.clipboard.writeText(el("link").value); } catch { el("link").select(); }
  };
  connect();
})();
