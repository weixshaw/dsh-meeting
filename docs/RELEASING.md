# Releasing

Releases are prepared on macOS and published to npm and GitHub. There is no
release script in this repository any more; the steps it used to run are the
checklist below. The machine needs Node, pnpm, an authenticated `gh` CLI and an
npm login (or `NPM_TOKEN` in the environment for `npm publish`).

1. Check the tree is clean and the gate passes: `pnpm check`. The offline suite
   includes a bundle-freshness test, so rebuild with `pnpm build:client` first if
   anything under `src/client/` changed.
2. Bump the version in `package.json` (a prerelease such as `0.9.4-asr.1` is
   published as a prerelease tag and does not become `latest`), commit, push.
3. If anything under `sidecar/macos/`'s Swift sources changed, run the
   `macos-sidecars` GitHub Actions workflow: its `macos-15-intel` runner
   cross-compiles the universal `.app` bundles, signs them and optionally
   notarizes them. Download the artifact, unpack it and commit the files under
   `sidecar/macos/`, including the refreshed `macos-manifest.json`. For a local
   iteration, `scripts/build-macos-sidecars.sh` builds both bundles on this
   machine and refreshes the manifest the same way; `MACOS_SIDECAR_ONLY=MeetingOverlay`
   rebuilds one helper and keeps the other's signature intact.
4. Pack, repair the modes and publish:
   ```sh
   pnpm pack
   node tools/fix-pack-modes.mjs dsh-meeting-plugin-<version>.tgz
   npm publish dsh-meeting-plugin-<version>.tgz
   ```
   A pack made on Windows writes every entry as 0644; `fix-pack-modes.mjs` restores
   the executable bits on the macOS bundle directories and their `Contents/MacOS/*`
   entries, and leaves everything else byte-for-byte alone, so run it wherever the
   pack was made.
5. Tag the commit (`v<version>`), push the tag and create the GitHub release
   with the versioned tarball attached and a copy named `dsh-meeting-plugin.tgz`:
   ```sh
   git tag -a v<version> -m "v<version>" && git push <remote> v<version>
   cp dsh-meeting-plugin-<version>.tgz dsh-meeting-plugin.tgz
   gh release create v<version> dsh-meeting-plugin-<version>.tgz dsh-meeting-plugin.tgz --notes "..."
   ```
6. Check what was published: the registry version (`npm view dsh-meeting-plugin version`),
   the registry tarball's sidecar hashes against `macos-manifest.json`, and the release asset URLs.

A bundle whose binaries differ from the SHA-256 hashes in its manifest is rejected
by the host, so the manifest and the `.app` bundles are always committed together.

The macOS helper handshake is manifest `protocol: 2`. Bundles with a lower protocol are disabled by the host until rebuilt by the `macos-sidecars` workflow.

## macOS signing

The workflow is defined in `.github/workflows/macos-sidecars.yml`. Configure these repository secrets only when signed and notarized builds are required:

| Secret | Contents |
|---|---|
| `MACOS_SIGN_IDENTITY` | Developer ID Application identity, for example `Developer ID Application: Name (TEAMID)` |
| `MACOS_CERT_P12` | base64-encoded `.p12` certificate and private key |
| `MACOS_CERT_PASSWORD` | certificate password |
| `MACOS_KEYCHAIN_PASSWORD` | any temporary keychain password |
| `MACOS_NOTARY_KEY_P8` | App Store Connect API `.p8` key, raw or base64 |
| `MACOS_NOTARY_KEY_ID` | API key id |
| `MACOS_NOTARY_ISSUER_ID` | API issuer id |

Without these secrets the workflow produces ad-hoc signed apps; `scripts/build-macos-sidecars.sh` signs ad-hoc unless `MACOS_SIGN_IDENTITY` is set. Before committing a downloaded artifact, check that its manifest commit matches the current macOS sources and that both app binaries match the SHA-256 hashes in the manifest.

The overlay reads its engine capability from the `DSH_MEETING_TOKEN` environment variable; the engine passes it there and never on the command line, so no `ps` listing shows it. (`--token` remains accepted by the overlay only as a fallback for an engine that predates this.) `scripts/build-macos-sidecars.sh` refreshes `macos-manifest.json` the same way the workflow does; `MACOS_SIDECAR_ONLY=MeetingOverlay` rebuilds one helper, which keeps the other's signature — and so its Audio Recording permission — intact.

## Other release helpers

- `tools/fix-pack-modes.mjs`: repairs executable modes in an already packed tarball; `tools/test-pack-modes.mjs` covers the rewrite.
- `scripts/build-macos-sidecars.sh`: builds both bundles locally as universal binaries and signs them ad-hoc unless `MACOS_SIGN_IDENTITY` is set; use it to iterate on the Swift sources before a release.
