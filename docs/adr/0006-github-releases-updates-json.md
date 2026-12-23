# Self-hosted updates.json on GitHub Releases for Zotero 7–10

While Gloss removed the upstream marketing site and custom update domain (`coread.doosam.uk`), Zotero 10 requires `applications.zotero.update_url` in `addon/manifest.json`. We therefore point `update_url` to `https://github.com/int2t05/zotero-gloss/releases/latest/download/updates.json` and generate/upload `updates.json` (with `sha256` hash and fail-fast tag/version validation against `package.json`) inside `.github/workflows/release.yml`.

## Considered Options

- **Omit `update_url` entirely** (the initial choice in ADR 0001): dropped because Zotero 10 rejects or fails validation for manifests without `applications.zotero.update_url`.
- **Operate a separate custom update server/domain**: rejected because GitHub Releases already hosts the signed/hashed `.xpi` assets with zero extra infrastructure.

## Consequences

- Supersedes the "remove custom update URL" note in `0001-standalone-gloss-identity.md`.
- Every release tag (`vX.Y.Z`) must match `package.json` `version`, or the release workflow fails fast before publishing.
