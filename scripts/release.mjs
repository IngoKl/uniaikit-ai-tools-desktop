// Builds and publishes a release the app's updater can read
// (docs/architecture.md#updates, docs/releasing.md).
//
//   npm run release:build      # signed NSIS installer + .sig + latest.json
//   npm run release:publish    # GitHub release v<version> with those three files
//
// The version is package.json's (tauri.conf.json reads it from there). The
// updater reads
//   https://github.com/<repo>/releases/latest/download/latest.json
// (`plugins.updater.endpoints` in tauri.conf.json), so the newest release
// that is not a draft or pre-release is what every installed app updates to.
//
// Signing: TAURI_SIGNING_PRIVATE_KEY (the key itself or a path to it) and
// TAURI_SIGNING_PRIVATE_KEY_PASSWORD. The public half is
// `plugins.updater.pubkey`; an installer signed with another key is refused
// by every installed app. Lose the key and the installed apps can no longer
// be updated: keep it backed up, never in the repository.
//
// Options:
//   build --notes <file>   release notes, plain text: they go into latest.json
//                          (the app shows them) and publish takes them from
//                          there for GitHub, so both say the same; default
//                          "UniAiKit Desktop <version>"
//   publish --draft        publish as a draft (the updater ignores drafts)
//   publish --replace      publish the latest release's version again: its
//                          release and tag are deleted and made anew from
//                          this build. Installed apps on that version take it
//                          because its pub_date is later than their own.
//
// The updater also compares publication dates (src-tauri/src/updater.rs):
// build bakes the instant it writes as latest.json's pub_date into the app
// as UNIAIKIT_RELEASE_DATE (Unix seconds), so an app never sees its own
// release as newer, and a later release of the same version is.
//
// The tag must name the code inside the installer: build refuses uncommitted
// changes and records the commit it built in `latest.commit` beside
// latest.json (not uploaded), and publish tags that commit, only while it is
// still HEAD and GitHub has it.
//
// publish also refuses a version that is not newer than the latest release (it
// would become "latest" and hold everyone back) unless --replace republishes
// exactly that version.
//
// A build locked to one instance (UNIAIKIT_PLATFORM_URL) is never released
// here: it does not update itself, and its installer must not become the
// public one.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const TARGET = "x86_64-pc-windows-msvc";
const PLATFORM_KEY = "windows-x86_64";
const USAGE =
  "Usage: node scripts/release.mjs build [--notes <file>] | publish [--draft] [--replace]";

/** Why a release was not built or published. */
export class ReleaseError extends Error {}

/**
 * Runs one command of this script on the checkout at `root`. `exec(cmd, args,
 * { show })` runs a program there and answers `{ status, stdout }`; with
 * `show` its output goes to the console instead.
 */
export function release(argv, { root, env, exec }) {
  const [command, ...rest] = argv;
  if (command !== "build" && command !== "publish") fail(USAGE);
  const options = parseOptions(command, rest);
  const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
  const bundleDir = join(targetDir(root, env), TARGET, "release", "bundle", "nsis");
  const installerName = `UniAiKit_${version}_x64-setup.exe`;
  const installer = join(bundleDir, installerName);
  const context = {
    root,
    env,
    exec,
    options,
    version,
    tag: `v${version}`,
    repo: releaseRepo(root),
    bundleDir,
    installerName,
    installer,
    signature: `${installer}.sig`,
    manifest: join(bundleDir, "latest.json"),
    builtCommit: join(bundleDir, "latest.commit"),
  };
  if (command === "build") build(context);
  else publish(context);
}

// ------------------------------------------------------------------ build

