// Online-only requests. The merchant host selects the shop and URL. No arbitrary
// renderer path, cached catalogue, register mutation queue or automatic retry.
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export function publicationEnabled(boot) {
  return boot.catalogueManage === true && !!boot.state && !boot.state.training && !boot.state.demo;
}

export async function publicationRequest(host, scope, method, op, body, send) {
  const session = host.session;
  const valid = () => scope && session === host.session && session?.ready && session.publicationScope === scope &&
    !session.training && !session.offlineCached && !host.networkOffline && !host.isOffline?.();
  const refused = { ok: false, message: "Vérifiez votre connexion, la boutique et vos droits de publication." };
  if (!valid()) return refused;
  const url = "/api/web-publish?shop=" + encodeURIComponent(session.shop);
  const headers = { Accept: "application/json", "Cache-Control": "no-store" };
  let path = url, data;
  if (method === "GET" && (op === "status" || op === "list")) {
    path += "&op=" + op;
  } else if (method === "POST" && body && !op) {
    const { productId, jobId } = body;
    if (body.op === "settle") data = { op: "settle" };
    else if (typeof productId === "string" && UUID.test(productId)) {
      if (body.op === "preview" || body.op === "check") data = { op: body.op, productId };
      if (body.op === "publish" && typeof jobId === "string" && /^[a-f0-9]{32}$/.test(jobId))
        data = { op: "publish", productId, jobId, alignStock: body.alignStock === true };
    }
    if (!data) return refused;
    headers["Content-Type"] = "application/json";
  } else return refused;
  try {
    const res = await send({ ...session }, path, { method, headers, body: data ? JSON.stringify(data) : undefined });
    if (!valid() || res.status === 401 || res.status === 403) return refused;
    const value = JSON.parse(res.text);
    if (value?.ok === true && res.status === 200) return value;
    if (value?.ok === false && typeof value.message === "string") return { ok: false, message: value.message };
  } catch { /* do not replay writes when a response was lost */ }
  return { ok: false, message: data?.op === "publish"
    ? "Résultat inconnu. Vérifiez le site avant de recommencer." : "Publication web indisponible. Réessayez." };
}
