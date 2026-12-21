// Expose only the public menu fields. Never accept a price from a station.
const clip = s => String(s || "").slice(0, 100);
const cents = v => Math.round(v * 100);
const validPrice = n => Number.isFinite(n) && n >= 0 && n <= 999999;
export function catalogue(establishment) {
  return establishment.menu.filter(p => p?.id && !p.disabled && !p.hidden && validPrice(p.price)).map(p => ({
    id: p.id, name: clip(p.name), course: clip(establishment.categories?.find(c => c.id === p.catId)?.course || p.course || "main"), cents: cents(p.price),
    variants: (p.variants || []).map(v => ({
      id: v.id, name: clip(v.name), cents: validPrice(v.price ?? p.price) ? cents(v.price ?? p.price) : null,
    })),
    groups: (p.mods || []).map(g => ({
      name: clip(g.name), required: !!g.required, multi: !!g.multi,
      options: g.options.map(o => ({ id: o.id, name: clip(o.name), cents: validPrice(o.price ?? 0) ? cents(o.price ?? 0) : null })),
    })),
  }));
}

export function quotation(menu, selection) {
  const product = menu.find(p => p.id === selection.product);
  if (!product) throw Error("catalogue");
  const { id, variants, groups } = product;
  const variant = variants.find(v => v.id === selection.variantId);
  if (variants.length ? !variant || variant.cents === null : selection.variantId) throw Error("variant");
  const requested = selection.mods ?? [];
  if (!Array.isArray(requested) || requested.length > 50) throw Error("modifiers");
  const mods = [];
  let amount = variant?.cents ?? product.cents;
  const names = [product.name];
  if (variant) names.push(variant.name);
  for (const group of groups) {
    const chosen = group.options.filter(o => requested.includes(o.id));
    if ((group.required && !chosen.length) || ((!group.multi || group.required) && chosen.length > 1))
      throw Error("modifiers");
    for (const option of chosen) {
      if (option.cents === null) throw Error("modifiers");
      mods.push(option.id);
      names.push(option.name);
      amount += option.cents;
    }
  }
  if (mods.length !== requested.length || new Set(mods).size !== mods.length) throw Error("modifiers");
  return { id, course: product.course, name: names.join(" · "), cents: amount, variantId: variant?.id, mods,
    note: String(selection.note || "").replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 140) };
}
