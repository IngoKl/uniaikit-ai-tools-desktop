// Copies the platform's design tokens (`uniaikitutilities/static/uniaikitutilities/tokens.css`
// in the platform repo) into contract/tokens.css, byte for byte.
//
// The app does not load this file. src/app/tokens.test.ts reads it and fails
// when the theme's surfaces, text, edges, shadows or text selection drift
// from the platform's. Like contract:sync it takes the committed version
// (HEAD), never the platform's working copy.
//
//   npm run tokens:sync                        # ../uniaikit-ai-tools
//   UNIAIKIT_PLATFORM_REPO=path npm run tokens:sync
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const SOURCE_PATH = "uniaikitutilities/static/uniaikitutilities/tokens.css";
const TARGET = resolve("contract/tokens.css");
const repo = resolve(process.env.UNIAIKIT_PLATFORM_REPO ?? "../uniaikit-ai-tools");

const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });

let tokens;
let commit;
try {
  tokens = git("show", `HEAD:${SOURCE_PATH}`);
  commit = git("log", "-1", "--format=%h %s", "--", SOURCE_PATH).trim();
} catch {
  console.error(`Cannot read ${SOURCE_PATH} at HEAD in ${repo}.`);
  console.error("Set UNIAIKIT_PLATFORM_REPO to the platform repo's folder.");
  process.exit(1);
}

let before = "";
try {
  before = readFileSync(TARGET, "utf8");
} catch {
  // First sync: the copy does not exist yet.
}
if (before === tokens) {
  console.log(`contract/tokens.css is up to date (${commit}).`);
} else {
  writeFileSync(TARGET, tokens);
  console.log(`contract/tokens.css updated from ${commit}.`);
  console.log("Run npm run test -- src/app/tokens.test.ts to see what the theme must follow.");
}
