const $ = (id) => document.getElementById(id);
const eur = (cents) => (Number(cents || 0) / 100).toLocaleString("fr-FR", { style: "currency", currency: "EUR" });

function render(state) {
  if (!state) return;
  document.body.classList.toggle("dark", state.theme === "dark");
  $("shop").textContent = state.shopName || "caisse.bzh";
  $("idleTitle").textContent = state.shopName || "Bienvenue";

  const isCart = state.mode === "cart" && Array.isArray(state.lines);
  const isThanks = state.mode === "thanks" && state.lastSale;
  $("idle").classList.toggle("hidden", isCart || isThanks);
  $("thanks").classList.toggle("hidden", !isThanks);
  $("lines").classList.toggle("hidden", !isCart);
  $("footer").classList.toggle("hidden", !isCart);

  if (isCart) {
    const box = $("lines");
    box.replaceChildren();
    if (!state.lines.length) box.textContent = "Votre achat";
    for (const l of state.lines) {
      const row = document.createElement("div");
      row.className = "line";
      const q = document.createElement("span");
      q.className = "qty";
      q.textContent = `${l.qty}×`;
      const n = document.createElement("span");
      n.textContent = l.name;
      const p = document.createElement("span");
      p.className = "price";
      p.textContent = eur(l.lineCents);
      row.append(q, n, p);
      box.append(row);
    }
    box.scrollTop = box.scrollHeight;
    $("total").textContent = eur(state.totalCents);
  } else if (isThanks) {
    $("thanksTotal").textContent = `Total réglé : ${eur(state.lastSale.totalCents)}`;
    const ch = $("thanksChange");
    if (state.lastSale.changeCents > 0) {
      ch.textContent = `Monnaie à rendre : ${eur(state.lastSale.changeCents)}`;
      ch.classList.remove("hidden");
    } else {
      ch.classList.add("hidden");
    }
  }
}

window.customerDisplay?.onUpdate(render);
