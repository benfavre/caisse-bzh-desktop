// customer-display.mjs: pure state extraction for the secondary customer-facing monitor.
export function extractCustomerDisplayState(frame, { shopName = "", theme = "light", lastSale = null } = {}) {
  const cp = frame && typeof frame === "object" ? frame.checkpoint : null;
  const draft = cp && typeof cp === "object" ? cp.draft : null;
  const rawLines = Array.isArray(draft?.lines) ? draft.lines : [];
  const lines = rawLines.slice(0, 24).map((l) => {
    const qty = Number(l?.qty ?? l?.quantity ?? 1) || 1;
    const unitCents = Number(l?.unitCents ?? l?.priceCents ?? l?.unitPriceCents ?? 0) || 0;
    const lineCents = Number(l?.totalCents ?? l?.lineTotalCents ?? Math.round(qty * unitCents)) || 0;
    return {
      name: String(l?.name ?? l?.label ?? l?.title ?? "Article").slice(0, 80),
      qty,
      lineCents,
    };
  });
  const computedTotal = lines.reduce((acc, l) => acc + l.lineCents, 0);
  const discountCents = Number(draft?.discountCents ?? 0) || 0;
  const totalCents = typeof draft?.totalCents === "number" ? draft.totalCents : Math.max(0, computedTotal - discountCents);
  const active = lines.length > 0;
  return {
    shopName: String(shopName || "caisse.bzh").slice(0, 80),
    theme: theme === "dark" ? "dark" : "light",
    mode: active ? "cart" : (lastSale && Date.now() - (lastSale.at || 0) < 12000 ? "thanks" : "idle"),
    lines,
    discountCents,
    totalCents,
    lastSale: lastSale ? {
      totalCents: Number(lastSale.totalCents || 0),
      changeCents: Number(lastSale.changeCents || 0),
      method: String(lastSale.method || ""),
    } : null,
  };
}
