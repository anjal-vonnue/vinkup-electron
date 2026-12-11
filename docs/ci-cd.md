# CI and desktop releases

GitHub Actions runs validation on every pull request and on pushes to `main`, and builds signed
Linux desktop releases from version tags.

## Continuous integration

`.github/workflows/ci.yml` uses Node.js 22, installs with `npm ci`, and fails if any step fails.

| Job         | What it checks                                                                      |
| ----------- | ----------------------------------------------------------------------------------- |
| `lint`      | `npm run lint` across the repository                                                |
| `typecheck` | Backend and desktop type checks, plus the frontend TypeScript build (`tsc -b`)      |
| `test`      | Backend, frontend and desktop unit tests with their existing workspace test scripts |
| `build`     | Frontend production bundle, then the Electron main/preload bundles                  |

The build job only starts after lint, typecheck and tests pass. It does not package the desktop app;
packaging is reserved for releases.

## Desktop releases

`.github/workflows/release.yml` runs only when a semver tag matching `v*` is pushed, for example
`v1.2.3`. It:

1. Checks out the tagged commit and installs dependencies with `npm ci`.
2. Sets the desktop package version from the tag, builds the frontend, then builds the desktop bundles.
3. Packages the app with the existing `desktop/electron-builder.yml` configuration.
4. Creates detached GPG signatures and verifies each signature before continuing.
5. Publishes the packages and signatures to the GitHub Release for that tag.

The build runner is Linux x64, so the workflow publishes one architecture:

- `Vinkup-<version>-x86_64.AppImage`
- `Vinkup-<version>-x86_64.AppImage.asc`
- `Vinkup-<version>-amd64.deb`
- `Vinkup-<version>-amd64.deb.asc`

Only the final `publish` job has `contents: write`. The `build` and `sign` jobs are read-only, and the
signing secrets are available only to the `sign` job. Release jobs never run for pull requests.

## Required repository secrets

Configure these under **Settings → Secrets and variables → Actions → Repository secrets**:

| Secret            | Purpose                                                           |
| ----------------- | ----------------------------------------------------------------- |
| `GPG_PRIVATE_KEY` | ASCII-armored private signing key. Required.                      |
| `GPG_PASSPHRASE`  | Passphrase for the signing key. Required only if the key has one. |

Create a dedicated release key and upload it without committing it:

```bash
gpg --full-generate-key
gpg --list-secret-keys --keyid-format=long          # copy the fingerprint
gpg --armor --export-secret-keys <FINGERPRINT> > vinkup-release-private-key.asc
gh secret set GPG_PRIVATE_KEY < vinkup-release-private-key.asc
gh secret set GPG_PASSPHRASE
rm vinkup-release-private-key.asc
```

Keep the key offline, never commit it, and never paste it into an issue or pull request. If
`GPG_PRIVATE_KEY` is missing or signing fails, the release workflow fails and publishes nothing.

## Create a release

Start from the commit that should be released, usually the latest `main`:

```bash
git checkout main
git pull
git tag -a v1.2.3 -m "Vinkup v1.2.3"
git push origin v1.2.3
```

The tag must match `v<major>.<minor>.<patch>`. The workflow appears under **Actions → Release**, and
the assets are published at `https://github.com/<owner>/<repo>/releases/tag/v1.2.3`.

Re-running a failed release workflow replaces assets with the same filenames; it does not delete
assets from an existing release.

## Verify a download

Download the package and its `.asc` file, import the project's public key, then verify the exact file:

```bash
gpg --armor --export <FINGERPRINT> > vinkup-release-public-key.asc   # maintainers only
gpg --import vinkup-release-public-key.asc

gpg --verify Vinkup-1.2.3-x86_64.AppImage.asc Vinkup-1.2.3-x86_64.AppImage
gpg --verify Vinkup-1.2.3-amd64.deb.asc Vinkup-1.2.3-amd64.deb
```

A `Good signature` result means the file matches the signed bytes. Compare the key fingerprint with
the published release key fingerprint before trusting it.
