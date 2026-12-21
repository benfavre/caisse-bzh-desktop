// Display amounts use the same euro-to-cent rounding and ticket discounts as the register.
import "./vendor/offline-kernel.js";
const { toCents, discountAmount } = globalThis.CaisseKernel;

export function extractCustomerDisplayState(frame, { shopName = "", theme = "light", lastSale = null, liveTotalCents = 0 } = {}) {
  const draft = frame?.checkpoint?.draft;
  const rawLines = Array.isArray(draft?.lines) ? draft.lines : [];
  const lines = rawLines.map(l => {
    const qty = Number(l?.qty ?? l?.quantity ?? 1) || 1;
    const unitCents = l?.unitCents ?? l?.priceCents ?? l?.unitPriceCents ?? toCents(l?.unit ?? 0);
    return {
      name: String(l?.name ?? l?.label ?? l?.title ?? "Article").slice(0, 80),
      qty,
      lineCents: Number(l?.totalCents ?? l?.lineTotalCents ?? Math.round(qty * unitCents)) || 0,
    };
  });
  const subtotal = lines.reduce((acc, l) => acc + l.lineCents, 0);
  const discountCents = Number(draft?.discountCents ?? (draft?.discount ? toCents(discountAmount(draft)) : 0));
  const totalCents = draft?.totalCents ?? (lines.length ? Math.max(0, subtotal - discountCents) : liveTotalCents);
  const active = lines.length > 0 || totalCents > 0;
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

// Called only for a receipt matched to the register reply. A duplicata, Z or
// refund must never trigger the cash drawer, even if its text mentions cash.
export function completedSale(doc, payload, sale) {
  if (payload?.op !== "settle" || doc?.kind !== "sale" || doc.copyNumber ||
      !sale?.ticketId || sale.ticketId !== payload.ticketId || !Number.isFinite(sale.total)) return null;
  const payments = Array.isArray(sale.payments) ? sale.payments : [];
  const labels = { cash: "Espèces", card: "Carte", cheque: "Chèque", mobile: "Mobile" };
  return {
    cash: payments.some(p => p?.method === "cash" && p.amount > 0),
    totalCents: toCents(sale.total) + toCents(sale.tip || 0),
    changeCents: payments.reduce((sum, p) => sum + toCents(p?.change || 0), 0),
    method: payments.map(p => labels[p?.method] || p?.method).filter(Boolean).join(" + "),
    at: Date.now(),
  };
}
