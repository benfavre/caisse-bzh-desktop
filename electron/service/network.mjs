import { networkInterfaces } from "node:os";
import { randomBytes, X509Certificate } from "node:crypto";
import { createSocket } from "node:dgram";
import { generate } from "selfsigned";
import { isPrivateIPv4 } from "../hardware.mjs";

const DISCOVERY = 41762;
const addressOK = host => isPrivateIPv4(host) || host === "127.0.0.1";
const challenge = () => randomBytes(16).toString("hex");
export function adapters(interfaces = networkInterfaces()) {
  const available = [];
  for (const [name, list] of Object.entries(interfaces)) for (const nic of list || []) {
    if (nic.internal || !isPrivateIPv4(nic.address)) continue;
    const mask = nic.netmask.split(".");
    const broadcast = nic.address.split(".").map((n, i) => Number(n) | (255 ^ Number(mask[i]))).join(".");
    available.push({ name, host: nic.address, broadcast });
  }
  return available;
}

export async function identity(host, days = 30) {
  if (!addressOK(host)) throw Error("address");
  const pair = await generate([{ name: "commonName", value: "Caisse Service" }], {
    keyType: "ec", curve: "P-256", algorithm: "sha256",
    notBeforeDate: new Date(Date.now() - 86400000),
    notAfterDate: new Date(Date.now() + days * 86400000),
    extensions: [{ name: "subjectAltName", altNames: [{ type: 7, ip: host }] }],
  });
  const certificate = new X509Certificate(pair.cert);
  return { tls: { key: pair.private, cert: pair.cert }, pin: certificate.raw.toString("base64url"),
    fingerprint: certificate.fingerprint256.slice(0, 17) };
}

export function endpoint({ host, port, pin }) {
  if (!addressOK(host) || !Number.isInteger(port) || port < 1024 || port > 65535 ||
    typeof pin !== "string" || pin.length > 1500) throw Error("address");
  const cert = new X509Certificate(Buffer.from(pin, "base64url"));
  if (cert.checkIP(host) !== host || cert.ca) throw Error("identity");
  return { host, port, pin, fingerprint: cert.fingerprint256.slice(0, 17) };
}

// No invitation, merchant identity or private key is advertised.
export function advertise(station, port = DISCOVERY) {
  const socket = createSocket({ type: "udp4", reuseAddr: true });
  const reply = endpoint(station);
  socket.on("error", () => { try { socket.close(); } catch {} });
  socket.on("message", (raw, peer) => {
    if (raw.length !== 42 || !addressOK(peer.address)) return;
    const cmd = raw.toString();
    if (!/^caisse220:[0-9a-f]{32}$/.test(cmd)) return;
    socket.send(JSON.stringify({ ...reply, cmd }), peer.port, peer.address);
  });
  socket.bind(port, station.host === "127.0.0.1" ? station.host : "0.0.0.0");
  return () => { try { socket.close(); } catch {} };
}

export async function discover(routes = adapters(), port = DISCOVERY) {
  const found = new Map();
  await Promise.all(routes.map(({ host, broadcast }) => new Promise(resolve => {
    const socket = createSocket("udp4");
    const cmd = "caisse220:" + challenge();
    const timer = setTimeout(finish, 1250);
    function finish() { clearTimeout(timer); try { socket.close(); } catch {} resolve(); }
    socket.on("error", finish);
    socket.on("message", (bytes, remote) => {
      if (bytes.length > 1900 || found.size >= 24) return;
      try {
        const station = JSON.parse(bytes);
        if (station.cmd !== cmd || station.host !== remote.address) return;
        found.set(station.host + ":" + station.port, endpoint(station));
      } catch { /* Foreign LAN protocol. */ }
    });
    socket.bind(0, host, () => {
      try { socket.setBroadcast(true); socket.send(cmd, port, broadcast); } catch { finish(); }
    });
  })));
  return [...found.values()];
}
