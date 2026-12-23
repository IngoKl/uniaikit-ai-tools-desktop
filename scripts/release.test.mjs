// @vitest-environment node
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { release } from "./release.mjs";

const BUILT = "1111111111111111111111111111111111111111";
const LATER = "2222222222222222222222222222222222222222";

let root;
let bundle;
let git;
let gh;
let calls;

function write(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** Stands in for git, gh and the Windows build; nothing real is run. */
function exec(cmd, args) {
  calls.push([cmd, ...args]);
  const ok = (stdout = "") => ({ status: 0, stdout });
  const failed = { status: 1, stdout: "" };
  if (cmd === "git") {
    if (args[0] === "status") return ok(git.changes);
    if (args[0] === "rev-parse") return ok(`${git.head}\n`);
    return ok(git.pushed ? "  origin/main\n" : "");
  }
  if (cmd === "gh") {
    const [, action, tag] = args;
    if (action === "view" && tag === "--repo") return ok(`${gh.latest}\n`);
    if (action === "view") return gh.releases.includes(tag) ? ok() : failed;
    if (action === "create" && gh.uploadFails) return failed;
    return ok();
  }
  if (args[0] === "scripts/build-windows.mjs") {
    write(join(bundle, "UniAiKit_1.2.0_x64-setup.exe"), "installer");
    write(join(bundle, "UniAiKit_1.2.0_x64-setup.exe.sig"), "signature");
  }
  return ok();
}

const run = (...argv) =>
  release(argv, { root, env: { TAURI_SIGNING_PRIVATE_KEY: "test-key" }, exec });
const built = () => calls.some((call) => call.includes("scripts/build-windows.mjs"));
const ghActions = () => calls.filter(([cmd]) => cmd === "gh").map((call) => call[2]);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "uniaikit-release-"));
  bundle = join(root, "src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis");
  write(join(root, "package.json"), JSON.stringify({ version: "1.2.0" }));
  write(
    join(root, "src-tauri/tauri.conf.json"),
    JSON.stringify({
      plugins: {
        updater: {
          endpoints: ["https://github.com/example/app/releases/latest/download/latest.json"],
        },
      },
    }),
  );
  git = { changes: "", head: BUILT, pushed: true };
  gh = { latest: "v1.1.0", releases: ["v1.1.0"], uploadFails: false };
  calls = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

test("build refuses a tree with uncommitted changes", () => {
  git.changes = " M src/main.tsx\n";
  expect(() => run("build")).toThrow(/uncommitted changes/);
  expect(built()).toBe(false);
});

test("publish tags the commit that was built", () => {
  run("build");
  expect(readFileSync(join(bundle, "latest.commit"), "utf8").trim()).toBe(BUILT);
  run("publish");
  const create = calls.find((call) => call[2] === "create");
  expect(create.slice(create.indexOf("--target"))).toEqual(["--target", BUILT]);
});

test("publish refuses once HEAD has moved past the build", () => {
  run("build");
  git.head = LATER;
  expect(() => run("publish")).toThrow(/Build again/);
  expect(ghActions()).not.toContain("create");
});

test("a failed build leaves nothing to publish", () => {
  run("build");
  const manifest = join(bundle, "latest.json");
  expect(() =>
    release(["build"], {
      root,
      env: { TAURI_SIGNING_PRIVATE_KEY: "test-key" },
      exec: (cmd, args) => (cmd === "node" ? { status: 1, stdout: "" } : exec(cmd, args)),
    }),
  ).toThrow(/node failed/);
  expect(existsSync(manifest)).toBe(false);
  expect(() => run("publish")).toThrow(/release:build first/);
});

test("an upload that fails during a replace says how to get the release back", () => {
  run("build");
  gh = { latest: "v1.2.0", releases: ["v1.2.0"], uploadFails: true };
  expect(() => run("publish", "--replace")).toThrow(/already deleted[\s\S]*without --replace/);
  expect(ghActions()).toEqual(["view", "view", "delete", "create"]);
});

test("an upload that fails without a replace claims no deletion", () => {
  run("build");
  gh.uploadFails = true;
  expect(() => run("publish")).toThrow(/^gh failed \(exit 1\)\.$/);
});

test("the script runs when its path goes through a link", () => {
  const link = join(root, "linked-scripts");
  symlinkSync(import.meta.dirname, link, "junction");
  try {
    const result = spawnSync(process.execPath, [join(link, "release.mjs")], { encoding: "utf8" });
    expect(result.stderr).toContain("Usage:");
    expect(result.status).toBe(1);
  } finally {
    unlinkSync(link);
  }
});
