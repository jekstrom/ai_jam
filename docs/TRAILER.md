# Trailer tooling

Voting uses trailers only. Requirements: **60+ seconds total**, including **30+ seconds of unedited gameplay**, no download links or QR codes, streamable.

## 1. Record clean gameplay (dev builds only)

1. Run `npm run dev`.
2. Press **H** to hide the HUD and debug overlays (clean shot). Press **H** again to show them.
3. Press **F9** to start recording the canvas + WebAudio mix; press **F9** again to stop. The WebM downloads as `capture-<timestamp>.webm`.
4. Headless alternative: call the dev bridge operations `capture.recordStart` and `capture.recordStop` (via MCP or `npm run tool`); the WebM is saved under `captures/recordings/` (see `docs/DEVLOOP.md`).
5. Recording combines `canvas.captureStream(60)` with the post-master WebAudio `MediaStreamAudioDestinationNode` tap (`AudioMixer.getMediaStream()`) into one `MediaStream`, recorded with MediaRecorder (VP9+Opus if available, else VP8+Opus / VP9 / VP8), at 12 Mbps video.

Notes:
- Only the canvas and WebAudio mix are recorded. DOM HUD elements are not in the canvas, but anything drawn on the canvas and anything routed through `AudioMixer` (master, music, sfx, ui buses) is captured together.
- The capture module (`src/dev/capture.ts`) is imported only when `import.meta.env.DEV` is true, so release builds (`npm run build`, `npm run package`) do not contain it.
- Record long, continuous takes for the unedited gameplay portion; do not cut inside those clips.

## 2. Convert to 1080p MP4

```bash
npm run trailer -- convert capture-....webm            # writes capture-...-1080p.mp4
npm run trailer -- convert in.webm out.mp4
```

MediaRecorder WebM files often lack a duration header, so `duration` falls back to the last packet timestamp.

Output: 1920x1080 (letterboxed if the aspect differs), 60 fps, H.264 + AAC, faststart. Needs ffmpeg (`sudo apt-get install ffmpeg`).

## 3. Measure durations

```bash
npm run trailer -- duration clip1.mp4 clip2.mp4
npm run trailer -- check --gameplay gameplay1.mp4 gameplay2.mp4 --other intro.mp4 credits.mp4
```

`check` sums the clips, and passes only if the total is at least 60 s and the `--gameplay` clips total at least 30 s. It measures length only; a person still has to confirm the gameplay clips are unedited and that the trailer has no links or QR codes.

## Decision (2026-12-31)

The trailer uses in-game footage only. No AI-generated video (Kling or similar).

- Capture: the dev canvas + WebAudio recorder (F9) with clean-shot mode (H).
- Edit: scripted `ffmpeg` (cuts, title cards, crossfades, music), so the trailer can be rebuilt from new captures.
- Music/SFX: from the Sound Designer or ElevenLabs, with rights cleared and listed in docs/AI_LOG.md.
- Plan one continuous take of 30+ s unedited gameplay; total length 60+ s. Verify with `npm run trailer`.
- Done: WebAudio master bus is tapped via `AudioMixer.getMediaStream()` and muxed into `CanvasRecorder` automatically.
