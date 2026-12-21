const el = id => document.getElementById(id);
const video = document.querySelector("video");
const notice = text => { el("status").textContent = text; };
let stations = [], stream, joining;
async function scan() {
  el("scan").disabled = true;
  try {
    stations = await window.station.discover();
    el("found").replaceChildren();
    stations.forEach((s, i) => {
      const row = document.createElement("label");
      const radio = document.createElement("input");
      radio.name = "station";
      radio.type = "radio";
      radio.value = i;
      radio.checked = stations.length === 1;
      row.append(radio, document.createTextNode(s.host + " · " + s.fingerprint));
      el("found").append(row);
    });
    notice(stations.length ? "Vérifiez l’empreinte sur la caisse principale." : "Aucune caisse détectée. Vérifiez le Wi-Fi ou utilisez le QR.");
  } finally { el("scan").disabled = false; }
}
function stop() {
  stream?.getTracks().forEach(t => t.stop());
  video.srcObject = stream = null;
  video.hidden = el("stop").hidden = true;
}
async function join(data) {
  if (joining) return;
  joining = true;
  stop();
  try {
    if (await window.station.join(data)) return;
  } catch {}
  joining = false;
  notice("Invitation invalide. Vérifiez le code ou demandez une nouvelle invitation.");
}
el("camera").onclick = async () => {
  stop();
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
    video.srcObject = stream;
    video.hidden = el("stop").hidden = false;
    await video.play();
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });
    const source = stream;
    function frame() {
      if (!stream || stream !== source) return;
      const w = canvas.width = video.videoWidth, h = canvas.height = video.videoHeight;
      if (w && h) {
        context.drawImage(video, 0, 0);
        const qr = jsQR(context.getImageData(0, 0, w, h).data, w, h);
        if (qr?.data.startsWith("caisse220:")) return join(qr.data);
      }
      setTimeout(frame, 180);
    }
    frame();
  } catch { stop(); notice("Caméra indisponible. Utilisez le code ou le lien."); }
};
el("stop").onclick = stop;
el("scan").onclick = scan;
el("paste").onclick = () => join(el("invite").value.trim());
el("go").onclick = () => {
  const selected = document.querySelector("input[name=station]:checked");
  if (!selected) return notice("Sélectionnez une caisse.");
  const match = stations[selected.value];
  if (confirm("Empreinte identique sur la caisse principale ?\n" + match.fingerprint))
    join({ ...match, key: el("code").value.toUpperCase().trim() });
};
window.addEventListener("pagehide", stop);
scan();

window.station.resume(false).then(saved => { el("recent").hidden = !saved; });
el("resume").onclick = () => join(null);
el("forget").onclick = async () => { await window.station.resume(true); el("recent").hidden = true; };
