# 3D Model Pipeline (Tripo + Blender)

The `model3d.*` tools make 3D models with the Tripo API and render them into sprite frames with headless Blender. The frames then go through the normal art tools (`art.process`, `art.check`, `art.pack`, `art.promote`). The pipeline is generic and ready to use; it has only been tested with neutral subjects. Code lives in `tools/model3d/`, and the Blender script is `tools/model3d/blender/render_sprites.py`.

## Flow

```
prompt / staging image / views
        |  model3d.generate  (Tripo task, spends credits)
        v
     taskId
        |  model3d.status    (poll, download)
        v
.staging/models/<name>.glb + .provenance.json
        |  model3d.inspect / model3d.list
        |  model3d.render    (Blender)
        v
.staging/art/<name>/frame_XX.png, anim_XX.png
        |  art.process -> art.check -> art.pack -> art.promote
        v
public/assets/art/
```

`model3d.promote` copies a GLB itself into `public/assets/models/` if a game ever loads 3D models at runtime. Sprite frames do not need it.

## Tripo API

The tools use the Tripo v3 API at `https://openapi.tripo3d.ai/v3` with `Authorization: Bearer $TRIPO_API_KEY`. The older v2 base (`https://api.tripo3d.ai/v2/openapi`) is not used. The key is read from the environment when a call is made. It is sent only in the header and is never printed or written to a file. When it is unset, the tool returns `MISSING_KEY`.

| Purpose | Endpoint |
| --- | --- |
| Text to model | `POST /v3/generation/text-to-model` |
| Image to model | `POST /v3/generation/image-to-model` |
| Multiview to model | `POST /v3/generation/multiview-to-model` |
| Upload an input image (multipart `file`, returns `file_token`) | `POST /v3/files` |
| Task status and output URLs | `GET /v3/tasks/{task_id}` |
| Credit balance | `GET /v3/account/balance` |

Task statuses are `queued` and `running` (keep waiting), `success` (download), and `failed` or `cancelled` (stop). The tools also treat `banned` and `expired` as failures, and any other status as still pending. A finished task returns `output.model_url`. Output files expire after 7 days, and signed URLs expire sooner, so download soon after the task finishes. `model3d.status` does this for you.

Model versions: `v3.1-20260211` (default, the cheapest), `v3.5-20261108`, `v3.0-20250812`, `P1-20260311` and `P2-20260801`. At the time of writing, text to model on H3.1 costs 10 credits without texture and 20 with standard texture (1 credit = $0.01). Check the balance before generating. `quad: true` makes Tripo return FBX instead of GLB, so leave it off if you want a GLB.

The v3 API has no `style` parameter. Put style words in the prompt instead.

## Tools

| Tool | Side effect | Dry run | Key inputs |
| --- | --- | --- | --- |
| `model3d.balance` | read | no | `{}`. Returns `balance`, `frozen`, `currency`, `balanceUsd`, `frozenUsd`. |
| `model3d.generate` | generate | yes | Exactly one of `prompt`, `imagePath`, or `views: { front, left?, back?, right? }`. Optional `name`, `modelVersion`, `negativePrompt`, `texture`, `pbr`, `faceLimit`, `textureQuality`, `geometryQuality`, `smartLowPoly`, `quad`, `autoSize`, `modelSeed`, `textureSeed`, `imageSeed`, `textureAlignment`, `orientation`, `overwrite`. Returns `taskId`. |
| `model3d.status` | write | yes | `taskId`, optional `name`, `wait =false`, `timeoutSeconds =300`, `pollIntervalSeconds =5`, `download =true`, `overwrite`. |
| `model3d.render` | write | yes | `inputPath` or `modelName`, `name`, `mode =turntable\|animation\|both`, `angles =8`, `startAngle =0`, `animationFrames =8`, `animationName?`, `animationAngle =0`, `camera =orthographic\|perspective`, `elevation =25`, `focalLength =50`, `margin =1.1`, `resolution =128` (or `width` and `height`), `transparent =true`, `lighting =studio\|flat\|rim`, `flatShading =false`, `outputDir?`, `overwrite`, `timeoutSeconds =600`. |
| `model3d.list` | read | no | `stagingDir =".staging/models"`, `prefix?`. Also lists recorded tasks. |
| `model3d.inspect` | read | no | `path` or `name`. Returns triangle and vertex counts, bounds, materials, textures, animations, skins, sha256 and provenance. |
| `model3d.promote` | write | yes | `id`, `sourcePath` or `name`, `targetPath?`, `tags?`, `overwrite`, `recordAiLog =true`. Writes a manifest entry with `kind: "data"`. |

