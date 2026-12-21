// The register seals the content. Format its blocks for an explicitly selected
// ESC/POS network printer without reconstructing any amount or tax line.
import iconv from "iconv-lite";

function printable(value) {
  const clean = String(value ?? "").normalize("NFC").replace(/[\x00-\x1f\x7f-\x9f]/g, " ")
    .replace(/[\u00a0\u202f]/g, " ").replace(/−/g, "-").replace(/[’‘]/g, "'");
  // Wrap after encoding, so one character always occupies one printer cell.
  return iconv.encode(clean, "cp858").toString("latin1").replace(/[\x00-\x1f\x7f]/g, " ");
}

export function thermalReceipt(doc, width) {
  if (doc?.version !== 1 || !doc.id || !doc.shopId || !doc.source?.hash ||
      !Array.isArray(doc.blocks) || !doc.blocks.length) throw Error("Ticket scellé incomplet");
  const columns = width === 58 ? 32 : 48;
  let output = "\x1b@\x1bt\x13"; // Initialize, select PC858 (Western Europe + euro).
  for (const block of doc.blocks) {
    if (block.style === "rule") {
      output += "-".repeat(columns) + "\n";
      continue;
    }
    const right = printable(block.right);
    let text = printable(block.text);
    if (block.style === "title") output += "\x1bE\x01";
    while (text.length > columns) {
      const split = text.lastIndexOf(" ", columns);
      const end = split > 0 ? split : columns;
      output += text.slice(0, end) + "\n";
      text = text.slice(end).trimStart();
    }
    if (right) {
      if (text && text.length + 1 + right.length > columns) {
        output += text + "\n";
        text = "";
      }
      text += right.padStart(columns - text.length);
    } else if (block.align === "center") {
      text = " ".repeat(Math.floor((columns - text.length) / 2)) + text;
    }
    output += text + "\n";
    if (block.style === "title") output += "\x1bE\x00";
  }
  return Buffer.from(output + "\n\n\n\x1dV\x00", "latin1").toString("base64");
}
