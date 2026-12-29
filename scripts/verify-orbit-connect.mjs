// Check executable JS in the packaged app, excluding source maps and dependencies.
import { extractFile, listPackage } from "@electron/asar";
import * as NodePath from "node:path";

const resources = process.argv[2];
const app = NodePath.join(resources, "app.asar");
const server = NodePath.join(resources, "server.asar");
const entries = listPackage(server).map((name) => name.replace(/^[/\\]/, ""));
const common = ["T3CODE_CLERK_PUBLISHABLE_KEY", "T3CODE_RELAY_URL"];
const desktop = [...common, "T3CODE_CLERK_JWT_TEMPLATE"];

function verify(label, archive, files, keys) {
  const missing = new Set(keys);
  for (const file of files) {
    const js = extractFile(archive, file);
    for (const key of missing) {
      if (process.env[key] && js.includes(process.env[key])) missing.delete(key);
    }
    if (!missing.size) return;
  }
  throw new Error(`Missing T3 Connect configuration in ${label}: ${[...missing].join(", ")}`);
}

verify("preload", app, ["apps/desktop/dist-electron/preload.cjs"], desktop);
verify(
  "web client",
  server,
  entries.filter((name) => /^apps\/server\/dist\/client\/.+\.m?js$/.test(name)),
  desktop,
);
verify(
  "server",
  server,
  entries.filter((name) => /^apps\/server\/dist\/(?!client\/).+\.[cm]?js$/.test(name)),
  [...common, "T3CODE_CLERK_CLI_OAUTH_CLIENT_ID"],
);
console.log("T3 Connect public configuration verified in packaged preload, web client and server.");
