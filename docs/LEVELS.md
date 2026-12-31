# Level & Placement Tooling (Phase D)

Generic, game-neutral tooling for room chunks, seeded floor generation, placement, LDtk import and headless previews.
Everything is headless-first and follows [TOOLING.md](TOOLING.md): strict Zod schemas, JSON in/out, structured errors, `dryRun` on writes, deterministic seeds. All tools are available through `npm run tool -- <name> --input '<json>'` and through the MCP server (`npm run mcp`).

No game content lives here. The fixtures under `content/levels/` are neutral test rooms made of plain tiles.

## Layout

| Path | Purpose |
| --- | --- |
| `src/level/schemas.ts` | Zod schemas: tile layers, connectors, markers, triggers, room chunks, floor specs, generated and populated floors |
| `src/level/generator.ts` | Seeded room-stitching generator (`generateFloor`) |
| `src/level/placement.ts` | Seeded placement from weighted tables under a floor budget (`populateFloor`) |
| `src/level/ldtk.ts` | Strict schema of the LDtk JSON subset + conversion to room chunks |
| `src/level/validate.ts` | Level checks used by `content.validate` and `level.validate` |
| `tools/level/` | Tool pack, file store, PNG writer/renderer, dev-only Vite plugin |
| `src/dev/levelDebug.ts` | Dev-only in-game debug panel (injected by the dev server only) |
| `content/levels/rooms/*.json` | Room chunks |
| `content/levels/specs/*.json` | Floor generator specs |
| `content/levels/ldtk/*.ldtk` | LDtk projects |
| `schemas/{room-chunk,floor-spec,generated-floor,populated-floor}.schema.json` | Exported JSON Schemas |

Level documents carry their own `schemaVersion` (currently `1`).

## Schemas

- **Tile layer**: `{ name, kind: intgrid|tiles, width, height, gridSize, data }`, row-major; `data.length` must equal `width*height`.
- **Connector** (door): `{ id, direction: north|east|south|west, offset, tags }`. `offset` is the tile index along that edge. Two connectors match when they face opposite directions and their tags are compatible: an empty tag list is a wildcard, otherwise the lists must share a tag.
- **Marker**: `{ id, kind: spawn|loot|player_start|exit|marker, x, y, tableId?, tags, minDistance?, count }`.
- **Trigger**: `{ id, kind, x, y, width, height, tags }`.
- **Room chunk**: `{ schemaVersion, id, width, height, layers, connectors, markers, triggers, tags, difficulty, weight, source? }`.
- **Floor spec**: room pool (`roomPoolTags`, `roomIds`, `excludeRoomIds`), `minRooms`/`maxRooms`, `minCriticalPath`/`maxCriticalPath`, `start`/`end` selectors (`roomIds` and/or `tags`), `requiredRoomTags`, `branchChance`, `maxBranchLength`, `allowLoops`, `maxAttempts`, optional `placement` (`budget` + rules).
- **Generated floor**: placed room instances on a grid (`gx`, `gy`, `role`, `pathIndex`), connections (including loops), stats.
- **Populated floor**: generated floor + placements + unfilled markers with reasons + budget usage.

## Tools

Note: tool names must match the registry pattern `namespace.name`, so the room tools use underscores (`level.room_upsert`) rather than a third dotted segment.

| Tool | Effect | What it does |
| --- | --- | --- |
| `level.room_upsert` | write (dryRun) | Create/update a room chunk from JSON |
| `level.room_get` | read | Fetch one room |
| `level.room_list` | read | List rooms, optional `tag` filter |
| `level.room_delete` | write (dryRun) | Delete a room |
| `level.spec_upsert` | write (dryRun) | Create/update a floor spec |
| `level.spec_list` | read | List floor specs |
| `level.import` | write (dryRun) | Import an LDtk project into room chunks |
| `level.watch` | write (dryRun) | One-shot sync: re-import `.ldtk` files that are newer than their rooms |
| `level.generate` | read, seed | Generate a floor for a seed; returns floor + stats |
| `level.populate` | read, seed | Populate a floor (given, or generated from spec + seed) |
| `level.preview` | write (dryRun), seed | Render one seed to PNG, or a batch to a contact sheet + summary JSON |
| `level.validate` | read | Level-only validation report |

## Generator

Spelunky-style stitching on a grid of room-sized cells:

1. Place a start room (weighted pick among rooms matching `start`).
2. Grow a critical path of random length within the critical-path bounds. Each step picks a free connector and a compatible room; the final step must be an end room. Start/end rooms are not reused in the middle.
3. Grow branches from unused connectors of placed rooms (`branchChance`, `maxBranchLength`) until `maxRooms`.
4. Adjacency rule: when two rooms touch, either both facing sides have a compatible connector pair (they connect; extra contacts become loop connections when `allowLoops`), or neither side has a connector (walls touch). Anything else is rejected.
5. Accept the attempt if `minRooms` and all `requiredRoomTags` are met; otherwise retry with a derived seed (`hash(seed:attempt)`) up to `maxAttempts`.

