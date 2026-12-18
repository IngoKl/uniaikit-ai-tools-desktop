// Builds the Windows installer (NSIS) on Windows or Linux (macOS works like
// Linux but is untested).
//
//   npm run app:build:windows                     # native on this machine
//   npm run app:build:windows -- --debug          # extra args go to `tauri build`
//   npm run app:build:windows -- --docker         # inside build/windows-cross.Dockerfile
//   npm run app:build:windows -- --check          # only check the prerequisites
//
// Windows builds natively with MSVC. Linux cross-compiles with Tauri's
// supported path: target x86_64-pc-windows-msvc, cargo-xwin as the runner,
// LLVM instead of the Microsoft tools, and NSIS
// (https://v2.tauri.app/distribute/windows-installer/). With --docker only
// Docker is needed, on any host.
//
// UNIAIKIT_PLATFORM_URL locks the build to one instance, as with
// `npm run app:build`. Unset or empty builds an app that asks at first start.
//
// Dictation (docs/architecture.md#dictation): sherpa-onnx-sys downloads its prebuilt archive
// during the build. To build offline or from a copy you checked yourself,
// put sherpa-onnx-v2.0.4-win-x64-shared-MT-Release-lib.tar.bz2 (from
// https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.4/, SHA-256
// 895a0160132486804490370626028fc97eac9c2fa3fcf6284b838ebbe4d15050) in a
// folder and set SHERPA_ONNX_ARCHIVE_DIR to it. build.rs verifies the
// archive, the three DLLs and silero_vad.onnx against pinned SHA-256 hashes
// (a mismatch fails the build), then stages the DLLs into
// src-tauri/resources/sherpa/, which tauri.windows.conf.json bundles next to
// the exe. The cross build with these DLLs is untested.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const TARGET = "x86_64-pc-windows-msvc";
const DOCKERFILE = "build/windows-cross.Dockerfile";
const DOCKER_OUT = join("src-tauri", "target", "windows-cross");
const IS_WINDOWS = process.platform === "win32";

const OWN_FLAGS = new Set(["--docker", "--check", "--help", "-h"]);
const argv = process.argv.slice(2);
const flags = new Set(argv.filter((arg) => OWN_FLAGS.has(arg)));
const tauriArgs = argv.filter((arg) => !OWN_FLAGS.has(arg));

if (flags.has("--help") || flags.has("-h")) {
  console.log(readUsage());
  process.exit(0);
}

const platformUrl = lockedPlatformUrl();
const mode = flags.has("--docker") ? "docker" : IS_WINDOWS ? "windows" : "cross";

console.log(`Windows installer: ${describeMode(mode)}`);
console.log(
  platformUrl
    ? `Locked to ${platformUrl} (UNIAIKIT_PLATFORM_URL).`
    : "Not locked: the app asks for its instance at first start.",
);

const missing = checkPrerequisites(mode);
if (missing.length > 0) {
  console.error("\nMissing prerequisites:");
  for (const item of missing) {
    console.error(`  - ${item.what}\n      ${item.fix.join("\n      ")}`);
  }
  if (mode === "cross") {
    console.error(
      "\nOr build in Docker, which needs nothing else: npm run app:build:windows -- --docker",
    );
  }
  process.exit(1);
}
console.log("Prerequisites: ok.");
if (flags.has("--check")) process.exit(0);

const outDir = mode === "docker" ? buildInDocker() : buildNatively(mode);
reportInstaller(outDir);

// ---------------------------------------------------------------- modes

function describeMode(which) {
  switch (which) {
    case "windows":
      return "native build with MSVC";
    case "cross":
      return `cross build for ${TARGET} with cargo-xwin`;
    default:
      return "cross build in Docker";
  }
}

function buildNatively(which) {
  // An explicit target keeps the output in one place on every host
  // (and builds x86_64 even on an ARM machine).
  const args = ["tauri", "build"];
  if (!tauriArgs.includes("--target")) args.push("--target", TARGET);
  if (which === "cross" && !tauriArgs.includes("--runner")) args.push("--runner", "cargo-xwin");
  args.push(...tauriArgs);

  run("rustup", ["toolchain", "install"], "Installing the Rust toolchain from rust-toolchain.toml");
  run("npx", args, `npx ${args.join(" ")}`, buildEnv());
  const targetDir = process.env.CARGO_TARGET_DIR
    ? resolve(process.env.CARGO_TARGET_DIR)
    : join(ROOT, "src-tauri", "target");
  return join(targetDir, TARGET, isDebug() ? "debug" : "release", "bundle", "nsis");
}