Notes:

- `model3d.generate` records each task in `.staging/models/tasks/<taskId>.json`, so `model3d.status` can reuse the name and write provenance with the prompt hash and model version. If the name is unknown, the file is named after the task id.
- `model3d.generate` and `model3d.status` return `ALREADY_EXISTS` when `.staging/models/<name>.glb` already exists, unless `overwrite: true`.
- `pbr: true` makes Tripo turn textures on. For an untextured model, set both `texture: false` and `pbr: false`.
- A dry run of `model3d.generate` shows the request body, with placeholders where uploaded file tokens would go. It does not call Tripo and does not need the key.
- `flatShading: true` renders with Blender Workbench in flat shading and turns off smooth normals, which gives clean shapes that are easy to outline with `art.process`.
- When Blender is not installed, `model3d.render` returns `IO_ERROR` with `details.requirement: "blender"`. Dry runs of `model3d.render` do not need Blender.

## Blender

Blender is found in this order: `BLENDER_PATH`, `blender` on `PATH`, then `blender` inside `~/.local/opt/blender-*` or `/opt/blender-*` (newest name first). To install the official portable build under the user home:

```bash
mkdir -p ~/.local/opt && cd /tmp
curl -sSfLO https://download.blender.org/release/Blender4.5/blender-4.5.18-linux-x64.tar.xz
python3 -c "import tarfile; tarfile.open('blender-4.5.18-linux-x64.tar.xz').extractall('$HOME/.local/opt', filter='data')"
~/.local/opt/blender-4.5.18-linux-x64/blender --version
```

The Python step is there because the tarball is `.xz` and `tar` needs the `xz` program, which is not installed everywhere. The box currently has Blender 4.5.18 LTS at `/home/box/.local/opt/blender-4.5.18-linux-x64/blender`.

## Example

```bash
npm run -s tool -- model3d.balance --input '{}'
npm run -s tool -- model3d.generate --input '{"prompt":"a plain gray wooden crate, low poly","name":"gray_crate","texture":false,"pbr":false,"faceLimit":2000,"dryRun":true}'
npm run -s tool -- model3d.generate --input '{"prompt":"a plain gray wooden crate, low poly","name":"gray_crate","texture":false,"pbr":false,"faceLimit":2000}'
npm run -s tool -- model3d.status --input '{"taskId":"<taskId>","wait":true,"timeoutSeconds":600}'
npm run -s tool -- model3d.inspect --input '{"name":"gray_crate"}'
npm run -s tool -- model3d.render --input '{"modelName":"gray_crate","name":"gray_crate","angles":8,"resolution":128}'
npm run -s tool -- art.process --input '{"inputPath":".staging/art/gray_crate/frame_00.png","outputPath":".staging/art/gray_crate/clean_00.png","presetId":"test_style","assetClass":"sprite"}'
```

For image to model, pass `imagePath` with a staged image, for example an `art.generate` output in `.staging/art/`. For multiview, pass `views` with `front` and at least one of `left`, `back` and `right`.

## Provenance and disclosure

`model3d.status` writes `<name>.glb.provenance.json` with tool `model3d.generate`, model `tripo <version>`, the prompt hash, and the task id and credits in `notes`. `model3d.render` writes a sidecar for each frame that carries the model's provenance forward. When a frame is promoted with `art.promote`, or a GLB with `model3d.promote`, a row is appended to `docs/AI_LOG.md`.

## Testing

`tests/model3d.props.test.ts` holds the property tests. Tripo is mocked, so tests never spend credits. They cover the request schemas, the polling states, `MISSING_KEY`, dry-run output, path safety, GLB reading, promotion and the missing-Blender error. One test renders with real Blender and skips with a stated reason when Blender is not installed. The registry fuzzer stubs the Tripo client and reports Blender as missing.
