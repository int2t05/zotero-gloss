# Isolated Profile with Linux Xvfb as the primary GUI smoke platform

GUI smoke tests run outside GitHub CI against an isolated Zotero profile under headless Linux `Xvfb` (`xvfb-run -a npm run smoke:gui`), rather than running live Zotero GUI binaries in CI runners. Every UI, interaction, or reader change requires inspecting every generated `*.png` screenshot rather than relying on a text `PASS` status alone.

## Considered Options

- **Run Zotero GUI smoke tests inside GitHub Actions CI**: rejected because downloading/launching full Zotero desktop binaries with real PDFs is slow, heavy, and prone to flaky failures in CI.
- **Rely solely on unit tests and DOM assertions**: rejected because Zotero's cross-iframe rendering, dark-mode variables, sidebar layout, and clipping issues only manifest in real screenshots.

## Consequences

- `npm run verify` remains fast and deterministic for CI and `pre-push`, while `smoke:gui` serves as the dedicated visual verification gate for UI/reader changes.
- Smoke artifacts (`build/smoke*`) are temporary verification outputs and are cleaned up after PR merge.
