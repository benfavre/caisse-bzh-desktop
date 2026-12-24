// Only the host chooses routes. The renderer gets counts, short references
// and notification status. Product details stay in the order itself.
const sections = [
  ["web-commandes", "Commandes web à préparer", "/app/pos/online-orders", "/app/web-commandes"],
  ["holds", "Mises de côté", "/app/pos/mises-de-cote"],
  ["alterations", "Retouches et SAV", "/app/pos/retouches"],
  ["special-orders", "Commandes client reçues", "/app/pos/commandes"],
];

export function todaySections(boot) {
  if (boot.ext?.today !== true || !boot.state || boot.state.demo) return [];
  const modules = boot.ext.modules;
  const role = boot.staff?.role || modules?.anon;
  return sections.filter(([, , path, webPath]) => {
    if (!role || role === "Gérant" || !modules?.roles) return true;
    const row = modules.roles[role];
    return [path, webPath].every(href => {
      const key = href && modules.hrefs?.[href];
      if (!key) return true;
      return row ? row[key] !== "hidden" : !Object.values(modules.roles).some(r => r?.[key]);
    });
  });
}

export async function readSection([key, label], shopId, request) {
  try {
    const res = await request("/api/" + key + "?shop=" + encodeURIComponent(shopId) + "&view=today");
    if (res.status === 401 || res.status === 403) return null;
    if (res.status === 200) {
      const { ok, shopId: returnedShop, summary: s } = JSON.parse(res.text);
      if (ok === true && returnedShop === shopId && Number.isSafeInteger(s?.count) && s.count >= 0) {
        const parts = [];
        for (const [field, suffix] of [["late", "en retard"], ["due", "à échéance aujourd’hui"],
          ["ready", "à remettre"], ["withoutNotice", "sans avis envoyé"]]) {
          if (Number.isSafeInteger(s[field]) && s[field] > 0 && s[field] <= s.count) parts.push(s[field] + " " + suffix);
        }
        if (Array.isArray(s.refs)) {
          const refs = s.refs.filter(r => typeof r === "string" && /^[MRCPD]-\d{1,12}$/.test(r)).slice(0, 3);
          if (refs.length) parts.push(refs.join(", "));
        }
        if (key === "special-orders" && s.count === 1) {
          const ref = Array.isArray(s.refs) && s.refs.find(r => typeof r === "string" && /^C-\d{1,12}$/.test(r));
          parts.length = 0;
          parts.push(ref ? "Commande " + ref : "Voir la commande");
          if (s.withoutNotice === 0) parts.push("Avis envoyé");
          if (s.withoutNotice === 1) parts.push("Avis à envoyer");
        }
        return { key, label, count: s.count, urgent: !!(s.count && (s.late || s.withoutNotice)),
          hint: !s.count ? "Rien en attente" : parts.join(" · ") || "Ouvrir la liste" };
      }
    }
  } catch { /* a failed source does not hide the remaining tasks */ }
  return { key, label, hint: "Indisponible" };
}
