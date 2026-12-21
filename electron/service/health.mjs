// Fixed fields only. This line is visible in the operator's shared window.
// No device address, shop, operator, customer, pairing link or order contents.
export function healthLine({ version, online, service, print, register, update, worker }) {
  const count = v => Number.isSafeInteger(v) && v >= 0 ? v : 0;
  return [
    "Caisse " + version,
    worker ? "Moteur actif" : "Moteur en attente",
    online ? "Réseau actif" : "Hors ligne",
    service ? "Service " + count(service.linked) + " appareils" + (service.wifi ? " Wi-Fi" : "") : "Service fermé",
    ...(service?.host != null ? [service.host ? "Hôte " + service.host : "Élection en cours"] : []),
    ...(service?.relayReady ? ["Relais tablette connecté"] : []),
    count(register?.pendingQueue) + " brouillons",
    count(register?.offlineSales?.pending?.length) + " ventes en file",
    count(print?.queued) + " impressions dont " + count(print?.review) + " à vérifier",
    update === "ready" ? "Mise à jour prête" : "Version en cours",
  ].join(" · ");
}