function buildInDocker() {
  const args = [
    "build",
    "--file",
    DOCKERFILE,
    "--target",
    "export",
    "--output",
    `type=local,dest=${DOCKER_OUT}`,
    "--build-arg",
    `PLATFORM_URL=${platformUrl ?? ""}`,
    "--build-arg",
    `TAURI_BUILD_ARGS=${tauriArgs.join(" ")}`,
    ".",
  ];
  run("docker", args, `docker ${args.join(" ")}`);
  return join(ROOT, DOCKER_OUT);
}

// -------------------------------------------------------- prerequisites

function checkPrerequisites(which) {
  const missing = [];
  if (which === "docker") {
    if (!succeeds("docker", ["info", "--format", "{{.ServerVersion}}"])) {
      missing.push({
        what: "Docker, running (with BuildKit, the default since Docker 23)",
        fix: [
          "Install Docker Engine or Docker Desktop and start it: https://docs.docker.com/get-docker/",
        ],
      });
    }
    return missing;
  }

  const nodeMajor = Number(process.versions.node.split(".")[0]);
  if (nodeMajor < 22) {
    missing.push({
      what: `Node.js 24 (this is ${process.version})`,
      fix: ["See .nvmrc; e.g. `nvm install`."],
    });
  }
  if (!existsSync(join(ROOT, "node_modules", "@tauri-apps", "cli"))) {
    missing.push({ what: "node_modules", fix: ["npm ci"] });
  }
  if (!succeeds("rustup", ["--version"]) || !succeeds("cargo", ["--version"])) {
    missing.push({
      what: "Rust (rustup and cargo)",
      fix: IS_WINDOWS
        ? ["winget install Rustlang.Rustup   (or https://rustup.rs)"]
        : ["curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh"],
    });
  }

  if (which === "windows") {
    if (!hasMsvc()) {
      missing.push({
        what: "Visual Studio Build Tools with the C++ workload (MSVC)",
        fix: [
          'winget install Microsoft.VisualStudio.2022.BuildTools --override "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"',
        ],
      });
    }
    // NSIS is downloaded by Tauri itself on Windows.
    return missing;
  }

  const apt =
    "sudo apt install nsis lld llvm clang pkg-config libayatana-appindicator3-dev   (Debian 13 / Ubuntu 24.04+)";
  const brew = "brew install nsis llvm   (macOS; put $(brew --prefix llvm)/bin on PATH)";
  if (!succeeds("cargo", ["xwin", "--version"])) {
    missing.push({ what: "cargo-xwin", fix: ["cargo install --locked cargo-xwin"] });
  }
  if (!succeeds("makensis", ["-VERSION"])) {
    missing.push({ what: "NSIS (makensis)", fix: [apt, brew] });
  } else if (!hasNsisRestartManager()) {
    missing.push({
      what: "a newer NSIS: Tauri's installer script includes Win\\RestartManager.nsh, which Debian 12's NSIS 3.08 lacks",
      fix: [apt, "or build in Docker: npm run app:build:windows -- --docker"],
    });
  }
  if (!succeeds("clang", ["--version"])) missing.push({ what: "clang (LLVM)", fix: [apt, brew] });
  if (!succeeds("lld-link", ["--version"]) && !succeeds("ld.lld", ["--version"])) {
    missing.push({ what: "lld (LLVM linker)", fix: [apt, brew] });
  }
  if (process.platform === "linux" && !hasAppIndicator()) {
    // The Tauri CLI looks for it because of the tray icon, even for Windows.
    missing.push({
      what: "libayatana-appindicator3 (the Tauri CLI requires it for tray apps)",
      fix: [apt],
    });
  }
  if (!succeeds("llvm-rc", ["/?"]) && !succeeds("llvm-rc", ["--help"])) {
    missing.push({ what: "llvm-rc (compiles the icon resource)", fix: [apt, brew] });
  }
  return missing;
}

