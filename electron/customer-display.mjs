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
