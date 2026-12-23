# Establish standalone Gloss identity and drop upstream compatibility

This project originates from `sdyzjx/zotero-coread-ai`, which carried two legacy naming layers (`CoRead AI` / `coread.doosam.uk` and `zotero-pi-agent` / `extensions.zoteropi.*` / `.zp-*`). We decided to initialize a new independent repository `zotero-gloss` with a single initial commit (preserving MIT copyright attribution), disconnect upstream sync, replace all brand, plugin ID (`gloss@gloss.local`), pref prefix (`extensions.gloss.*`), CSS namespace (`.gl-*` / `--gl-*`), remove the marketing site and upstream update domain, and omit migration logic from legacy prefs.

## Considered Options

- **Rebrand surface only while keeping legacy ID and prefs**: rejected because it conflicts with the original plugin and prevents coexistence.
- **Keep full git history and write one-time pref migration**: rejected to avoid carrying obsolete branding debt and dead compatibility paths.

## Consequences

- This is a one-way door: Zotero treats Gloss as a separate extension requiring fresh user configuration.
- Distribution moved to GitHub Releases; the self-hosted `updates.json` update channel required by Zotero 10 is recorded in [0006-github-releases-updates-json.md](./0006-github-releases-updates-json.md).