function build(context) {
  const { root, env, tag, repo, installer, signature, manifest, builtCommit } = context;
  if (env.UNIAIKIT_PLATFORM_URL?.trim()) {
    fail("UNIAIKIT_PLATFORM_URL is set: a locked build is never a public release.");
  }
  if (!env.TAURI_SIGNING_PRIVATE_KEY) {
    fail(
      "TAURI_SIGNING_PRIVATE_KEY is not set (the updater key or a path to it); see docs/releasing.md.",
    );
  }
  const changes = context.exec("git", ["status", "--porcelain"]);
  if (changes.status !== 0 || changes.stdout.trim()) {
    fail("The working tree has uncommitted changes. Commit or remove them, then build.");
  }
  const commit = output(context, "git", ["rev-parse", "HEAD"]);
  if (!commit) fail("Cannot read the commit to build (git rev-parse HEAD).");
  // A build that fails halfway must leave nothing to publish.
  for (const file of [manifest, builtCommit]) rmSync(file, { force: true });
  // The installer carries the license texts of what is built into it.
  run(context, "node", ["scripts/third-party-notices.mjs", "--check"]);
  console.log(`Release ${tag} for ${repo}`);
  // One instant for the app and for latest.json, whole seconds as pub_date has.
  const published = Math.floor(Date.now() / 1000);
  env.UNIAIKIT_RELEASE_DATE = String(published);
  run(context, "node", [
    "scripts/build-windows.mjs",
    "--config",
    "src-tauri/tauri.updater.conf.json",
  ]);
  for (const file of [installer, signature]) {
    if (!existsSync(file)) fail(`Missing after the build: ${relative(root, file)}`);
  }
  writeFileSync(manifest, `${JSON.stringify(updateManifest(context, published), null, 2)}\n`);
  writeFileSync(builtCommit, `${commit}\n`);
  console.log("\nRelease files:");
  for (const file of [installer, signature, manifest]) console.log(`  ${relative(root, file)}`);
  console.log("\nNext: npm run release:publish");
}

/** The updater's `latest.json` (tauri-plugin-updater's static format). */
function updateManifest(context, published) {
  const { version, signature, repo, tag, installerName } = context;
  return {
    version,
    notes: releaseNotes(context),
    pub_date: new Date(published * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"),
    platforms: {
      [PLATFORM_KEY]: {
        signature: readFileSync(signature, "utf8").trim(),
        url: `https://github.com/${repo}/releases/download/${tag}/${installerName}`,
      },
    },
  };
}

// ---------------------------------------------------------------- publish

function publish(context) {
  const { root, options, version, tag, repo, bundleDir } = context;
  const { installer, signature, manifest, builtCommit } = context;
  for (const file of [installer, signature, manifest, builtCommit]) {
    if (!existsSync(file))
      fail(`Missing: ${relative(root, file)}. Run npm run release:build first.`);
  }
  const built = JSON.parse(readFileSync(manifest, "utf8"));
  if (built.version !== version) {
    fail(`latest.json is for ${built.version}, package.json says ${version}. Build again.`);
  }
  const exists = context.exec("gh", ["release", "view", tag, "--repo", repo]).status === 0;
  if (exists && !options.replace) {
    fail(
      `${repo} already has a release ${tag}. Raise the version in package.json, or publish it again with --replace.`,
    );
  }
  const latest = output(context, "gh", [
    "release",
    "view",
    "--repo",
    repo,
    "--json",
    "tagName",
    "--jq",
    ".tagName",
  ]);
  if (options.replace) {
    // Deleting the live release for a draft would leave the previous one as "latest".
    if (options.draft) fail("--replace cannot publish a draft: the live release would be gone.");
    if (latest !== tag) {
      fail(
        `--replace republishes the latest release only; that is ${latest || "none"}, not ${tag}.`,
      );
    }
  } else if (latest && !isNewer(version, latest.replace(/^v/, ""))) {
    fail(
      `${version} is not newer than the latest release ${latest}; installed apps would not take it.`,
    );
  }
  // Tags the commit that was built; GitHub must have it, or the tag would point elsewhere.
  const commit = readFileSync(builtCommit, "utf8").trim();
  if (commit !== output(context, "git", ["rev-parse", "HEAD"])) {
    fail(`The installer was built from ${commit}, which is not the current commit. Build again.`);
  }
  if (!output(context, "git", ["branch", "--remotes", "--contains", commit])) {
    fail("The built commit is not pushed. Push it, then publish.");
  }
  if (exists) {
    // Only now, after every check: the old release and its tag go, the new one takes the tag.
    run(context, "gh", ["release", "delete", tag, "--repo", repo, "--cleanup-tag", "--yes"]);
  }
  const notesFile = join(bundleDir, "release-notes.md");
  writeFileSync(notesFile, `${built.notes ?? `UniAiKit Desktop ${version}`}\n`);
  const args = [
    "release",
    "create",
    tag,
    installer,
    signature,
    manifest,
    "--repo",
    repo,
    "--title",
    `UniAiKit Desktop ${version}`,
    "--notes-file",
    notesFile,
    "--target",
    commit,
  ];
  if (options.draft) args.push("--draft");
  try {
    run(context, "gh", args);
  } catch (error) {
    if (!exists || !(error instanceof ReleaseError)) throw error;
    fail(
      `${error.message}\nThe old release ${tag} is already deleted, so the version before it is the latest again. ` +
        `Publish again without --replace (in the Release workflow: untick "replace"). ` +
        `If GitHub shows a draft ${tag}, delete it first.`,
    );
  }
  console.log(
    options.draft
      ? `\nDraft ${tag} created; installed apps see it once it is published.`
      : `\nPublished ${tag}: installed apps find it at their next check.`,
  );
}

// ---------------------------------------------------------------- helpers

function parseOptions(command, args) {
  const parsed = { notes: undefined, draft: false, replace: false };
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--draft" && command === "publish") parsed.draft = true;
    else if (args[i] === "--replace" && command === "publish") parsed.replace = true;
    else if (args[i] === "--notes" && command === "build") parsed.notes = args[++i];
    else fail(`Unknown option for ${command}: ${args[i]}`);
  }
  return parsed;
}

