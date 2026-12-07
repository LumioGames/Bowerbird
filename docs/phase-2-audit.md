# Phase 2 generation and canvas audit

## Findings and fixes

| Area | Finding and resulting behavior |
| --- | --- |
| Workspace and lineage | Standalone canvases had two inspectors, and detail canvases could draw sources as descendants. The canvas now owns its inspector, restores the browse inspector when switching to the classic graph, and lays out multi-hop sources before their derivatives. |
| Candidate identity | Editing from the filmstrip could use candidate #1 while showing #2. Quick Look, inline picks, local edits and downstream requests now carry the selected job and candidate IDs. Picking a derivative registers the ancestors actually used and records their source relations. Changing a selection marks existing dependent rounds for explicit regeneration. |
| Image requests and measurements | OpenAI edits validate the original image and same-size transparent PNG layer before submission. GPT Image 2.6 omits `input_fidelity`. Painted markup and cutout masks use their respective alpha conventions. Feathering stays inside the selected region. PNGs report measured dimensions, transparency, warnings and, for seamless textures, horizontal and vertical seam scores. The plugin also handles indexed PNGs, requested-size mismatches, Gemini and Imagen request formats, Diffusion parameters and horizontal turnaround sheets. |
| Studio canvas | Tiles expose indexed previews and inline picks. Selected edges support a highlighted disconnect action and Delete. The HUD adds topological layout, fit and a navigable minimap. File drops register at the pointer in the active library folder. Generate works from a focused prompt. The canvas also supports keyboard preview, duplicate, undo and inspector toggle. Draft writes stay ordered through navigation, and finalized branches support read-only inspection and forking. |
| Quick Look | Candidate navigation, RGB and alpha channels, tiling, quadrant inspection and redline pins follow the active file. Warnings and measured PNG metrics appear together. Staged models use the existing model renderer for orbit, zoom, PBR, wireframe, normals and UV. Geometry counts come from the format probe when available. The topology label records the requested topology. File size, download and pick remain available. |
| Tripo generation | The public v2 endpoint was retired. Public REST now uses v3 uploads, task-specific submission routes and task queries. Explicit custom v2 gateways retain their protocol. Each candidate and optional humanoid rig stage has its own checkpoint. Model inputs support retopology or rigging. The REST adapter uploads source files before submission and maps turnaround sheets to the supplied camera angles. [Tripo migration guide](https://developers.tripo3d.ai/en/docs/migration-v2-to-v3), [SDK retirement notice](https://github.com/Tripo-Developer/tripo-python-sdk/blob/master/docs/API.md) |
| Credentials and transports | Profile keys stay machine-scoped and write-only across reads, reordering and partial updates. Changing a bound endpoint or launcher clears the old credential unless its replacement is supplied. MCP discovery follows pagination and uses advertised parameters. Installed stdio executables launch directly, diagnostics show copyable remediation commands, and remote inputs never depend on a local filename. |
| Persistence and packaging | Candidate paths resolve inside the producing plugin's temporary directory. Core serializes picks, preserves checkpointed jobs across shutdown, prevents removal of required ancestors, and expires unused temporary candidates after seven days. Workspace files use collision-resistant names and atomic writes. CLI and MCP can pass staged inputs and keep a temporary local service alive until generation settles. The core contracts remain provider-independent. Both generation plugins remain opt-in. The main package gained no runtime dependencies. |

## Verification


Every command used Node `v24.23.0` and pnpm `10.30.3` with `/opt/homebrew/opt/node@24/bin` first on `PATH`.

| Check | Result |
| --- | --- |
| `pnpm build` | Passed. Vite reported its chunk-size warning. |
| `pnpm test` | 160 files passed and 17 failed. Of 1,760 tests, 1,602 passed, 23 failed and 135 were skipped. Vitest also reported one unhandled listener error. |
| Web project within the full test run | All 79 files passed. 555 tests passed and one platform-conditional test was skipped. This includes the canvas, detail, icon and localization suites. |
| `pnpm --filter bowerbird run prepack` | Passed. The staged package contains the web shell, eight bundled plugins and licenses. Both packaged generation plugins loaded with the optional flag. |
| `pnpm --filter @bowerbird/e2e exec playwright test tests/a-forge.spec.ts tests/b-detail.spec.ts tests/b-relations.spec.ts tests/b-settings.spec.ts tests/d-generation-canvas.spec.ts` | 51 discovered. 12 failed during setup and 39 did not run. No browser assertions executed. |
| `pnpm --filter @bowerbird/e2e run typecheck` | Passed. |
| `pnpm test:bench` | All 37 benchmarks passed across four files. |
| Focused generation, pipeline, secrets and canvas regressions | 35 passed across six files. Two loopback fixtures were excluded from this focused run. Both were attempted in the full suite. A real stdio MCP child completed discovery, generation and polling. |
| In-process integration using the packaged image plugin | Passed through the typed HTTP client, Fastify routes, core and a new disk-backed library. The fixture received the exact bytes of unpicked candidate #2 on the edit request. Pixel checks confirmed the original color outside the markup and the edited color in the center. Picking the derivative registered exactly two assets and its source relation pointed to #2. The fresh library initially had no creators. The machine-settings response omitted the fixture key. |
| `git diff --check` | Passed. |

Local TCP listeners failed with `listen EPERM` on `127.0.0.1`, affecting server, CLI, provider and MCP fixtures. Five native watcher assertions also failed. An independent single-directory watcher reported `EMFILE`. Chromium startup failed at the macOS Mach-port permission check. Automatic approval review rejected requests to run the full tests and Playwright with the required access, returning `approval request failed`. Full Phase 1 regression and browser visual verification remain open. Provider request and response checks used deterministic fixtures. No paid provider calls were made.

## Changed files

The 54 paths below changed during this audit, including this report. Paths are relative to the repository root.

| Directory | Files |
| --- | --- |
| `.spec/knowledge/features/` | [generation-pipelines.md](../.spec/knowledge/features/generation-pipelines.md) |
| `docs/` | [phase-2-audit.md](../docs/phase-2-audit.md), [usage.md](../docs/usage.md) |
| `e2e/tests/` | [d-generation-canvas.spec.ts](../e2e/tests/d-generation-canvas.spec.ts) |
| `packages/cli/src/` | [program.ts](../packages/cli/src/program.ts) |
| `packages/core/src/` | [canvases/store.ts](../packages/core/src/canvases/store.ts), [contracts.ts](../packages/core/src/contracts.ts), [pipeline/__tests__/generation-primitives.test.ts](../packages/core/src/pipeline/__tests__/generation-primitives.test.ts), [pipeline/pipeline.ts](../packages/core/src/pipeline/pipeline.ts), [plugins/library-plugins.ts](../packages/core/src/plugins/library-plugins.ts), [service/service.ts](../packages/core/src/service/service.ts) |
| `packages/mcp/src/` | [capabilities.ts](../packages/mcp/src/capabilities.ts), [tools.ts](../packages/mcp/src/tools.ts) |
| `packages/pipeline-kit/src/` | [__tests__/pipeline-kit.test.ts](../packages/pipeline-kit/src/__tests__/pipeline-kit.test.ts), [diagnostics.ts](../packages/pipeline-kit/src/diagnostics.ts), [image-ops.ts](../packages/pipeline-kit/src/image-ops.ts), [mcp-client.ts](../packages/pipeline-kit/src/mcp-client.ts), [openai-images.ts](../packages/pipeline-kit/src/openai-images.ts), [png-inspect.ts](../packages/pipeline-kit/src/png-inspect.ts) |
| `packages/plugin-sdk/src/` | [server.ts](../packages/plugin-sdk/src/server.ts), [web/types.ts](../packages/plugin-sdk/src/web/types.ts) |
| `packages/schema/src/` | [api.ts](../packages/schema/src/api.ts), [views.ts](../packages/schema/src/views.ts) |
| `packages/server/src/` | [__tests__/secrets-nested.test.ts](../packages/server/src/__tests__/secrets-nested.test.ts), [app.ts](../packages/server/src/app.ts), [secrets.ts](../packages/server/src/secrets.ts) |
| `packages/web/src/canvas/` | [CanvasMinimap.tsx](../packages/web/src/canvas/CanvasMinimap.tsx), [CanvasPage.tsx](../packages/web/src/canvas/CanvasPage.tsx), [CreationCanvas.tsx](../packages/web/src/canvas/CreationCanvas.tsx), [DynamicInspector.tsx](../packages/web/src/canvas/DynamicInspector.tsx), [LocalEditModal.tsx](../packages/web/src/canvas/LocalEditModal.tsx), [__tests__/canvas.test.tsx](../packages/web/src/canvas/__tests__/canvas.test.tsx), [canvas.css](../packages/web/src/canvas/canvas.css), [types.ts](../packages/web/src/canvas/types.ts) |
| `packages/web/src/` | [components/hosts.ts](../packages/web/src/components/hosts.ts), [detail/DetailPage.tsx](../packages/web/src/detail/DetailPage.tsx), [i18n/en/shell.ts](../packages/web/src/i18n/en/shell.ts), [i18n/ja/shell.ts](../packages/web/src/i18n/ja/shell.ts), [i18n/ko/shell.ts](../packages/web/src/i18n/ko/shell.ts), [i18n/zh/shell.ts](../packages/web/src/i18n/zh/shell.ts), [overlays/quicklook.tsx](../packages/web/src/overlays/quicklook.tsx), [pages/shared/test/fake.ts](../packages/web/src/pages/shared/test/fake.ts), [shell/ShellLayout.tsx](../packages/web/src/shell/ShellLayout.tsx) |
| `plugins/gen-image/` | [package.json](../plugins/gen-image/package.json), [src/__tests__/gen-image.test.ts](../plugins/gen-image/src/__tests__/gen-image.test.ts), [src/presets.ts](../plugins/gen-image/src/presets.ts), [src/schema.ts](../plugins/gen-image/src/schema.ts), [src/server.ts](../plugins/gen-image/src/server.ts) |
| `plugins/gen-model/` | [package.json](../plugins/gen-model/package.json), [src/__tests__/gen-model.test.ts](../plugins/gen-model/src/__tests__/gen-model.test.ts), [src/rest.ts](../plugins/gen-model/src/rest.ts), [src/server.ts](../plugins/gen-model/src/server.ts) |
| `plugins/model/src/web/` | [index.tsx](../plugins/model/src/web/index.tsx), [viewer/CandidateViewer.tsx](../plugins/model/src/web/viewer/CandidateViewer.tsx) |
