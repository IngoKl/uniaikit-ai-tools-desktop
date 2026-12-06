// Shared helpers for the hooks: read the hook input, answer in the
// documented JSON shape. Hooks never fail the tool call: any error inside a
// hook is swallowed and the hook exits 0 without output.
import { readFileSync } from "node:fs";

export const projectDir = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();

export function readInput() {
  try {
    return JSON.parse(readFileSync(0, "utf8") || "{}");
  } catch {
    return {};
  }
}

export function respond(hookEventName, fields) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName, ...fields } }));
}

export function run(main) {
  try {
    main();
  } catch {
    // A broken hook must not get in the way of the work.
  }
  process.exit(0);
}
