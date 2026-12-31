# Releasing to itch.io

The jam entry is **one free, standalone ZIP**, and it must be the **only upload** on a **new public itch.io page** created on or after the jam start: January 1, 2027, 00:00 Central (December 31, 2026, 10:00 PM Pacific). Do not create the page or upload anything before then. See [JAM.md](JAM.md) and [the official rules](https://joinaigamejam.com/).

## Install butler

Linux x64, pinned version verified by checksum, installed outside git into ~/.local:

```bash
node tools/release/installButler.ts
```

The tools look for butler on PATH and then in ~/.local/bin. Set BUTLER_API_KEY in the environment. Never write the key to the repository or to release.config.json.

## Configuration

release.config.json is validated by tools/release/schemas.ts (exported as schemas/release-config.schema.json).

| Field | Meaning |
| --- | --- |
| itchUser | itch.io account that owns the page |
| gameSlug | End of the page URL. null until the page exists |
| channel | Butler channel, currently html5 |
| uploadPolicy | Exactly one upload. allowReplaceSameChannel controls whether a later push may replace that upload |
| viewport | Embed size to use on itch.io, 960 × 540 |

## Steps for James on or after January 1

1. Sign in to the configured itch.io account and open [Create new project](https://itch.io/game/new). Create a **new** page. Do not reuse an older project.
2. Set **Kind of project** to **HTML**.
3. Set pricing to free: **No payments** (or **$0 or donated** with a minimum price of $0). The game must be playable for free.
4. Leave **Uploads** empty. Do not upload a ZIP by hand; a manual upload would count as a second file when butler creates its channel.
5. Save the page as a private draft or as **Public**. If butler cannot see a private draft, you can change visibility later; the page must be **Public** before submitting to the jam.
6. Copy the slug from the page URL. For https://jekstromjam.itch.io/my-game, the slug is my-game. Set "gameSlug": "my-game" in release.config.json, or use the tool:

   ```bash
   npm run tool -- release.configure --input '{"changes":{"gameSlug":"my-game"},"dryRun":true}'
   npm run tool -- release.configure --input '{"changes":{"gameSlug":"my-game"},"dryRun":false}'
   ```

   Commit the change to master if you will release through GitHub Actions.
7. Check the account, butler and the page:

   ```bash
   npm run release:status
   ```

8. Do a dry run, which is the default and uploads nothing:

   ```bash
   npm run release:push
   ```

9. Upload when you are ready:

   ```bash
   npm run release:push -- --input '{"dryRun":false}'
   ```

   You can also pass a "version"; the default is the version in package.json.
10. After the first upload, edit the itch.io page. itch.io requires the browser setting to be chosen after butler creates the channel:
    - Under **Uploads**, check **This file will be played in the browser** for the html5 upload. Do not mark it as a demo.
    - Under **Embed options**, choose **Embed in page** and set the viewport to **960 × 540**. Optionally change this later if the game's logical size changes.
    - Enable **Fullscreen button**. Leave scrollbars off.
    - Confirm there is exactly **one** upload and no external download links or other files.
    - Save.
11. Run npm run release:status again and open the page logged out or in a private window to confirm it is public, free and playable.
12. On the jam site, link the itch.io account that publishes the game in **My entry**. Copy the **verification code** from My entry into the **public itch.io game description**, save the page, and check it in My entry. Keep the code there. Never post sign-in codes or team codes.
13. Submit the public itch.io page, trailer and cover image on the jam site by January 28, 2027, 11:59 PM Central (9:59 PM Pacific).

## Tools

All tools are available through npm run tool and MCP.

| Tool | Behavior |
| --- | --- |
| release.status | Reads the config, checks butler and the API key, and, when a slug is set, lists channels with butler status and every upload on the page through the itch.io API. |
| release.push | Defaults to dryRun: true. Builds and packages the ZIP, validates it, records its SHA-256 and size, and uploads with butler push <zip> <user>/<slug>:<channel> --userversion <version>. |
| release.configure | Updates release.config.json. Defaults to a dry run. |
| release.history | Reads the release log. |

Actual pushes refuse when:
- no slug is set;
- the build or ZIP validation fails;
- the key is missing or belongs to another account;
- the page is not a free HTML page created after the jam start;
- another channel or a manually uploaded file exists, or there is already more than one upload;
- the existing channel and upload lists cannot be read or disagree;
- a previous build is still being processed.

A dry run with a blocked destination still builds, validates and records the ZIP, and returns canPush: false with the reasons in blockers. An invalid ZIP fails in both modes.

### Release log

Actual uploads are recorded in docs/releases.json. Commit that file after a local release. Dry runs are recorded separately in reports/release-dry-runs.json, which git ignores. Both files follow schemas/release-log.schema.json. The ZIP stores file timestamps, so rebuilding can change the SHA-256; use the hash recorded for the actual upload.

## GitHub Actions

.github/workflows/release.yml runs only when manually dispatched on master. It defaults to a dry run. It installs butler, runs release.push, and keeps the ZIP and release log as the itch-release-record artifact. If the workflow performed an actual upload, download that artifact and commit its docs/releases.json to keep the repository history complete.

It needs a repository secret named **BUTLER_API_KEY**. A repository administrator can add it at https://github.com/jekstrom/ai_jam/settings/secrets/actions under **New repository secret**.

## Changes after submitting to the jam

The jam downloads the ZIP from itch.io, scans it, records its SHA-256 and periodically checks for changes. If you change the build after submitting, rerun the release to replace the same channel before the deadline, then **edit the same entry in My entry and resubmit it for scanning and review**. The team roster, project and listing lock on first submission. You cannot replace the game during voting.

Butler uploads the contents of the ZIP, and itch.io builds the archive that players download. That downloaded archive can therefore differ byte for byte from the local ZIP. The jam's fingerprint is taken from the file on itch.io; download that file after processing finishes if you need to compare hashes with the jam. If the jam requires the exact bytes of a recorded ZIP, coordinate with the organizers before changing the page, and keep exactly one upload.
