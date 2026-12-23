# Releasing

How a new version reaches installed apps, and how the signing key that makes
it possible is kept. The design and its rules are in
[architecture: Updates](architecture.md#updates).

## How Updates Work

Each installed app asks
`https://github.com/IngoKl/uniaikit-ai-tools-desktop/releases/latest/download/latest.json`
on the schedule in [architecture: Updates](architecture.md#updates). `latest.json` names the newest
version, its release notes, the installer's URL and the installer's
signature. If the version is newer than the app's own (or the same version,
published later than the app's own release), the app shows a toast
and Einstellungen → Updates offers „Jetzt aktualisieren“. The app downloads
the installer, checks its signature against the public key built into the
app (`plugins.updater.pubkey` in `src-tauri/tauri.conf.json`), and runs it.
The installer replaces the app and starts it again.

A release on GitHub is therefore three files:

| File                                   | What it is                                                        |
| -------------------------------------- | ----------------------------------------------------------------- |
| `UniAiKit_<version>_x64-setup.exe`     | The NSIS installer, also what new users download                  |
| `UniAiKit_<version>_x64-setup.exe.sig` | Its minisign signature                                            |
| `latest.json`                          | What the updater reads; holds the signature and the installer URL |

`releases/latest` is the newest release that is neither a draft nor a
pre-release. Publishing one is what updates every installed app.

Locked builds never update from here ([architecture: Updates](architecture.md#updates)); whoever hands them out ships their updates.

## The Secrets

There is one secret: the **updater signing key**, a minisign private key
protected by a password. Its public half is in `tauri.conf.json` and in every
installed app.

| What             | Where it lives                                                   | In git? |
| ---------------- | ---------------------------------------------------------------- | ------- |
| Private key      | `~/.tauri/uniaikit-desktop.key` on the machine that made it      | Never   |
| Key password     | `~/.tauri/uniaikit-desktop.key.password` on that machine         | Never   |
| Public key       | `~/.tauri/uniaikit-desktop.key.pub` and `plugins.updater.pubkey` | Yes     |
| Key, for CI      | GitHub secret `TAURI_SIGNING_PRIVATE_KEY` (the key file's text)  | Never   |
| Password, for CI | GitHub secret `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`               | Never   |

`.gitignore` already keeps `*.key` and `.env*` out of the repository, but the
key never belongs in the working tree at all.

### Why It Matters

- **Whoever has the key and the password can ship code to every installed
  app.** An installer signed with it is installed without question. Treat it
  like a production deploy credential.
- **Whoever loses the key can never update the installed apps again.** The
  public key is built into each app. A new key means a new app version that
  every person has to download and install by hand. Keep a backup.

### Back Up the Key

Copy all three files from `~/.tauri/` into the team's password manager or
another encrypted store that more than one person can open. Keep the key and
its password as separate entries if the store allows it. Check that the
backup opens before you rely on it.

### Set Up the GitHub Secrets (Once)

The **Release** workflow (`.github/workflows/release.yml`) signs in CI. It
reads the key from a GitHub **environment** called `release`, so only jobs
that name that environment can see it:

1. On GitHub: _Settings → Environments → New environment_, name it
   `release`.
2. In that environment, under _Deployment branches and tags_, choose
   _Selected branches and tags_ and add `main`.
3. Optional but recommended: under _Required reviewers_, add yourself (or
   whoever approves releases). Each release run then waits for that person's
   approval before it can read the key.
4. Still in the environment, add two _Environment secrets_:
   - `TAURI_SIGNING_PRIVATE_KEY`: the full text of
     `~/.tauri/uniaikit-desktop.key`.
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: the text of
     `~/.tauri/uniaikit-desktop.key.password`.

With the GitHub CLI, from a shell that can read the key files:

```bash
gh api -X PUT repos/IngoKl/uniaikit-ai-tools-desktop/environments/release
gh secret set TAURI_SIGNING_PRIVATE_KEY --env release \
  --repo IngoKl/uniaikit-ai-tools-desktop < ~/.tauri/uniaikit-desktop.key
gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD --env release \
  --repo IngoKl/uniaikit-ai-tools-desktop < ~/.tauri/uniaikit-desktop.key.password
```

(The branch rule and reviewers are easiest to set in the web UI.) Don't add
the key as a plain repository secret: every workflow on every branch could
read it then.

The workflow also guards the key itself. It runs only on `main`. Checkout
keeps no token in `.git/config`, so a dependency's install script cannot push
with it. The third-party actions are pinned to a commit. The job that holds
the key starts only after the CI gates (`.github/workflows/ci.yml`) passed on
the commit it builds.

### Signing on Your Own Machine

`npm run release:build` signs with whatever these two variables hold:

```bash
# Git Bash
export TAURI_SIGNING_PRIVATE_KEY=~/.tauri/uniaikit-desktop.key        # a path or the key's text
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$(cat ~/.tauri/uniaikit-desktop.key.password)"
```

```powershell
# PowerShell
$env:TAURI_SIGNING_PRIVATE_KEY = "$HOME\.tauri\uniaikit-desktop.key"
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = Get-Content "$HOME\.tauri\uniaikit-desktop.key.password" -Raw
```

Set them only in the shell you release from, not in your profile or a `.env`
file. A plain `npm run app:build` needs neither: only the release config
(`src-tauri/tauri.updater.conf.json`) produces signatures.

### If the Key Leaks

Assume someone can ship code to every installed app:

1. Remove both secrets from the `release` environment, and delete the key
   files wherever they were copied.
2. Generate a new key pair
   (`npx tauri signer generate -w ~/.tauri/uniaikit-desktop.key`), put the new
   public key into `plugins.updater.pubkey` and the new secrets into GitHub.
3. Release a new version signed with the **old** key, if you still have it,
   so installed apps take the new public key with it. Every release after
   that uses the new key.
4. If the old key is gone or must not be used again, installed apps cannot be
   moved over. Tell people to download and install the new version by hand.

### If the Key Is Lost

Same as steps 2 and 4 above. Installed apps keep working but never update
again until they are reinstalled.

## Making a Release

1. Raise `version` in `package.json`, `package-lock.json` (the two
   `uniaikit-desktop` entries at the top) and `src-tauri/Cargo.toml`. Run
   `npm run check`, commit and push to `main`.
2. Release, either way:
   - **In CI:** _Actions → Release → Run workflow_ on `main`. Optionally type
     release notes, and tick _draft_ to look at it first. The workflow runs CI's
     gates first and builds nothing if one fails.
   - **Locally (Windows):** nothing runs the gates for you, so release only
     after `npm run check` passed. Set the two variables above, then

     ```bash
     npm run release:build -- --notes notes.txt   # signed installer + .sig + latest.json
     npm run release:publish                      # gh release create v<version>
     npm run release:publish -- --draft           # or a draft first
     ```

3. A draft does nothing until you publish it on GitHub. A published release
   reaches installed apps at their next check, within 12 hours or at their
   next start.

The script refuses:

- a locked build (`UNIAIKIT_PLATFORM_URL` set);
- a build from a working tree with uncommitted or untracked files;
- a build whose license notices are out of date (`npm run notices`);
- a version that already has a release, or is not newer than the latest one.
  It would become „latest“ and hold everyone on it;
- publishing when `HEAD` is no longer the commit that was built, or when
  that commit is not pushed, because the tag must point at the code inside
  the installer. `release:build` records the commit in `latest.commit` beside
  `latest.json`; if you committed since, build again.

### Publishing a Version Again

To ship a fix without a new version number, build again and publish with
`--replace` (in CI: tick _replace_). It deletes the latest release and its
tag and creates them anew on the current commit. Installed apps on that
version update because the new `pub_date` is later than the one baked into
their build. Only the latest release can be replaced, never as a draft.
Apps built before the date comparison (0.5.0 as first released) compare
versions only and do not take a replaced release.

The old release is deleted before the new one is uploaded. If the upload
fails, the version before it is the latest again, so publish once more
**without** `--replace` (in CI: untick _replace_). If GitHub shows a draft of
that version, delete it first.

The release notes go into `latest.json` (the app shows them as plain text)
and onto the GitHub release, so both say the same.

## The Platform's Version Gate

Each UniAiKit instance has an oldest allowed app version (admin panel →
Desktop → „Älteste erlaubte Version“, `desktop_min_client_version`) and a
latest version it points to. An app below the minimum is refused with
`426 client_outdated`. Keep the minimum at or below the version you release,
and raise it only once people have had time to update.

## Privacy

Every unlocked installation contacts GitHub about every 12 hours and on
start. GitHub sees the request's IP address; the app sends no account, instance
or device data. Mention this where an institution documents the app's
data flows.
