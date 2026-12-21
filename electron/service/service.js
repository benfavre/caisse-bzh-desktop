(() => {
  const el = id => document.getElementById(id);
  const dialog = document.querySelector("dialog");
  let key = location.hash.slice(1) || sessionStorage.getItem("service");
  history.replaceState(null, "", "/");
  let ws, info, state, selected, pending, filter = "", expiry;
  const stages = { open: "En commande", preparing: "En préparation", ready: "Prêt", served: "Servi" };
  const labels = { open: "En préparation", preparing: "Prêt", ready: "Servi" };
  const transfers = { sending: "Transmission en cours", queued: "Dans la file de la caisse", sent: "Transmis à la caisse", review: "À vérifier sur la caisse" };
  const errors = {
    stale: "Ticket modifié sur un autre poste. Vérifiez la dernière version avant de réessayer.",
    occupied: "Table déjà occupée. Sélectionnez une autre table.",
    locked: "Cette action est réservée à la caisse principale ou le ticket est déjà transmis.",
    catalogue: "Le catalogue a changé. Vérifiez les prix sur la caisse.",
  };
  const price = cents => (cents / 100).toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
  const total = row => price(row.items.reduce((sum, i) => sum + i.qty * i.cents, 0));
  const table = row => info.tables.find(t => t.id === row.table)?.label || "Comptoir";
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
    filter = "";
    render();
    if (innerWidth <= 740) el("detail").scrollIntoView();
  }
  function edit(op, row, extra = {}) {
    if (!info || pending || ws.readyState !== WebSocket.OPEN) return;
    el("notice").textContent = "";
    pending = { request: crypto.randomUUID(), op, id: row?.id, revision: row?.revision, ...extra };
    ws.send(JSON.stringify(pending));
    render();
  }
  function render() {
    el("join").hidden = el("revoke").hidden = !info?.owner;
    const root = el("detail");
    const searching = document.activeElement?.type === "search" ? document.activeElement : null;
    const tickets = el("tickets"), tables = el("tables");
    root.replaceChildren();
    tickets.replaceChildren();
    tables.replaceChildren();
    if (!state || !info) return;
    el("shop").textContent = state.shop + (state.training ? " · Formation" : "");
    el("status").classList.toggle("warn", state.linked && !state.online);
    el("status").textContent = !state.linked ? "Démo partagée · aucune vente réelle" :
      state.online ? "Service connecté · encaissement sur la caisse principale" :
        "Service local actif · synchronisation au retour de la connexion";
    tables.append(button("+ Comptoir", () => edit("open", null, { table: "" })));
    for (const t of info.tables) {
      const current = state.tickets.find(r => r.table === t.id);
      const busy = state.occupied.includes(t.id);
      const target = button(t.label + (current ? " · n° " + current.number : busy ? " · Occupée" : ""),
        () => current ? choose(current) : edit("open", null, { table: t.id }), current ? "placed" : "");
      if (busy && !current) target.disabled = true;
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
    const editable = !row.transfer && row.stage === "open";
    const item = (product, delta) => edit("item", row, { product: product.id, delta });
    for (const i of row.items) {
      const line = node("div", "", "row");
      line.append(node("span", i.qty + " × " + i.name), node("strong", price(i.qty * i.cents)));
      if (editable) line.append(button("−", () => item(i, -1)), button("+", () => item(i, 1)));
      root.append(line);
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
        products.replaceChildren(...found.map(p => button(p.name + " · " + price(p.cents), () => item(p, 1))));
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
    if (info.owner && state.linked && !row.transfer && row.items.length)
      actions.append(button("Transmettre en caisse", () => {
        if (confirm("Transmettre ce brouillon à la caisse et verrouiller les articles ?")) edit("transfer", row);
      }));
    if (info.owner && (!row.transfer || row.transfer === "sent"))
      actions.append(button("Archiver", () => { if (confirm("Retirer ce ticket de la liste du service ?")) edit("close", row); }));
    root.append(actions);
    if (row.transfer) root.append(node("p", transfers[row.transfer]));
  }

  function connect() {
    if (!key) { el("status").textContent = "Demandez un nouveau lien à la caisse."; return; }
    ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/events");
    ws.onopen = () => ws.send(JSON.stringify({ key }));
    ws.onmessage = event => {
      const m = JSON.parse(event.data);
      if (m.type === "welcome") {
        info = m;
        key = m.key;
        sessionStorage.setItem("service", key);
        if (pending) ws.send(JSON.stringify(pending));
      } else if (m.type === "state") {
        state = m.snapshot;
        if (dialog.open && m.count > info.count) dialog.close();
        info.count = m.count;
        el("peers").textContent = m.count === 1 ? "1 appareil associé" : m.count + " appareils associés";
        render();
      } else if (m.type === "ack" && pending?.request === m.request) {
        const opened = state.tickets.find(t => t.id === m.opened);
        pending = null;
        if (opened) choose(opened);
        else render();
      } else if (m.type === "error") {
        pending = null;
        if (m.snapshot) state = m.snapshot;
        el("notice").textContent = errors[m.reason] || "Modification refusée. Vérifiez le ticket sur la caisse.";
        render();
      } else if (m.type === "invite") {
        el("route").textContent = info.localOnly ? "Test sur cet ordinateur uniquement. Configurez HTTPS pour une tablette." :
          "Scannez ce code sur un appareil de confiance. Ce lien à usage unique expire dans deux minutes.";
        dialog.querySelector("img").src = m.image;
        el("link").value = m.link;
        dialog.showModal();
        expiry = setTimeout(() => dialog.close(), 120000);
      }
    };
    ws.onclose = e => {
      info = null;
      dialog.close();
      render();
      el("status").classList.add("warn");
      el("peers").textContent = "";
      if (e.code === 4003) {
        sessionStorage.removeItem("service");
        key = null;
        el("status").textContent = "Lien expiré ou accès révoqué. Demandez un nouveau lien.";
      } else {
        el("status").textContent = "Caisse principale inaccessible · reconnexion…";
        setTimeout(connect, 1500);
      }
    };
  }
  el("join").onclick = () => ws.send(JSON.stringify({ op: "invite" }));
  el("revoke").onclick = () => {
    if (confirm("Déconnecter tous les appareils associés ?")) ws.send(JSON.stringify({ op: "revoke" }));
  };
  el("done").onclick = () => dialog.close();
  dialog.onclose = () => { clearTimeout(expiry); el("link").value = ""; dialog.querySelector("img").removeAttribute("src"); };
  el("copy").onclick = async () => {
    try { await navigator.clipboard.writeText(el("link").value); } catch { el("link").select(); }
  };
  connect();
})();
