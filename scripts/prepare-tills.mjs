// Run offline once, then transfer each private file to its own station.
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { identity } from "../electron/service/network.mjs";
const [dir, ...hosts] = process.argv.slice(2);
if (!dir || hosts.length !== 3 || new Set(hosts).size !== 3)
  throw Error("Usage: node scripts/prepare-tills.mjs OUTPUT_DIRECTORY PRIVATE_IP_1 PRIVATE_IP_2 PRIVATE_IP_3");
const keys = await Promise.all(hosts.map(host => identity(host, 365)));
const peers = hosts.map((host, i) => ({ host, port: 41763, pin: keys[i].pin }));
const token = randomBytes(32).toString("base64url");
mkdirSync(dir, { mode: 0o700 });
for (let index = 0; index < 3; index++)
  writeFileSync(join(dir, "poste-" + (index + 1) + ".json"),
    JSON.stringify({ peers, index, token, key: keys[index].tls.key }), { mode: 0o600, flag: "wx" });
writeFileSync(join(dir, "relay-token.txt"), randomBytes(32).toString("base64url"), { mode: 0o600, flag: "wx" });
