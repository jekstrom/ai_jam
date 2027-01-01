# Content ops: catalog, spreadsheet round trip, bulk drafting

All tools are registered packs exposed by `npm run tool` and `npm run mcp`, following `docs/TOOLING.md`.
They are generic and demonstrated on the neutral `example_item_*` fixtures.

## Dev content catalog

- Page: run `npm run dev` and open `http://localhost:5173/catalog.html`. It lists every entry with generated rules
  text (`renderEntryRulesText`), an asset thumbnail (for image assets), tags, stats, and filters by kind, tag, and search
  (`?kind=` and `?tag=` preselect filters). It is dev-only: Vite builds only `index.html`, so it is not in `dist/` or the release ZIP.
- Overlay: `installCatalogOverlay({ hotkey })` from `src/dev/catalog/catalogPage.ts` shows the same catalog in a floating
  panel. It is not wired into `src/main.ts`.
- Spawn hook: the game registers `registerCatalogSpawnHook((entryId) => ({ ok, message? }))`
  (`src/dev/catalog/catalogModel.ts`) on `globalThis.__contentCatalogSpawn`. Without a hook the Spawn button is disabled.
- Tool: `content.catalog` with optional `kind`, `tag`, `search` returns the same data as JSON.

## Spreadsheet round trip (CSV)

```bash
npm run tool -- content.exportTable --input '{"kind":"item","outputPath":"reports/tables/item.csv"}'
# edit the CSV in any spreadsheet app, save as CSV
npm run tool -- content.importTable --input '{"kind":"item","inputPath":"reports/tables/item.csv","dryRun":true}'
npm run tool -- content.importTable --input '{"kind":"item","inputPath":"reports/tables/item.csv"}'
```

- Columns are derived from the Zod `ContentEntrySchema`. Nested effect params use dotted paths
  (`effects.0.conditions.1.probability`, `effects.0.actions.0.amount`); `tags` and `refs` are joined with `|`;
  `stats.<key>` columns are added for keys present in the exported entries.
- `limits` (`maxEffects`, `maxConditions`, `maxActions`, default 3 each) fix the indexed columns; export fails if an entry exceeds them.
- Import validates every row: cell types, `ContentEntrySchema`, kind match, duplicate ids, and content rules
  (dangling refs, missing assets, text templates). If anything fails, nothing is written and the tool returns
  `VALIDATION_FAILED` with `errors` and `diff` in `error.details`.
- Successful imports return a typed diff per row (`created`, `updated`, `unchanged`, with per-field before/after).
  Rows missing from the CSV are never deleted. `dryRun: true` computes the diff without writing.
- Google Sheets sync is not implemented; export/import CSV files instead.

## Bulk drafting

```bash
npm run tool -- content.draft --input '{"count":3,"kind":"item","brief":"neutral guidance","seed":7,"score":{"runs":50},"dryRun":true}'
npm run tool -- content.draftList --input '{}'
npm run tool -- content.promoteDraft --input '{"id":"example_draft_x","dryRun":true}'
```

`content.draft` (side effect `generate`) calls Gemini by default through the routing in `tools/llm` (role `heavy`,
`GEMINI_API_KEY`, model from `tools/llm/models.json`) with `responseMimeType: application/json` and a response schema
derived from the content entry JSON Schema. Pass `"provider": "openai"` to use OpenAI (`OPENAI_API_KEY`, default
`gpt-6.3-astra`), or pass `model` to choose a model for that call. `"role": "small"` uses the cheaper model configured
for small jobs (currently only OpenAI's `gpt-6-luna`). OpenAI receives a JSON-mode request and returns an object with an
`entries` array. The tool then validates each entry locally, because the content schema has optional fields and
open-ended maps that OpenAI's strict structured outputs do not support. The prompt lists the registered trigger, condition, and action block kinds
and existing ids. Each candidate is checked against `ContentEntrySchema`, id collisions, requested kind, and content
validation; rules text is rendered. With `score`, each passing draft is added to the simulation pool and compared with
the baseline (`winRateDelta`, `pickRate`, `winContribution`).

Passing drafts are written to `content/_drafts/<id>.draft.json` (gitignored) with status, rules text, validation,
score, and a `ProvenanceEntry` (provider, model, prompt sha256, seed, timestamp). `keepRejected: true` also stages rejected
drafts marked `rejected`. Each call that writes drafts appends a row to `docs/AI_LOG.md`. `dryRun` does not call the model and writes nothing. It returns the prompt and the request that would be sent, without credentials.

`content.promoteDraft` re-validates one staged draft, writes it to `content/entries/<id>.json`, and removes the draft
unless `keepDraft` is true. It refuses rejected drafts and existing ids. A human should review drafts before promotion.

## Agent workflow

1. `content.catalog` to see current content.
2. `content.draft` with `dryRun: true` to inspect the request; rerun without `dryRun` to generate and stage drafts.
3. Review staged drafts with `content.draftList`; optionally balance via CSV round trip.
4. `content.promoteDraft` (dry run first), then `content.validate` and `qa.simulate`.

## Slice fight content

Content entries can carry these optional fields, defined in `src/content/sliceSchemas.ts` and `src/content/schemas.ts`:

- `enemy`: `hp` (positive whole number), `target` (`host` or `steel`) and `intents`. The enemy repeats `intents` in order, starting with the first intent on turn 1. Each intent has `name`, `amount`, an optional `telegraph` id and an optional `warning` text. Blows aimed at `host` can be parried; blows aimed at `steel` cannot. Optional `roomVariants` holds overrides with `room`, `hp` and `intents`; `getEnemyFight(enemy, roomId)` returns the override for that room or the base fight.
- `hostClass`: `class`, `hp`, `ego`, `mapDrive`, `startLevel` (default 1), `startXp` (default 0), and the content ids `parryStyle`, `trayBonus` and `passive`. Both classes and fixed hosts use this field.
- `hostPart`: a parry style, tray bonus, class passive or trait, with a typed `modifier` that describes what it changes.
- `faces`: the die's face count as a big number, `{ mantissa, exp10 }`. The minimum is 1 and there is no gameplay cap. Input may be a whole number or a big number; parsed content always contains a big number.

An entry tagged `die` that has no `faces` loads with 6 faces. If an older die entry stores its face count in `stats.faces`, loading moves that value to `faces` and removes the old stat. It also removes the old `face_1`, `face_2`, ... stats when they list exactly 1 through that face count. `DieContentSchema` and `migrateDieContent` do the same for any die entry, even one without the `die` tag. Other entries do not get a default `faces` field. This migration keeps `schemaVersion` 1.

The catalog generates rules text from these fields with `renderEntryRulesText`. Change entries with `content.upsert` or `content.importTable`.
