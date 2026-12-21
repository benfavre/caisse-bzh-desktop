import { tabletRelay, relayConfig } from "../electron/service/tablets.mjs";
const port = Number(process.env.CAISSE_JOIN_PORT || 4396);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error("port");
const relay = await tabletRelay({ ...relayConfig(process.env), port });
console.log("Tablets listening on loopback port", port);
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, relay.close);
