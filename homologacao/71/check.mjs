import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import manifest from "./origem.json" with { type: "json" };
import pkg from "../../package.json" with { type: "json" };

if (
  pkg.version !== "1.1.0-rc.1" ||
  process.versions.node.split(".")[0] !== "24"
)
  throw Error("Use RC1 e Node 24");
for (const [file, hash] of Object.entries(manifest.files)) {
  const bytes = readFileSync(new URL("../../" + file, import.meta.url));
  if (createHash("sha256").update(bytes).digest("hex") !== hash)
    throw Error("Conteúdo diferente do candidato em " + file);
}
console.log(
  "RC1 conferido",
  manifest.revision,
  Object.keys(manifest.files).length,
);
export const revision = manifest.revision;
