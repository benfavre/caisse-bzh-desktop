// The server seals and formats all amounts and legal text. Never reconstruct
// totals, or execute arbitrary HTML returned by a relay or stored in a cache.
const escape = text => String(text ?? "").replace(/[&<>"']/g, c =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export function matchesReceipt(doc, reply, payload, shop) {
  if (doc?.version !== 1 || doc.shopId !== shop || !doc.source?.hash || !(doc.source.seq > 0)) return false;
  const source = reply.sale || reply.refund;
  if (doc.provisional || reply.offline) return !!(doc.provisional && reply.offline &&
    source?.ticketId === payload.ticketId && source?.offline?.localHash === doc.source.hash &&
    source.offline.localSeq === doc.source.seq && source.provisional?.no === source.offline.provNo);
  if (source && (source.hash !== doc.source.hash || source.seq !== doc.source.seq)) return false;
  if (!source && payload.sourceHash && payload.sourceHash !== doc.source.hash) return false;
  if (!source && payload.sourceSeq && payload.sourceSeq !== doc.source.seq) return false;
  return true;
}

export function receiptHtml(doc) {
  if (doc?.version !== 1 || !doc.id || !doc.shopId || !doc.source?.hash || !doc.blocks?.length)
    throw new Error("Ticket scellé incomplet");
  const content = doc.blocks.map(block => {
    if (block.style === "rule") return "<hr>";
    const variant = block.style === "title" ? "title" : block.style === "small" ? "small" : "";
    const align = block.align === "center" ? " center" : "";
    const right = block.right == null ? "" : '<span class="amount">' + escape(block.right) + '</span>';
    return '<div class="row ' + variant + align + '"><span>' + escape(block.text) + '</span>' + right + '</div>';
  }).join("");
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
    <style>
      @page { margin: 3mm }
      body { margin: 0 auto; max-width: 72mm; font: 11px/1.35 monospace; color: black }
      .row { display: flex; justify-content: space-between; gap: 1mm; overflow-wrap: anywhere; break-inside: avoid }
      .amount { white-space: nowrap }
      .center { justify-content: center; text-align: center }
      .title { font-weight: bold; font-size: 13px }
      .small { font-size: 10px }
      hr { border: 0; border-top: 1px dashed black }
    </style></head><body>${content}</body></html>`;
}

export function printOutcome(result) {
  if (result?.ok) return "queued";
  return result?.sent === false ? "fallback" : "uncertain";
}
