# Security

## Reporting a vulnerability

**Do not open a public issue for a vulnerability or an exploit.**

Use GitHub's **Private Vulnerability Reporting / Security Advisories** for this repository:

- https://github.com/lolcaken/LarpCord/security/advisories/new

If GitHub reporting is unavailable, contact the maintainers privately through the [LarpCord Discord](https://discord.gg/larpcord) and ask for a security contact before sharing details.

Include:

- what an attacker can do and who is affected,
- the exact version, platform and Discord build,
- reproduction steps or a proof of concept,
- any suggested fix or mitigation.

Maintainers will acknowledge the report as soon as possible, keep the discussion private while a fix is prepared, and credit reporters in the advisory unless they ask to stay anonymous. Please give us a reasonable window to ship a fix before public disclosure.

## Supported versions

| Version | Supported |
|---|---|
| `4.1.x` | Yes — active security fixes |
| `4.0.x` and older | No — upgrade to the latest release |

Only releases from [`lolcaken/LarpCord`](https://github.com/lolcaken/LarpCord/releases) are supported. Forks, modified builds and third-party plugin bundles are outside this policy.

## Security posture

LarpCord runs inside a logged-in Discord client, so it is treated as security-sensitive code, not a cosmetic mod.

### Update integrity

- Every release has a signed `version.json` (ECDSA P-256). The client verifies the signature before trusting any field.
- Each update file is checked against its own SHA-256 from the signed manifest.
- The boot guard restores the previous release after repeated failed starts, and safe mode starts without plugins.
- The installer only writes payload files whose hashes were embedded when the installer was built, so a file dropped next to it cannot be installed under a trusted name.
- Half-finished updates are journaled and undone at the next start; settings use durable atomic writes with a last-good backup.

### Renderer and IPC isolation

- The Discord page is untrusted input. The preload exposes the native API only to Discord's own origins.
- Every `invoke` call goes through `handleIpc`, which re-checks the sending frame even if a page somehow reached the preload.
- CSP overrides are explicit, per-domain and visible in settings; no wildcard origin is added silently.
- Programs are launched by full path, and IPC payloads are validated in the main process.

### Local data

- Theme names and paths are checked against traversal and Windows device names.
- Logs redact tokens, keys and sensitive URL parameters.
- Settings marked `sensitive` stay out of exports and cloud sync.
- Network helpers reject loopback, link-local and LAN addresses at connect time, so DNS rebinding cannot turn an allowed hostname into a request into this PC.

### Dependency and build hygiene

- The lockfile is enforced, install scripts are allowlisted, and new dependency releases are held back before adoption.
- Release builds run the security, chunk, quality and mutation tests in CI.
- Release signing keys are never committed. The only key material in the repository is the public verification key at `src/main/updater/updateKey.pem`.

## Threat model

### Who we defend against

| Attacker | What they control | Example |
|---|---|---|
| Another Discord user | Messages, embeds, attachments, profiles | A crafted link or archive sent in a DM |
| A malicious theme or CSS file | Styles, theme metadata, header links | A theme whose metadata link runs script |
| A remote service a plugin talks to | API responses | A review or badge API serving a hostile link |
| A hostile network or DNS server | Traffic and name resolution | Rebinding a hostname to `127.0.0.1` |
| Someone with a tampered download | Update server or mirror | A swapped update file |

### What we do not defend against

- **Code already running as the user.** Malware on the PC can read anything LarpCord can.
- **Plugins the user enables.** They run with LarpCord's access; a plugin is trusted once it ships.
- **A compromised release key.** It could sign malicious updates. Keep the key offline and backed up.
- **Upstream Discord or a third-party plugin's own bugs**, unless LarpCord's integration makes the impact worse.

### Boundaries

```text
Discord page (renderer)          untrusted input arrives here
        |
        |  preload: only Discord origins receive the native API
        v
handleIpc: sender frame checked on every call
        |
        v
Main process and plugin natives  full access to the PC
```

Each boundary assumes the one before it failed.

## What protects what

| Threat | Protection | Tested by |
|---|---|---|
| Swapped or tampered update | Signed manifest, SHA-256 per file | `test/security.mjs` |
| File planted next to the installer | Embedded payload hashes checked by the installer | installer self-test |
| Release that breaks on start | Previous version kept and restored after failed loads | `test/security.mjs` |
| Crash or power cut during an update | On-disk journal; half-finished swap undone | `test/security.mjs` |
| Settings lost in a crash | Atomic writes with `fsync`, last-good backup | `test/security.mjs` |
| Page reaching native code | Origin check in preload and on every IPC call | `test/security.mjs` |
| Requests into this PC or the LAN | Connect-time address checks; embedded IPv4 blocked | `test/security.mjs` |
| Script in links and hrefs | Shared protocol check for web and desktop | `test/security.mjs`, `test/fuzz.mjs` |
| Files written outside their folder | Path and Windows device-name checks | `test/security.mjs`, `test/fuzz.mjs` |
| Planted `powershell.exe` | Programs run by full path, enforced by lint | `scripts/eslint/larpcordRules.mjs` |
| Secrets in logs and backups | Log redaction; sensitive settings excluded from exports/sync | `test/security.mjs`, lint |
| Zip bombs and oversized replies | Limits that do not trust server-declared sizes | `test/security.mjs` |
| Hostile dependency update | Locked versions, install-script allowlist, delayed adoption | `pnpm-workspace.yaml`, CI |

`test/mutation.mjs` disables each check in turn to prove the tests notice when a protection is removed.

## Verifying a release

Every release can be rebuilt from source and compared byte for byte. Check out the release's source tag, download its `version.json`, then run:

```bash
node scripts/verifyReproducible.mjs --release version.json
```

The installer is not code-signed, so Windows and macOS will warn. Verify it against `installerSha256` in the signed `version.json`; the same value is served as `LarpCordInstaller.exe.sha256`.

## Related documents

- [README.md](README.md)
- [CONTRIBUTING.md](CONTRIBUTING.md)
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
