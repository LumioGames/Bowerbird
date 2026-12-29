<div align="center">

# Bowerbird

A web-based game asset manager, source-available. A folder on disk is the library; people use a browser, agents use the same API.

[中文](README.md) · [Usage (zh)](docs/usage.md) · [Plugin development (zh)](docs/plugin-development.md) · [Design docs (zh)](.spec/knowledge/features/overview.md) · [Changelog](CHANGELOG.md)

[![npm version](https://img.shields.io/npm/v/bowerbird?style=flat-square)](https://www.npmjs.com/package/bowerbird) [![Bowerbird MCP server](https://glama.ai/mcp/servers/LumioGames/Bowerbird/badges/score.svg)](https://glama.ai/mcp/servers/LumioGames/Bowerbird)

</div>

## What Bowerbird is

An art team's assets end up scattered across personal drives, cloud folders and chat threads: nobody can find the latest version, nobody knows which texture a model actually uses, and nobody can say who made an image, with what tool, from what reference. AI in the pipeline multiplies all of this.

Bowerbird keeps images, video, audio, 3D models and documents in one folder, for people to browse, preview, review and trace, and for agents to search, register and fetch.

- **The folder is the library.** Assets stay in your own folder. Once you record tags, relations or provenance for a file, a small `.bmeta` sidecar appears next to it; files nobody has said anything about get nothing written beside them. The index and thumbnails can always be rebuilt from the folder, and the whole folder syncs with any cloud drive, NAS or Git. Nothing is locked into Bowerbird.
- **Every asset knows where it came from.** Four relation types plus provenance: concept → turnaround → model → icon is traceable end to end; when an upstream asset changes, everything made from it is told "upstream updated", while assets that only used it as a reference are not; AI output records its prompt, model and inputs, and a wrong entry can be corrected.
- **People and agents share one interface.** HTTP API, event stream, MCP and the `bb` CLI. Every write records who did it (`user:lin`, `agent:modeler`). Agents produce, people review in the browser, and only approved assets go to runtime.

## Screenshots

**Browse**: folders, smart folders, filters and search; the inspector on the right shows info and edits tags, stage and review status.

![Browsing a library](docs/images/browse.png)

**3D models**: full render and split channel views, perspective and orthographic, dimensions, animation playback, captures.

![3D model viewer](docs/images/model-viewer.png)

**Relations**: an asset's upstream and downstream at a glance, including stale upstreams and broken links.

![Relation graph](docs/images/relations.png)

**Compare**: any two assets or two versions side by side, swipe, overlay or difference; a model and its turnaround sheet aligned by height to check proportions and size.

![Model vs. turnaround](docs/images/compare-turnaround.png)

**Integrity**: missing files, broken references, duplicate identities, sync conflicts and failed processing, each with buttons to resolve it.

![Integrity issues](docs/images/integrity.png)

The interface ships in Simplified Chinese, English, Japanese and Korean (switch in Settings); the screenshots show the Chinese UI with the sample library 星落镇.

## Install

Requires Node.js 22.12 or later, on macOS, Windows or Linux.

```bash
npm install -g bowerbird
bb serve ~/Art/my-game
```

Then open <http://127.0.0.1:7420>. If the folder already has files in it, the page first explains what the first open will do and only starts reading after you confirm. Reading changes no files and writes nothing next to them.

Without a global install: `npx bowerbird serve ~/Art/my-game`. Running from source, local tarballs and Docker are covered in the [usage guide](docs/usage.md).

### For AI agents: install and first use

Send the repository URL `https://github.com/LumioGames/Bowerbird` to your agent (Claude Code, Codex, …) and say "install Bowerbird, open `~/Art/my-game` as a library and connect it over MCP". The agent follows these steps:

1. **Check Node**: `node --version` must be ≥ 22.12. If it is older, tell the user to upgrade; do not replace the system Node yourself.
2. **Install**: `npm install -g bowerbird`. Without permission for global installs, use `npx -y bowerbird` wherever `bb` appears below.
3. **Initialise the library**: `bb init <library folder>`. It writes only the `.bowerbird/` folder and nothing next to any file; a file gets a `.bmeta` once something is recorded about it. A missing folder becomes a new empty library.
4. **Check it works**: inside the library folder, run `bb health --json` and `bb search <keyword> --json`; both should answer. No server is needed: when none is running, a command opens the library itself and exits when done. Outside the library folder, add `--library <library name>`.
5. **Let people look** (optional): `bb serve <library folder>`, long-running, listening on `127.0.0.1:7420` by default; give the user the address. While it runs, commands use it, which is faster on large libraries; thumbnails are made by it too.
6. **Connect MCP**: in Claude Code run
   ```bash
   claude mcp add bowerbird -- bb mcp --name <your-name> --library <library name>
   ```
   Other clients are covered in the [usage guide](docs/usage.md#mcp给-agent-用). All 19 MCP tools, including `bb_search`, `bb_get`, `bb_trace`, `bb_add` and `bb_apply`, share their definitions with the corresponding `bb` commands.
7. **Register in bulk**: write what each file should have as a JSONL manifest, one item per line; run `bb apply manifest.jsonl --dry-run` to see what would change, then without `--dry-run` to write it. Running the same manifest again writes nothing.
8. **Don't**: don't add `--host 0.0.0.0` to open the server to the LAN unless the user asks for it (Bowerbird has no login). When registering AI output, pass `--source` (made from it) or `--reference` (only looked at it, e.g. a screenshot that gets retaken) and `--prompt`, so lineage and provenance are complete. MCP has no delete tool; deleting is left to people in the browser. When done, `bb changes --by agent:<your-name>` lists the assets you changed and the files to commit.

## Features

### Browse and search

| Feature | Details |
|---------|---------|
| Three layouts | Grid, masonry, list; adjustable grid size, hover turntable for models, waveforms for audio, duration for video |
| Folders and smart folders | Folders carry a display name, icon and defaults (stage, review-free, tags); smart folders save a set of filters |
| Search | Keywords plus structured syntax: `stage:runtime format:model "tris:<5000" tag:chest -tag:deprecated review:approved`; facets; semantic search via plugins |
| Tags | Groups, colours, aliases, rename and merge; AI-suggested tags stay apart from human ones until accepted |
| Upload and registration | Drop files in to register them; on name clashes choose new version, keep both or skip; files added to the folder outside Bowerbird are picked up by the scanner, which writes nothing |

### Preview and compare

| Feature | Details |
|---------|---------|
| Images | PNG, JPG, WebP, GIF, SVG, AVIF; single channels, background switch, colour picker; turnaround grid and target size |
| Video and audio | MP4, WebM, MOV with in/out loop and speed; WAV, MP3, OGG, FLAC with waveform and region loop |
| 3D models | GLB, glTF, FBX; PBR channels, wireframe, UV checker, back-face check, swipe and multi-channel split, perspective and orthographic, dimensions, animation, captures |
| Documents | Markdown, HTML, TXT, JSON, and shader / config text files (GLSL, HLSL, YAML, TOML, CSV, XML, …); web prototypes run in a sandbox |
| Compare | Any two assets or two versions; side by side, swipe, overlay, difference, with a field-by-field info table |

### Creation and cleanup

- **Canvas and generation (Experimental)**. Start with a blank canvas or an existing asset. Connect nodes to generate images, textures and 3D models. Finalize a candidate and save further iterations as versions. Drafts stay on this machine.
- **Modeling (Experimental)**. Edit model source in the browser, preview it and build a GLB.
- **3D scenes**. Select one or more models and choose **Add to scene…** to place them in an existing scene.
- **Discard**. Hide unwanted assets from everyday browsing and search. Restore them from the Discarded view or move them to the trash.
- **Version snapshots**. File contents are saved by default for preview, comparison and restoration.

### Relations and lineage

| Feature | Details |
|---------|---------|
| Four relation types | Source (what it was made from), reference (what it was made looking at; no alert when that changes), uses (what it needs, e.g. a model's textures), belongs (which design object it is part of) |
| Relation graph | Upstream and downstream on one screen; stale upstreams and broken links have their own line styles; swap a reference target in place |
| Provenance | Method, tool, prompt, parameters, batch id; kept in the asset's own `.bmeta` and correctable; inputs are its source and reference relations, with the inputs' content hashes at the time |
| Version records | Every content change records its hash, time, actor and note; keeping old content is up to a version-store plugin |

### Review and integrity

| Feature | Details |
|---------|---------|
| Material stage | Reference, production, runtime: one stage per asset |
| Review | Pending, approved, rejected, review-free; a review queue you can work through from the keyboard |
| Integrity issues | Missing files, broken references, duplicate identities, sync-conflict copies, stale upstreams, failed processing, each with its own fixes |
| Trash | Every delete goes to the trash first, kept for 7 days by default; deleting a referenced asset asks first |

### For agents

Use `bb --lang en search hero` for English results or `bb mcp --lang en` for English MCP tools.

| Feature | Details |
|---------|---------|
| HTTP API | `/api/v1`, multiple libraries, one error model; SSE event stream for changes |
| MCP | The 19 tools are search, get, trace, add, apply, tag, retarget, export, render, build, health, changes, rescan, version-store, sync, create, action, vocabulary (library conventions) and folder (folder defaults). There is no delete tool. |
| CLI | `bb search / get / trace / add / apply / tag / retarget / export / render / build / health / resolve / changes / rescan / version-store / sync / rm / untrack / create / action / vocabulary / folder` share the capability table with MCP. The CLI also provides `init / serve / plugin / mcp`. All support `--json` and work without a running server. |
| Audit trail | Every write records its actor; agent searches can be limited to approved assets |
| Wanted-state writes | Say what an asset should have and only the difference is written: one manifest for a batch, `--dry-run` to preview, safe to re-run |
| Creation | AI services plug in as plugins; their output is registered with provenance and source relations |

### Plugins

The kernel knows no file format, AI service or version-control system; all of those are plugins. The eleven built-in plugins (image, video, audio, 3D model, 3D scene, document and keyword search always on, version snapshots on by default, and experimental image and texture generation, Tripo3D model generation and modeling optional, enabled per library) use the same API as third-party ones, across twelve extension points: formats, viewers, compare views, thumbnails, enrichers, validators, search, creators, actions, version stores, access control and UI slots. See [plugin development](docs/plugin-development.md).

## Deployment

| Scenario | How |
|----------|-----|
| Just you | `bb serve <folder>`; only this computer can reach it |
| Small team on a LAN | `bb serve <folder> --host 0.0.0.0`; others on the LAN open it in a browser |
| NAS or server | Build an image from the repository's `Dockerfile` and mount the library folder and a data volume; see the [usage guide](docs/usage.md#docker-部署) |

> **Bowerbird has no login and no permissions.** Once LAN access is on, anyone who can reach the port can read and write the whole library and install plugins. Use it only on a trusted network; for access from outside, put it behind a reverse proxy with authentication and never expose it directly to the internet.

## Known limitations

- Snapshots use space on the library drive. The first overwrite by an external editor can lose the original if it was never saved. Git LFS and Lore require separate installation. In read-only mode they can only retrieve committed content.
- Video playback depends on the browser: formats such as ProRes show "this browser can't play this video".
- OBJ, `.hdr` and other formats have no built-in plugin; they show as unknown formats but can still be registered, tagged and related.
- The UI supports Simplified Chinese, English, Japanese and Korean. Agent summaries, CLI output and MCP messages are available in Chinese and English. Japanese and Korean use English for these messages.
- Fully tested only in Chromium-based browsers; 3D preview needs WebGL 2.

## Development

Requires Node 22 (≥ 22.12) and pnpm 10. The sample libraries the tests use are not kept in the repository; they are generated the first time you run the tests, which needs [ffmpeg](https://ffmpeg.org).

```bash
pnpm install && pnpm build && pnpm test   # build everything, unit and integration tests
pnpm e2e                                  # browser tests (Playwright, needs Chromium)
node tests/perf/run-perf.mjs              # 100k-asset performance benchmark
pnpm serve:xingluo                        # generate a copy of the sample library and start on it
```

| Directory | Contents |
|-----------|----------|
| `packages/schema` | Data structures for the disk format, API and events, shared by every package |
| `packages/core` | Kernel: libraries, scan reconciliation, index, queries, job pipeline, plugin host |
| `packages/server` | HTTP API, event stream, serves the web shell |
| `packages/web` | Web shell (React, Tailwind, three.js) |
| `packages/cli`, `packages/mcp` | `bb` CLI, the capability table shared by the CLI and MCP, MCP server |
| `packages/plugin-sdk`, `packages/plugin-build` | Plugin SDK and plugin build tool |
| `packages/bowerbird` | The npm package users install, with the built-in plugins and the built web shell |
| `plugins/` | The eleven built-in plugins, including version snapshots and three opt-in experimental plugins |
| `fixtures/` | Generators for the sample libraries, 100k-asset generator, test-only plugin |
| `design/` | Interactive prototype and design system |
| `.spec/` | Feature design docs and decision records (ADRs) |

The design docs, decision records and usage guide are written in Chinese.

## License

Bowerbird is source-available under the [PolyForm Shield License 1.0.0](https://polyformproject.org/licenses/shield/1.0.0), with an Additional Permission and a Trademarks notice from LumioGames. The full text is in [LICENSE](LICENSE). In short:

| You may | You may not |
|---------|-------------|
| Use Bowerbird to manage the assets of your own games, apps and websites, as a person, a team or a company, including commercial projects | Use Bowerbird or a changed version to build a competing product, such as an asset manager, a digital asset management system or a game development tool, paid or free |
| Write and distribute plugins for Bowerbird, including paid ones; your plugin's own code can be under any license you choose | Republish it under another name or with a new skin |
| Star, fork, change it and send pull requests; use it for learning, teaching and research | Use the Bowerbird, Lumio or LumioGames names and logos as your own brand |
| Say "works with Bowerbird" or "assets managed with Bowerbird" in your product or plugin | |

The three packages plugins are built with are under the [MIT License](packages/plugin-sdk/LICENSE) and free of the limits above: the plugin SDK `@bowerbird/plugin-sdk`, the plugin build tool `@bowerbird/plugin-build` and the shared schema `@bowerbird/schema`.

To build Bowerbird into your own engine, development tool or asset management product, contact us through [Lumio Games (lumio.games)](https://lumio.games/) for a separate license. The English text in LICENSE is authoritative.

Third-party components bundled in the packages (React, Radix UI, three.js, markdown-it, …) keep their own licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) (in Chinese, with the original license texts).

## MCP Server Directories & Glama Listing

Bowerbird is published on [npm (`bowerbird`)](https://www.npmjs.com/package/bowerbird), the [Official MCP Registry (`io.github.LumioGames/bowerbird`)](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.LumioGames%2Fbowerbird/versions/latest), [Glama](https://glama.ai/mcp/servers/LumioGames/Bowerbird), and [ModelScope MCP Plaza](https://modelscope.cn/mcp/servers/LumioGames/Bowerbird).

[![Bowerbird MCP server](https://glama.ai/mcp/servers/LumioGames/Bowerbird/badges/score.svg)](https://glama.ai/mcp/servers/LumioGames/Bowerbird)

Before installing locally, visit the [Bowerbird MCP server listing on Glama](https://glama.ai/mcp/servers/LumioGames/Bowerbird) to:

- browse all 19 MCP tool definitions and check the server's quality score
- test the server online using [MCP Inspector](https://glama.ai/mcp/inspector)

Standard stdio MCP client configuration (Claude Code, Codex, Cursor, OpenCode, DeepSeek Harness):

```json
{
  "mcpServers": {
    "bowerbird": {
      "command": "npx",
      "args": ["-y", "bowerbird", "mcp", "--name", "modeler"]
    }
  }
}
```

## Lumio Games Ecosystem

Bowerbird is part of the public toolchain from [Lumio Games (lumio.games)](https://lumio.games/), an AI-Native game development platform built for commercial-grade games (China mainland mirror: [lumiogames.cn](https://lumiogames.cn/)):

- **[Lumio Games](https://lumio.games/)** — Cross-platform instant-play browser game platform (China mainland: [lumiogames.cn](https://lumiogames.cn/))
- **[Lumio Games Studio](https://lumio.games/studio/)** — Free serverless game hosting, release management, SDK docs, and author API keys
- **[Engineering Blog](https://blog.lumio.games/)** — Game systems, AI workflows, and engineering notes (China mainland: [blog.lumiogames.cn](https://blog.lumiogames.cn/))
- **[Developer Wiki](https://wiki.lumio.games/docs/index.html)** — *Vibe Games: All You Need*: multilingual AI game dev & 20-platform publishing handbook in EN/JA/KO/ZH (China mainland: [wiki.lumiogames.cn](https://wiki.lumiogames.cn/docs/index.html))
- **Related Guides & Free Tools**: [Bowerbird Local 3D Asset & MCP Deep Dive](https://blog.lumio.games/posts/bowerbird-game-asset-manager-mcp.html) · [AI Game Asset Pipeline Guide](https://wiki.lumio.games/docs/ai-asset-pipeline.html) · [PNG Alpha & Halo Checker](https://lumio.games/tools/alpha-checker.html) · [Three.js 10-Preset Lighting Study](https://blog.lumio.games/lighting/)
- **[LGUI](https://github.com/LumioGames/LGUI)** — Engine-independent game UI framework for AI agents with browser preview and Unity export (source-available)
- **[LumioTemplate](https://github.com/LumioGames/LumioTemplate)** — AI-coding game starter template for Claude Code, Codex, and Cursor (source-available)
- **[LumioSDK](https://github.com/LumioGames/LumioSDK)** — `@lumiogames/sdk` for sign-in, cloud saves, leaderboards, achievements, and chat (source-available)
- **[LumioAgentSpec](https://github.com/LumioGames/LumioAgentSpec)** — Spec-driven multi-agent development and review framework plugin (MIT)
