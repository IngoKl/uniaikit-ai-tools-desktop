// PostToolUse (Edit|Write): format the file that was just written and hand
// remaining findings back as context.
//
// - TS/TSX/JS/JSON/CSS/Markdown: Biome (`check --write`, the repo's config).
// - Rust: rustfmt with src-tauri/rustfmt.toml.
// - contract/openapi.yaml: a reminder that the platform owns the contract.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { projectDir, readInput, respond, run } from "./lib.mjs";

const BIOME_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".jsonc",
  ".css",
  ".md",
]);
const SKIP = [/^node_modules\//, /^dist\//, /^src-tauri\/target\//, /^src\/api\/generated\//];

function biome(file) {
  const bin = createRequire(resolve(projectDir, "package.json")).resolve(
    "@biomejs/biome/bin/biome",
  );
  const result = spawnSync(
    process.execPath,
    [bin, "check", "--write", "--no-errors-on-unmatched", file],
    {
      cwd: projectDir,
      encoding: "utf8",
      timeout: 30_000,
    },
  );
  return result.status === 0 ? null : `${result.stdout}${result.stderr}`.trim();
}

function rustfmt(file) {
  const result = spawnSync("rustfmt", ["--edition", "2021", file], {
    cwd: resolve(projectDir, "src-tauri"),
    encoding: "utf8",
    timeout: 30_000,
  });
  if (result.error) return null; // rustfmt not installed: `npm run rust:fmt` will say so.
  return result.status === 0 ? null : `${result.stdout}${result.stderr}`.trim();
}

run(() => {
  const input = readInput();
  const raw = input.tool_input?.file_path;
  if (typeof raw !== "string") return;
  const file = isAbsolute(raw) ? raw : resolve(projectDir, raw);
  const rel = relative(projectDir, file).replaceAll("\\", "/");
  if (rel.startsWith("..") || SKIP.some((pattern) => pattern.test(rel))) return;

  const notes = [];
  if (rel === "contract/openapi.yaml") {
    notes.push(
      "contract/openapi.yaml is a copy of the platform's rest_api/openapi/v1.yaml. " +
        "Propose the change to the platform team as a diff against their file, then `npm run contract:sync`; " +
        "an edit here is overwritten by the next sync.",
    );
  }
  const ext = extname(file);
  const findings = BIOME_EXTENSIONS.has(ext) ? biome(file) : ext === ".rs" ? rustfmt(file) : null;
  if (findings) notes.push(`Formatter findings for ${rel}:\n${findings}`);
  if (notes.length > 0) {
    respond("PostToolUse", { additionalContext: notes.join("\n\n").slice(0, 4000) });
  }
});
