// SessionStart: report what would trip the session later, in one short note.
//
// - Node major version against .nvmrc.
// - node_modules missing or older than package-lock.json (`npm ci`).
// - contract/openapi.yaml out of step with the platform repo's committed
//   contract (`npm run contract:sync`).
// - A working directory with a lower-case drive letter, which breaks Vitest.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { projectDir, respond, run } from "./lib.mjs";

const at = (...parts) => resolve(projectDir, ...parts);

function nodeVersion() {
  const wanted = readFileSync(at(".nvmrc"), "utf8").trim().replace(/^v/, "").split(".")[0];
  const actual = process.versions.node.split(".")[0];
  return wanted && actual !== wanted
    ? `Node ${process.versions.node} is running; the repo expects Node ${wanted} (.nvmrc).`
    : null;
}

function dependencies() {
  const installed = at("node_modules", ".package-lock.json");
  if (!existsSync(installed)) return "node_modules is missing: run `npm ci`.";
  return statSync(at("package-lock.json")).mtimeMs > statSync(installed).mtimeMs + 1000
    ? "package-lock.json is newer than node_modules: run `npm ci`."
    : null;
}

function driveLetter() {
  return /^[a-z]:/.test(process.cwd())
    ? "The working directory starts with a lower-case drive letter; Vitest then fails every file. " +
        'In Bash run `cd "$PWD"` first (PowerShell is not affected).'
    : null;
}

function contract() {
  const repo = resolve(projectDir, process.env.UNIAIKIT_PLATFORM_REPO ?? "../uniaikit-ai-tools");
  if (!existsSync(resolve(repo, ".git"))) return null;
  const git = (...args) =>
    execFileSync("git", ["-C", repo, ...args], {
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"],
    });
  const theirs = git("show", "HEAD:rest_api/openapi/v1.yaml");
  if (theirs === readFileSync(at("contract/openapi.yaml"), "utf8")) return null;
  const commit = git("log", "-1", "--format=%h %s", "--", "rest_api/openapi/v1.yaml").trim();
  return `The platform's contract changed (${commit}): run \`npm run contract:sync\` and fix what the compiler finds.`;
}

run(() => {
  const notes = [];
  for (const check of [nodeVersion, dependencies, driveLetter, contract]) {
    try {
      const note = check();
      if (note) notes.push(`- ${note}`);
    } catch {
      // One failing check must not hide the others.
    }
  }
  if (notes.length > 0) {
    respond("SessionStart", { additionalContext: `UniAiKit Desktop:\n${notes.join("\n")}` });
  }
});