Same spec + rooms + seed always yields the same floor, independent of room file order.

## Placement

Markers are filled rule by rule in spec order; each marker is claimed by the first matching rule. A rule filters by marker kind, marker tags, room tags and excluded room tags, uses the marker's `tableId` (or the rule's), filters table entries by tier and by content-entry tags, and enforces a minimum Manhattan tile distance. Picks cost their table entry `cost` and stop when the floor budget (or the rule's `budgetShare`) is exhausted. Unfilled markers are reported with a reason.

## LDtk workflow

LDtk is optional: agents can author rooms purely as JSON through `level.room_upsert`.

Default mapping (override with `mapping` on `level.import`):

| LDtk | Room chunk |
| --- | --- |
| Level `identifier` (or level field `roomId`) | room `id` (sanitised to `^[a-z][a-z0-9_]*$`) |
| IntGrid layers | `intgrid` tile layers |
| Tiles / AutoLayer layers | `tiles` layers (tile id + 1, 0 = empty) |
| Entity `Connector` with optional `direction` field (otherwise inferred from the nearest edge) and `tags` | connector |
| Entities `Spawn`, `Loot`, `PlayerStart`, `Exit`, `Marker` with fields `table`, `tags`, `minDistance`, `count` | markers |
| Entity `Trigger` with field `kind` | trigger |
| Level fields `tags`, `difficulty`, `weight` | room tags, difficulty, weight |

```bash
npm run tool -- level.import --input '{"path":"content/levels/ldtk/example_neutral.ldtk","dryRun":true}'
npm run tool -- level.import --input '{"path":"content/levels/ldtk/example_neutral.ldtk"}'
```

**Live reload (dev only):** `npm run dev` loads `levelDevPlugin` (`apply: 'serve'`). Saving a `.ldtk` file re-imports it into `content/levels/rooms/` and sends `ai-jam:levels-changed` over the Vite websocket. Press **L** (or open `?levelDebug=1`) to show the debug panel of imported rooms. None of this is included in `npm run build` output or the release ZIP. `level.watch` offers the same re-import as a one-shot call for agents.

## Validation

`content.validate` (and `npm run content:validate`) also checks `content/levels`:

- `LEVEL_SCHEMA_ERROR`, `LEVEL_DUPLICATE_ID`
- `UNMATCHABLE_CONNECTOR` (warning): a connector that no connector in the library can match
- `UNUSED_ROOM` (warning by default, `unusedRoomSeverity`): a room in no floor spec's pool
- `MISSING_TABLE_REF`: marker or placement rule naming a missing weighted table
- `MISSING_ROOM_REF`, `UNSATISFIABLE_SPEC`: spec references or selectors that cannot work

Existing checks are unchanged when no level sources exist.

## Agent workflow example

```bash
# 1. Create a room from JSON (dry run first)
npm run tool -- level.room_upsert --input '{"dryRun":true,"room":{"schemaVersion":1,"id":"test_room_new","width":6,"height":5,
  "layers":[{"name":"collision","kind":"intgrid","width":6,"height":5,"gridSize":8,
    "data":[1,1,1,1,1,1, 1,0,0,0,0,1, 0,0,0,0,0,0, 1,0,0,0,0,1, 1,1,1,0,1,1]}],
  "connectors":[{"id":"w","direction":"west","offset":2,"tags":[]},{"id":"s","direction":"south","offset":3,"tags":[]}],
  "markers":[{"id":"m0","kind":"loot","x":3,"y":2,"tableId":"example_table_a","tags":[],"count":1}],
  "triggers":[],"tags":["test"],"difficulty":0,"weight":1}}'

# 2. Check the level data
npm run tool -- content.validate --input '{}'

# 3. Generate a floor for a seed
npm run tool -- level.generate --input '{"specId":"test_floor","seed":"demo-1"}'

# 4. Populate it
npm run tool -- level.populate --input '{"specId":"test_floor","seed":"demo-1"}'

# 5. Preview one seed, then a batch contact sheet
npm run tool -- level.preview --input '{"specId":"test_floor","seed":"demo-1"}'
npm run tool -- level.preview --input '{"specId":"test_floor","count":12,"columns":4}'
# -> captures/levels/test_floor-contact-sheet.png and captures/levels/test_floor-summary.json
```

Preview colours: blue outline = start, red = end, green = path, purple = branch, yellow = connectors/links, orange = loop links, pink = spawn markers, cyan = loot markers, white = player start.
