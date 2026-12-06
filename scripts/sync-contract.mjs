// Copies the API contract from the platform repo, where it is maintained
// (`rest_api/openapi/v1.yaml`), into contract/openapi.yaml.
//
// It takes the committed version (HEAD), never the platform's working copy,
// so unfinished server edits do not leak into the app. Contract changes are
// proposed to the platform team as diffs against their file, not made here.
//
//   npm run contract:sync                      # ../uniaikit-ai-tools
//   UNIAIKIT_PLATFORM_REPO=path npm run contract:sync
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const SOURCE_PATH = "rest_api/openapi/v1.yaml";
const TARGET = resolve("contract/openapi.yaml");
const repo = resolve(process.env.UNIAIKIT_PLATFORM_REPO ?? "../uniaikit-ai-tools");

const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });

let contract;
let commit;
try {
  contract = git("show", `HEAD:${SOURCE_PATH}`);
  commit = git("log", "-1", "--format=%h %s", "--", SOURCE_PATH).trim();
} catch {
  console.error(`Cannot read ${SOURCE_PATH} at HEAD in ${repo}.`);
  console.error("Set UNIAIKIT_PLATFORM_REPO to the platform repo's folder.");
  process.exit(1);
}

const before = readFileSync(TARGET, "utf8");
if (before === contract) {
  console.log(`contract/openapi.yaml is up to date (${commit}).`);
} else {
  writeFileSync(TARGET, contract);
  console.log(`contract/openapi.yaml updated from ${commit}.`);
}