function releaseNotes({ options, version }) {
  const written = options.notes ? readFileSync(resolve(options.notes), "utf8").trim() : "";
  return written || `UniAiKit Desktop ${version}`;
}

/** Whether `a` comes after `b` (major.minor.patch; a pre-release counts as its core). */
function isNewer(a, b) {
  const parts = (v) => v.split(/[-+]/)[0].split(".").map(Number);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i += 1) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
}

/** `owner/name` from the updater endpoint, so the two never disagree. */
function releaseRepo(root) {
  const config = JSON.parse(readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8"));
  const endpoint = config.plugins?.updater?.endpoints?.[0] ?? "";
  const match =
    /^https:\/\/github\.com\/([^/]+\/[^/]+)\/releases\/latest\/download\/latest\.json$/.exec(
      endpoint,
    );
  if (!match) fail(`The updater endpoint is not a GitHub latest.json: ${endpoint}`);
  return match[1];
}

function targetDir(root, env) {
  return env.CARGO_TARGET_DIR ? resolve(env.CARGO_TARGET_DIR) : join(root, "src-tauri", "target");
}

/** A program's trimmed output, or "" when it failed. */
function output({ exec }, cmd, args) {
  const result = exec(cmd, args);
  return result.status === 0 ? result.stdout.trim() : "";
}

function run({ exec }, cmd, args) {
  console.log(`\n> ${cmd} ${args.join(" ")}`);
  const result = exec(cmd, args, { show: true });
  if (result.status !== 0) fail(`${cmd} failed (exit ${result.status}).`);
}

function fail(message) {
  throw new ReleaseError(message);
}

// -------------------------------------------------------------- command line

// Node names a module by its real path; the command line may go through a link.
if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  const root = resolve(import.meta.dirname, "..");
  const exec = (cmd, args, { show = false } = {}) => {
    const result = spawnSync(cmd, args, {
      cwd: root,
      encoding: "utf8",
      stdio: show ? "inherit" : "pipe",
    });
    return { status: result.status ?? result.signal, stdout: result.stdout ?? "" };
  };
  try {
    release(process.argv.slice(2), { root, env: process.env, exec });
  } catch (error) {
    if (!(error instanceof ReleaseError)) throw error;
    console.error(`\n${error.message}`);
    process.exit(1);
  }
}
