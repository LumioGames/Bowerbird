# fixtures

The sample library and upload batch are **generated locally and ignored by Git**. Run `pnpm build` first so the generators can import `@bowerbird/schema`. Generation requires a local `ffmpeg` with the `vorbis`, `libopus`, `libvpx-vp9` and `prores_ks` encoders.

`pnpm test`, `pnpm e2e` and `pnpm serve:xingluo` run [the fixture check](../scripts/ensure-fixtures.mjs) first. It reuses both outputs when `xingluo/.bowerbird/library.json` and `upload-batch/` exist and the source hash in `.generated.json` matches the generators and prototype inputs. Otherwise it regenerates both directories. To change the samples, edit the generators in [`scripts/`](scripts/) or their prototype inputs and run `pnpm fixtures`. Regeneration replaces local edits.

| Path | What |
|------|------|
| `xingluo/` | 「星落镇」sample library, a copy of the prototype's data (`design/prototype/data.js`, trash seeds from `pages.js`, documents from `viewers.js`) |
| `upload-batch/` | the batch a reviewer drops in (`data.js` `batch`): two `icon_lantern.png` (`export/ui`, `export/hud`), `export/v2/lantern_basecolor.png` next to the root one, `lantern_concept.png` that the library already has |
| `scripts/` | generators and helpers (below) |
| `plugins/forge/` | test-only creator plugin「Forge」`community.forge@0.4.0` (fake AI, no network); not published |
| `perf-100k/` | output of `pnpm perf` (git-ignored) |

## Scripts

Run these commands from the repository root. Generate the samples before running the verifier, copy helpers or byte comparison directly.

| Command | What |
|---------|------|
| `pnpm fixtures` | Force regeneration. Generate and verify `xingluo/`, generate `upload-batch/`, then write the source hash to `fixtures/.generated.json`. |
| `pnpm serve:xingluo` | Refresh a working copy in `.tmp/xingluo` with rebased trash dates and serve that copy. The server can change metadata and write caches. |
| `node fixtures/scripts/verify-xingluo.mjs [dir] [--json]` | Check library data, sidecars (including provenance), views, trash, file hashes and relations against the schemas and the expected issues in `EXPECTED`. |
| `node fixtures/scripts/copy-library.mjs <dir> [--rebase-trash]` | Copy the generated library without its cache. `--rebase-trash` preserves each entry's age relative to the prototype clock so the 7-day retention policy keeps the sample trash. |
| `node fixtures/scripts/make-first-open.mjs <dir>` | Copy just the 71 asset files for the first-open test, skipping `.bmeta` files and all hidden files and directories. |
| `node fixtures/scripts/generate-text-formats.mjs <dir> [--force] [--json]` | the plain-text format samples of the document plugin (`lib/text-formats.mjs`): shaders, YAML, TOML, INI, CSV, XML, and a LookDev preset with its shader file — files only, like a first-open folder. Needs no build and no ffmpeg; tests generate it into a temp dir |
| `pnpm perf [<dir>] [--count N]` | `generate-100k.mjs --with-sidecars`: N (default 100 000) small, all-different files in 3 folder levels with tags, stages, reviews and relations, plus `.bowerbird/library.json`. Without `--with-sidecars` (call the script directly) it is a first-open folder |
| `BB_FIXTURES_REGEN=1 pnpm exec vitest run fixtures/scripts` | Regenerate both samples in temporary directories and compare them byte for byte with the local outputs. |

The standalone `generate-rig.mjs`, `generate-stage.mjs` and `generate-modeling.mjs` scripts each take a target directory. They write animation, scene and modeling samples respectively, without a workspace build or ffmpeg.

The library and upload generators use fixed seeds and the prototype clock (2026-11-25 04:00 UTC). They run ffmpeg with `-fflags +bitexact` and single-threaded VP9. Use the same sharp, librsvg and ffmpeg versions for byte comparisons.

## 「星落镇」at a glance

The generated library has 72 asset sidecars, 71 asset files, 4 trash entries and 3 smart folders. Each asset's `.bmeta` holds its provenance when available. The verifier rejects a separate `.bowerbird/records/` directory. It expects the following issues before the first scan.

| Problem | Where |
|---------|-------|
| `missing-file` | `characters/hero/hero_idle.fbx` (only the `.bmeta`) |
| `broken-reference` | `props/potion/potion.glb` → `potion_basecolor.png`, which is in the trash (restore fixes it) |
| `stale-upstream` | `props/chest/chest_icon.png`: its source `chest.glb` changed on 11-24 |
| `duplicate-guid` | `ui/shop/btn_buy (1).png` — copied together with its `.bmeta` |
| `metadata-conflict` | `ui/shop/shop_prototype.html (lin's conflicted copy 2026-11-24).bmeta` (Dropbox naming), tags differ |
| `duplicate-content` | `ui/hud/panel_bg.png` = `ui/shop/panel_bg.png`; also `btn_buy (1).png` = `btn_buy.png` |
| `plugin-missing` | `characters/hero/hero_run.skel` — `library.json` declares `community.spine ^1.4.0` and `pluginFormats[".skel"]` |

The verifier lists unknown formats as notes, including `chest_high.blend`, `rock_01.obj`, `sky_noon.hdr`, `forest_dusk.hdr`, `ui/shop_v2/shop.css` and `shop.js`. Browser processing can also fail on the ProRes 4444 video `environments/intro_cutscene.mov` or the 16384×9216 image `environments/world_map_16k.png`.

The generator leaves out `.bowerbird/cache/`, so every model starts without a rendered thumbnail. `npc_guard.glb` and `npc_merchant.glb` are the newly added models. `ui/shop_v2/` holds the loose files of a web prototype for「把这个文件夹作为一个资产…」.
