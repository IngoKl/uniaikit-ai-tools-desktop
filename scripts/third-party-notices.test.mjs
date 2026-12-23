// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import pkg from "../package.json" with { type: "json" };
import { THIRD_PARTY_NOTICES } from "../src/features/settings/thirdPartyNotices";
import {
  licenseFiles,
  NOTICES_PATH,
  npmPackages,
  renderNotices,
  shippedCrates,
} from "./third-party-notices.mjs";

let root;
const write = (path, text) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const install = (path, version) =>
  write(`${path}/package.json`, JSON.stringify({ version, license: "MIT" }));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "uniaikit-notices-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("npm: production packages with their license files, no dev packages", () => {
  install("node_modules/@scope/a", "1.0.0");
  write("node_modules/@scope/a/LICENSE", "A");
  write("node_modules/@scope/a/license.js", "not a license text");
  install("node_modules/@scope/a/node_modules/b", "2.0.0");
  const lock = {
    packages: {
      "": {},
      "node_modules/@scope/a": { version: "1.0.0" },
      "node_modules/@scope/a/node_modules/b": { version: "2.0.0", peer: true },
      "node_modules/tool": { version: "3.0.0", dev: true },
      "node_modules/optional-type-checker": { version: "4.0.0", devOptional: true },
    },
  };
  const found = npmPackages(lock, root);
  expect(found.map((p) => [p.name, p.version, p.files.length])).toEqual([
    ["@scope/a", "1.0.0", 1],
    ["b", "2.0.0", 0],
  ]);
});

test("npm: an install that differs from the lock file is refused", () => {
  install("node_modules/a", "1.0.1");
  const lock = { packages: { "node_modules/a": { version: "1.0.0" } } };
  expect(() => npmPackages(lock, root)).toThrow(/npm ci/);
});

test("cargo: the licenses of vendored code count too", () => {
  write("crate/LICENSE", "own");
  write("crate/vendor/zstd/COPYING", "vendored");
  write("crate/src/license.rs", "not a license text");
  const dir = join(root, "crate");
  expect(licenseFiles(dir)).toEqual([join(dir, "LICENSE")]);
  expect(licenseFiles(dir, { nested: true })).toEqual([
    join(dir, "LICENSE"),
    join(dir, "vendor/zstd/COPYING"),
  ]);
});

test("cargo: only crates linked into the app", () => {
  const names = ["app", "linked", "deeper", "builder", "tester", "macro", "macro-helper"];
  const dependencies = {
    app: [["linked"], ["builder", "build"], ["tester", "dev"], ["macro"]],
    linked: [["deeper"]],
    macro: [["macro-helper"]],
  };
  const metadata = {
    packages: names.map((name) => ({
      id: name,
      name,
      targets: [{ kind: [name === "macro" ? "proc-macro" : "lib"] }],
    })),
    resolve: {
      root: "app",
      nodes: names.map((name) => ({
        id: name,
        deps: (dependencies[name] ?? []).map(([pkg, kind = null]) => ({
          pkg,
          dep_kinds: [{ kind }],
        })),
      })),
    },
  };
  expect(shippedCrates(metadata).map((c) => c.name)).toEqual(["linked", "deeper"]);
});

test("a text shared by several components appears once, whatever its line endings", () => {
  const component = (name, text) => ({
    name,
    version: "1.0.0",
    license: "MIT",
    url: `https://example.org/${name}`,
    texts: [text],
  });
  const notices = renderNotices([
    component("zeta", "Copyright A\nPermission\n"),
    component("alpha", "\uFEFFCopyright A\r\nPermission  \r\n\r\n"),
    component("beta", "Copyright B\nPermission"),
  ]);
  expect(notices.match(/Copyright A/g)).toHaveLength(1);
  expect(notices).toContain("[1] alpha 1.0.0, zeta 1.0.0");
  expect(notices).toContain("[2] beta 1.0.0");
  expect(notices.indexOf("alpha 1.0.0\n")).toBeLessThan(notices.indexOf("zeta 1.0.0\n"));
});

test("the shipped file names the app's libraries and the hand-kept components", () => {
  const notices = readFileSync(resolve(import.meta.dirname, "..", NOTICES_PATH), "utf8");
  const config = JSON.parse(
    readFileSync(resolve(import.meta.dirname, "..", "src-tauri/tauri.conf.json"), "utf8"),
  );
  expect(config.bundle.resources["resources/THIRD_PARTY_NOTICES.txt"]).toBe(
    "THIRD_PARTY_NOTICES.txt",
  );
  for (const name of Object.keys(pkg.dependencies)) expect(notices).toContain(`\n${name} `);
  for (const name of ["tauri", "tokio", "serde_json"]) expect(notices).toContain(`\n${name} `);
  for (const { name } of THIRD_PARTY_NOTICES) expect(notices).toContain(`\n${name}\n`);
  // Code vendored inside a crate (ring) and inside the speech DLL.
  expect(notices).toContain("the fiat-crypto authors");
  expect(notices).toContain("Susumu Yata");
});
