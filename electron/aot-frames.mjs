// aot-frames.mjs — PRISM compact wire-frame decoder (JS port of FrameEngine,
// StyleFrames, and RowFrames). Restores append-only style tables, 8-slot
// keep-block-1 menu subtrees, and compact-text-1 virtual list deltas.

function deepSame(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepSame(a[i], b[i])) return false;
    return true;
  }
  const ak = Object.keys(a), bk = Object.keys(b);
  if (ak.length !== bk.length) return false;
  for (const k of ak) if (!Object.prototype.hasOwnProperty.call(b, k) || !deepSame(a[k], b[k])) return false;
  return true;
}

export class FrameDecoder {
  constructor() {
    this.reset();
  }

  reset() {
    this.styles = [];
    this.styleBudget = 262144;
    this.blockRing = [];
    this.pathRing = [];
    this.blockActive = -1;
    this.previousRows = [];
  }

  decode(model) {
    if (!model || typeof model !== "object" || !Array.isArray(model.tree)) {
      throw new Error("Invalid PRISM frame");
    }
    this.#restoreStyles(model);
    this.#restoreBlock(model);
    this.#restoreRows(model);
    return model;
  }

  #restoreStyles(model) {
    if (!Array.isArray(model.__prismStyles)) return;
    const batch = model.__prismStyles;
    const base = this.styles.length;
    let budget = this.styleBudget;
    if (!Number.isInteger(batch[0]) || batch[0] !== base || batch.length - 1 > 1024 - base) {
      throw new Error("Stale style table");
    }
    try {
      for (let i = 1; i < batch.length; i++) {
        const style = batch[i];
        if (!style || typeof style !== "object" || Array.isArray(style)) throw new Error("Invalid style entry");
        for (const [k, v] of Object.entries(style)) {
          if (typeof v !== "string") throw new Error("Invalid style value");
          budget -= k.length + v.length + 5;
        }
        if (budget < 0) throw new Error("Style table too large");
        this.styles.push(style);
      }
      this.#visitStyles(model.tree, 0);
      this.styleBudget = budget;
      delete model.__prismStyles;
    } catch (err) {
      this.styles.length = base;
      throw err;
    }
  }

  #visitStyles(node, depth) {
    if (depth > 56) throw new Error("Style depth exceeded");
    if (!Array.isArray(node)) return;
    const style = node[4];
    if (typeof style === "number" && Number.isInteger(style)) {
      if (style < 0 || style >= this.styles.length) throw new Error("Unknown style reference");
      node[4] = this.styles[style];
    } else if (style !== undefined && (typeof style !== "object" || style === null)) {
      throw new Error("Invalid style reference");
    }
    if (node[5] === "compact-text-1") return;
    const kids = node[2];
    if (!Array.isArray(kids)) return;
    for (let i = 0; i < kids.length; i++) {
      if (Array.isArray(kids[i])) this.#visitStyles(kids[i], depth + 1);
    }
  }

  #restoreBlock(model) {
    const pageActive = Number.isInteger(model.active) ? model.active : 0;
    if (pageActive !== this.blockActive) {
      this.blockRing.length = 0;
      this.pathRing.length = 0;
      this.blockActive = pageActive;
    }
    const blockPath = model.__prismBlock;
    if (!Array.isArray(blockPath)) return;
    delete model.__prismBlock;
    if (blockPath.length === 0 || blockPath.length > 56) throw new Error("Block path limit");
    let block = model.tree;
    for (let i = 0; i < blockPath.length; i++) {
      block = block[2][blockPath[i]];
      if (!Array.isArray(block)) throw new Error("Invalid block path");
    }
    if (block[1]?.["data-prism-region"] !== "menu") throw new Error("Unexpected block");
    if (block[5] === "keep-block-1") {
      const slot = block.length > 6 ? Number(block[6]) : 0;
      if (
        !Number.isInteger(slot) ||
        slot < 0 ||
        slot >= this.blockRing.length ||
        !deepSame(blockPath, this.pathRing[slot]) ||
        block[2].length !== 0
      ) {
        throw new Error("Stale block reference");
      }
      const restored = this.blockRing[slot];
      block[2] = restored;
      block.length = Math.min(block.length, 5);
      if (slot > 0) {
        this.blockRing.splice(slot, 1);
        const rp = this.pathRing.splice(slot, 1)[0];
        this.blockRing.unshift(restored);
        this.pathRing.unshift(rp);
      }
    } else {
      this.blockRing.unshift(block[2]);
      this.pathRing.unshift(blockPath);
      if (this.blockRing.length > 8) {
        this.blockRing.length = 8;
        this.pathRing.length = 8;
      }
    }
  }

  #restoreRows(model) {
    const count = Number.isInteger(model.__prismTables) ? model.__prismTables : 0;
    if (count === 0) {
      this.previousRows = [];
      return;
    }
    delete model.__prismTables;
    const next = [];
    this.#visitRows(model.tree, next, 0);
    if (next.length !== count) throw new Error("List count mismatch");
    this.previousRows = next;
  }

  #visitRows(node, next, depth) {
    if (depth > 56) throw new Error("List tree limit");
    if (!Array.isArray(node)) return;
    let kids = node[2];
    if (!Array.isArray(kids)) return;
    if (node[5] === "compact-text-1") {
      if (node.length > 6 && Array.isArray(node[6])) {
        if (next.length >= this.previousRows.length) throw new Error("Missing list reference");
        const old = this.previousRows[next.length];
        const [left, right] = node[6];
        if (left < 0 || right < 0 || left > old.length || right > old.length - left) {
          throw new Error("Invalid list splice");
        }
        if (left + right === old.length && kids.length === 0) {
          kids = old;
        } else {
          kids = [...old.slice(0, left), ...kids, ...old.slice(old.length - right)];
        }
        node[2] = kids;
        node.length = 6;
      }
      next.push(kids);
      return;
    }
    for (let i = 0; i < kids.length; i++) {
      if (Array.isArray(kids[i])) this.#visitRows(kids[i], next, depth + 1);
    }
  }
}