/** Whether NSIS has the header Tauri's script includes; unknown layouts pass. */
function hasNsisRestartManager() {
  const roots = ["/usr/share/nsis", "/usr/local/share/nsis", "/opt/homebrew/share/nsis"];
  const known = roots.filter((root) => existsSync(join(root, "Include")));
  if (known.length === 0) return true;
  return known.some((root) => existsSync(join(root, "Include", "Win", "RestartManager.nsh")));
}

/** The Tauri CLI finds the tray library through pkg-config: the -dev package. */
function hasAppIndicator() {
  return (
    succeeds("pkg-config", ["--exists", "ayatana-appindicator3-0.1"]) ||
    succeeds("pkg-config", ["--exists", "appindicator3-0.1"])
  );
}

function hasMsvc() {
  const vswhere = join(
    process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
    "Microsoft Visual Studio",
    "Installer",
    "vswhere.exe",
  );
  if (!existsSync(vswhere)) return false;
  const found = spawnSync(
    vswhere,
    [
      "-latest",
      "-products",
      "*",
      "-requires",
      "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
      "-property",
      "installationPath",
    ],
    { encoding: "utf8" },
  );
  return found.status === 0 && found.stdout.trim().length > 0;
}

// --------------------------------------------------------------- helpers

/** The lock address, checked like the core's `config.rs`; `null` for none. */
function lockedPlatformUrl() {
  const raw = process.env.UNIAIKIT_PLATFORM_URL?.trim();
  if (!raw) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    fail(`UNIAIKIT_PLATFORM_URL is not a web address: ${raw}`);
  }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    fail("UNIAIKIT_PLATFORM_URL must use https:// (http:// only for this computer).");
  }
  return raw.replace(/\/+$/, "");
}

/** The environment for `tauri build`: never an empty UNIAIKIT_PLATFORM_URL. */
function buildEnv() {
  const childEnv = { ...process.env };
  delete childEnv.UNIAIKIT_PLATFORM_URL;
  if (platformUrl) childEnv.UNIAIKIT_PLATFORM_URL = platformUrl;
  return childEnv;
}

function isDebug() {
  return tauriArgs.includes("--debug") || tauriArgs.includes("-d");
}

function succeeds(command, args) {
  const result = spawnSync(command, args, { stdio: "ignore" });
  return result.status === 0;
}

function run(command, args, label, childEnv = process.env) {
  console.log(`\n> ${label}`);
  const result = spawnSync(command, args, {
    cwd: ROOT,
    env: childEnv,
    stdio: "inherit",
    // npx is a .cmd shim on Windows; everything else runs without a shell,
    // so arguments with spaces stay whole.
    shell: IS_WINDOWS && command === "npx",
  });
  if (result.status !== 0) fail(`${command} failed (exit ${result.status ?? result.signal}).`);
}

function reportInstaller(dir) {
  const installers = existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => name.toLowerCase().endsWith(".exe"))
        .map((name) => join(dir, name))
        .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
    : [];
  if (installers.length === 0) fail(`No installer found in ${relative(ROOT, dir) || dir}.`);
  const [newest] = installers;
  const megabytes = (statSync(newest).size / 1024 / 1024).toFixed(1);
  console.log(`\nInstaller: ${relative(ROOT, newest)} (${megabytes} MB)`);
  console.log("Not code-signed: SmartScreen warns on first start.");
}

function fail(message) {
  console.error(`\n${message}`);
  process.exit(1);
}

function readUsage() {
  return [
    "Usage: npm run app:build:windows [-- [--docker] [--check] [tauri build args]]",
    "",
    "  (no flag)  Windows: native MSVC build. Linux/macOS: cross build with cargo-xwin.",
    "  --docker   Cross build inside build/windows-cross.Dockerfile; needs only Docker.",
    "  --check    Only check the prerequisites for the chosen mode.",
    "  --debug    (passed to tauri build) A debug build; faster, larger.",
    "",
    "UNIAIKIT_PLATFORM_URL=https://kit.example.org locks the build to one instance.",
  ].join("\n");
}
