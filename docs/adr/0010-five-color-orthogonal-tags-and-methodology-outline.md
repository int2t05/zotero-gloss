# Five-color orthogonal tags, two-tool annotation surface, and methodology-driven Outline

Gloss replaces its legacy 8-color annotation palette, redundant color-synonym tags, and `脉络` tag with a locked 5-color semantic palette (`yellow` key takeaway, `blue` background/definition/boundary, `purple` mechanism/method/trunk, `green` evidence/result/data, `red` gap/limitation/critique) and three-axis **Orthogonal Tags** (section, evidence provenance, optional action). AI and Outline annotation writes are narrowed to **Highlight** and **Underline** (sharing 2D `rects` coordinates), and **Outline** stays on `version: 1` as an in-place clean refactor grounded in structured reading methodology (5C, Fernandez, Pautasso, 6-question critique, `sectionRef`, `surveyAudit`/`readingList`, `readingCheck`, and 6-type relations replacing `contrasts`).

> Superseded in part by [ADR-0012](./0012-module-boundaries-and-read-only-outline.md): `surveyAudit`/`readingList`/`readingCheck` cards and Outline-to-annotation import are retired so Outline remains read-only. The 5-color palette, Orthogonal Tags, Highlight/Underline boundary, and 6-type relations remain in force.

## Considered Options

- **Keep 8-color compatibility and dual `v1`/`v2` Outline parsing**: rejected because agile clean refactoring removes dead mappings and dual-version drift; existing user highlights remain untouched in Zotero's database, and `yellow`/`green` semantic roles are explicitly swapped to match the locked methodology without silent batch rewriting.
- **Add AI tools for `image` (area) or programmatic `note` creation**: rejected because Zotero 10 local API testing showed that scripted 1D `rects` payloads crash the PDF reader and break navigation/annotation creation, whereas `highlight` and `underline` safely share 2D text coordinates.
- **Keep `contrasts` ("对立") in Outline relations**: rejected because it conflates complementary directions (e.g., bidirectional paradigms) and dimension trade-offs (e.g., granularity, static vs. dynamic settings); it is replaced with `complements` and `tradeoffs`.

## Consequences

- `magenta`, `orange`, and `gray` semantic mappings, color-synonym tags, and the `脉络` tag are removed from code, prompts, tool schemas, settings, and Outline imports; Outline import idempotency switches to same-page/same-rect matching plus an editable `AI辅助` tag.
- AI annotation comments enforce a short `[prefix] one-sentence` format (target ≤50 chars, hard limit 80 chars, rejecting process-log phrases), use 1-based physical PDF pages as the single input contract (echoing both `page` and `pageLabel`), and report `{ pageCount, totalCount }` for soft density control.
- Future changes to annotation colors, tags, or Outline schemas must keep prompts, tool descriptions, and `GLOSSARY.md` aligned with `#107`.
