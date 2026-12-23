// Collects the license texts of everything the Windows installer ships into
// src-tauri/resources/THIRD_PARTY_NOTICES.txt, which the installer carries and
// Einstellungen > Über opens.
//
//   npm run notices         # write the file
//   npm run notices:check   # fail when it is out of date (part of npm run check)
//
// Sources: the npm production packages of package-lock.json (from
// node_modules), the crates that are linked into the Windows build (cargo
// metadata, from the cargo registry), and scripts/notices/: the speech models,
// DLLs and fonts, what is compiled into those, and the texts of packages that
// publish no license file.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { THIRD_PARTY_NOTICES } from "../src/features/settings/thirdPartyNotices.ts";

const TARGET = "x86_64-pc-windows-msvc";
export const NOTICES_PATH = "src-tauri/resources/THIRD_PARTY_NOTICES.txt";

const LICENSE_FILE = /^(licen[sc]e|copying|copyright|notice|unlicense)/i;
const SOURCE_FILE = /\.(rs|[cm]?[jt]sx?|json)$/i;

/**
 * The license and notice files a package publishes, in a stable order. With
 * `nested`, also those of the code it vendors in subdirectories.
 */
export function licenseFiles(dir, { nested = false } = {}) {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const path = join(dir, entry.name);
      if (!LICENSE_FILE.test(entry.name) || SOURCE_FILE.test(entry.name)) {
        return nested && entry.isDirectory() ? licenseFiles(path, { nested }) : [];
      }
      if (!entry.isDirectory()) return [path];
      return readdirSync(path)
        .sort()
        .map((name) => join(path, name));
    })
    .sort();
}

/** What `package-lock.json` installs for production, read from `node_modules`. */
export function npmPackages(lock, root) {
  const packages = new Map();
  for (const [path, locked] of Object.entries(lock.packages)) {
    if (!path || locked.dev || locked.devOptional) continue;
    const dir = join(root, path);
    const name = path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
    const manifest = existsSync(join(dir, "package.json"))
      ? JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))
      : undefined;
    if (manifest?.version !== locked.version) {
      throw new Error(
        `${path} is not installed as locked (${locked.version}). Run npm ci and try again.`,
      );
    }
    packages.set(`${name}@${locked.version}`, {
      key: `npm:${name}`,
      name,
      version: locked.version,
      license: manifest.license ?? locked.license,
      url: `https://www.npmjs.com/package/${name}/v/${locked.version}`,
      files: licenseFiles(dir),
    });
  }
  return [...packages.values()];
}

/**
 * The crates whose code ends up in the app: what the root reaches over normal
 * dependencies. Build and dev dependencies and procedural macros run only
 * while building.
 */
export function shippedCrates(metadata) {
  const packages = new Map(metadata.packages.map((p) => [p.id, p]));
  const nodes = new Map(metadata.resolve.nodes.map((n) => [n.id, n]));
  const shipped = new Set();
  const queue = [metadata.resolve.root];
  while (queue.length > 0) {
    for (const dependency of nodes.get(queue.pop()).deps) {
      const crate = packages.get(dependency.pkg);
      if (
        shipped.has(crate) ||
        !dependency.dep_kinds.some(({ kind }) => kind === null) ||
        crate.targets.some(({ kind }) => kind.includes("proc-macro"))
      ) {
        continue;
      }
      shipped.add(crate);
      queue.push(dependency.pkg);
    }
  }
  return [...shipped];
}

function cargoPackages(root) {
  const metadata = execFileSync(
    "cargo",
    [
      "metadata",
      "--format-version=1",
      "--locked",
      `--filter-platform=${TARGET}`,
      "--manifest-path=src-tauri/Cargo.toml",
    ],
    { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  );
  return shippedCrates(JSON.parse(metadata)).map((crate) => {
    const dir = dirname(crate.manifest_path);
    const named = crate.license_file ? [resolve(dir, crate.license_file)] : [];
    return {
      key: `cargo:${crate.name}`,
      name: crate.name,
      version: crate.version,
      license: crate.license ?? "see text",
      url: `https://crates.io/crates/${crate.name}/${crate.version}`,
      files: [...new Set([...licenseFiles(dir), ...named])],
      // Crates compile in vendored code (zstd in zstd-sys, fiat-crypto in ring).
      vendored: licenseFiles(dir, { nested: true }),
    };
  });
}

/** The same text whatever the line endings and padding of its file. */
function normalize(text) {
  return text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/^\n+|\n+$/g, "");
}

const byCodePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The notices file: every component with its license and source, then every
 * distinct text once, with the components it belongs to.
 */
export function renderNotices(components) {
  const sorted = [...components].sort(
    (a, b) =>
      byCodePoint(a.name.toLowerCase(), b.name.toLowerCase()) ||
      byCodePoint(a.version ?? "", b.version ?? ""),
  );
  const texts = new Map();
  const index = sorted.map((component) => {
    const title = [component.name, component.version].filter(Boolean).join(" ");
    const numbers = component.texts.map((raw) => {
      const text = normalize(raw);
      if (!texts.has(text)) texts.set(text, { number: texts.size + 1, users: [] });
      const { number, users } = texts.get(text);
      users.push(title);
      return `[${number}]`;
    });
    return `${title}\n  ${component.license}, ${component.url}\n  Texts: ${numbers.join(" ")}`;
  });
  const sections = [...texts].map(
    ([text, { number, users }]) =>
      `${"=".repeat(78)}\n[${number}] ${users.join(", ")}\n${"=".repeat(78)}\n\n${text}`,
  );
  return [
    "THIRD-PARTY NOTICES",
    "UniAiKit Desktop ships or downloads the components below. Each is listed with\nits license, the address of its source code (this also applies to the\ncomponents under the Mozilla Public License 2.0) and the numbers of its\nlicense texts further down.",
    ...index,
    ...sections,
    "",
  ].join("\n\n");
}

/** Everything to list for the checkout at `root`, with its texts read. */
function collect(root) {
  const config = JSON.parse(readFileSync(join(root, "scripts/notices/components.json"), "utf8"));
  const stored = (name) => join(root, "scripts/notices/texts", name);
  const read = (files) => files.map((file) => readFileSync(file, "utf8"));
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  const missing = [];

  const packages = [...npmPackages(lock, root), ...cargoPackages(root)].map((found) => {
    const files = found.files.length
      ? found.files
      : (config.withoutLicenseFile[found.key] ?? []).map(stored);
    if (files.length === 0) missing.push(`${found.key} ${found.version} (${found.license})`);
    return { ...found, texts: read([...new Set([...files, ...(found.vendored ?? [])])]) };
  });
  const listed = THIRD_PARTY_NOTICES.map((notice) => {
    const files = config.listed[notice.name] ?? [];
    if (files.length === 0) missing.push(notice.name);
    return { ...notice, texts: read(files.map(stored)) };
  });
  const linked = config.linked.map((entry) => ({ ...entry, texts: read(entry.texts.map(stored)) }));

  if (missing.length > 0) {
    throw new Error(
      `No license text for:\n  ${missing.sort().join("\n  ")}\n` +
        "Put the project's own text into scripts/notices/texts/ and name it in scripts/notices/components.json.",
    );
  }
  return [...packages, ...listed, ...linked];
}

// Node names a module by its real path; the command line may go through a link.
if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  const root = resolve(import.meta.dirname, "..");
  const path = join(root, NOTICES_PATH);
  let notices;
  try {
    notices = renderNotices(collect(root));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
  if (!process.argv.includes("--check")) {
    writeFileSync(path, notices);
    console.log(`Wrote ${NOTICES_PATH}.`);
  } else if (!existsSync(path) || readFileSync(path, "utf8") !== notices) {
    console.error(`${NOTICES_PATH} is out of date. Run: npm run notices`);
    process.exit(1);
  } else {
    console.log("Third-party notices are up to date.");
  }
}
