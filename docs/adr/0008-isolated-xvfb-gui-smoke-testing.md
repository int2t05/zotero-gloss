# Isolated Profile with Linux Xvfb as the primary GUI smoke platform

GUI smoke tests run outside GitHub CI against an isolated Zotero profile under headless Linux `Xvfb` (`xvfb-run -a npm run smoke:gui`), rather than running live Zotero GUI binaries in CI runners. Every UI, interaction, or reader change requires inspecting every generated `*.png` screenshot rather than relying on a text `PASS` status alone.

## Considered Options

- **Run Zotero GUI smoke tests inside GitHub Actions CI**: rejected because downloading/launching full Zotero desktop binaries with real PDFs is slow, heavy, and prone to flaky failures in CI.
- **Rely solely on unit tests and DOM assertions**: rejected because Zotero's cross-iframe rendering, dark-mode variables, sidebar layout, and clipping issues only manifest in real screenshots.

## Consequences

- `npm run verify` remains fast and deterministic for CI and `pre-push`, while `smoke:gui` serves as the dedicated visual verification gate for UI/reader changes.
- Smoke artifacts (`build/smoke*`) are temporary verification outputs and are cleaned up after PR merge.
- On Linux, a private, user-owned `~/.config/zotero-gloss/smoke.env` (mode `0600`) enables two final live scenarios. They exercise multi-turn paper reading with tools through the main Agent and real outline generation on a synthetic PDF. Each run can incur multiple billable requests. CI defaults to offline operation. Explicit `--offline` bypasses configuration access and `--live-llm` fails if live testing is unavailable.
- The smoke build excludes the repository's local API key. The Node runner owns the upstream credential and uses a temporary loopback relay to isolate it from Zotero. Live runs reject retained profiles. Reports distinguish skipped checks from passes. Redacted trace events support step-by-step inspection without recording private reasoning. Only the latest synthetic live trace is archived outside the repository in `~/.local/state/zotero-gloss/smoke/trace.jsonl` (0600). Offline runs leave it untouched.
- Explicit Linux-only `--benchmark` adds SHA-256 pinned CC BY papers to the isolated profile. Each paper runs read-only retrieval and outline generation. Keep private per-run manifests and redacted traces under `~/.local/state/zotero-gloss/bench/` for offline comparison. Apply the same rubric to both runs, reject different task sets and count missing tasks as zero. Report quality separately from execution status to expose regressions without an additional model judge.
- A separate explicit Linux prompt run uses synthetic cases, production prompt builders and tool schemas. It records only model decisions and never dispatches tool calls. Store private per-run traces and rubric results separately from the Zotero benchmark. A routing score cannot attest to host behavior. External callers own iteration, budget and selection. The CLI exports task prompts offline, accepts a text override for a named live task in memory and returns machine-readable scores and trace locations. Candidate text goes to the configured model and remains in the private redacted request trace.
