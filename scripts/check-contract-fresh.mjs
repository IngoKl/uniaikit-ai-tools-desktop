#!/usr/bin/env node
// Fails when src/api/generated/schema.ts is out of date with contract/openapi.yaml.
// CI runs it so a contract change can never land without the regenerated client.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const committed = "src/api/generated/schema.ts";
const dir = mkdtempSync(join(tmpdir(), "uniaikit-contract-"));
const fresh = join(dir, "schema.ts");

try {
  const run = (bin, args) =>
    execFileSync(process.execPath, [join("node_modules", ...bin), ...args], { stdio: "pipe" });
  run(["openapi-typescript", "bin", "cli.js"], ["contract/openapi.yaml", "-o", fresh]);
  run(["@biomejs", "biome", "bin", "biome"], ["format", "--write", fresh]);

  if (readFileSync(fresh, "utf8") !== readFileSync(committed, "utf8")) {
    console.error(`${committed} is out of date. Run: npm run contract:gen`);
    process.exit(1);
  }
  console.log("Generated client matches the contract.");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
