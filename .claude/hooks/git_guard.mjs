// PreToolUse (Bash): hold the repository's git rules mechanically.
//
// - `git stash` is refused: the checkout may be shared between sessions, and
//   a stash takes another session's edits with it.
// - A force push, a remote branch delete and a forced local branch delete go
//   to a permission prompt whatever the allow list says.
//
// Only git at command position counts (start of the command or after a shell
// separator, optionally behind VAR=value), so prose in a quoted commit
// message never trips it.
import { readInput, respond, run } from "./lib.mjs";

const AT_COMMAND = String.raw`(?:^|[;&|(\n])\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*git\s+(?:-C\s+\S+\s+)?`;
const STASH = new RegExp(`${AT_COMMAND}stash\\b(?!\\s+list\\b)`);
const FORCE_PUSH = new RegExp(
  `${AT_COMMAND}push\\b[^|;&\\n]*(?:\\s--force(?:-with-lease|-if-includes)?\\b|\\s-[a-zA-Z]*f[a-zA-Z]*\\b|\\s--delete\\b|\\s-d\\b|\\s:[^\\s:]+)`,
);
const BRANCH_FORCE_DELETE = new RegExp(
  `${AT_COMMAND}branch\\b[^|;&\\n]*(?:\\s-D\\b|\\s--delete\\s+--force\\b|\\s-[a-zA-Z]*D[a-zA-Z]*\\b)`,
);
const QUOTED = /"(?:[^"\\]|\\.)*"|'[^']*'/g;

run(() => {
  const command = readInput().tool_input?.command;
  if (typeof command !== "string") return;
  const code = command.replace(QUOTED, '""');
  const decide = (permissionDecision, permissionDecisionReason) =>
    respond("PreToolUse", { permissionDecision, permissionDecisionReason });

  if (STASH.test(code)) {
    decide(
      "deny",
      "git stash is not used in this repo: the checkout may be shared between sessions. Copy files aside instead.",
    );
  } else if (FORCE_PUSH.test(code) || BRANCH_FORCE_DELETE.test(code)) {
    decide("ask", "This discards history that nothing else can restore; confirm it is intended.");
  }
});
