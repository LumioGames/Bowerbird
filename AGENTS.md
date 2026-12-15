# Bowerbird — Guide for AI Coding Agents

Concise entry for AI coding agents installing, operating, or contributing to **Bowerbird** (a source-available game asset manager from [Lumio Games（lumiogames.cn）](https://lumiogames.cn/), overseas mirror [lumio.games](https://lumio.games/)).

## 1. Using Bowerbird (CLI & MCP)

### Prerequisites & Install

- **Node.js**: `>=22.12` (do not replace the user's system Node without asking).
- **Install CLI & MCP server** (`bb` and `bowerbird` are aliases):
  ```bash
  npm install -g bowerbird
  # Without global install permission, substitute `npx -y bowerbird` for `bb`
  ```
- **Run from source** (inside this monorepo):
  ```bash
  pnpm install && pnpm build
  node packages/cli/dist/index.js serve <library-folder>
  ```

### Quick Commands (`packages/cli`)

All subcommands support `--json` and work without a running server (when `bb serve` is running, commands reuse it for faster queries and thumbnail generation):

```bash
bb init <library-folder>              # Initialize .bowerbird/ without touching existing files
bb serve <library-folder>             # Optional web UI on http://127.0.0.1:7420
bb health --json                      # Integrity check + folder default hints
bb vocabulary --json                  # Inspect library stages, tags, relations, folder defaults
bb search <query> --json              # Structured search (e.g. stage:runtime format:model)
bb create --json                      # List enabled creators (optional built-ins include bowerbird.gen-image, bowerbird.gen-model and bowerbird.modeling)
bb apply <manifest.jsonl> --dry-run   # Preview wanted-state batch metadata writes
bb apply <manifest.jsonl>             # Idempotently apply metadata manifest
bb changes --by agent:<name>          # Review assets & files modified by this agent
```

### MCP Server Setup (`packages/mcp`)

`bb mcp` serves 19 tools over stdio (`bb_search`, `bb_get`, `bb_trace`, `bb_add`, `bb_apply`, `bb_tag`, `bb_retarget`, `bb_export`, `bb_render`, `bb_build`, `bb_health`, `bb_changes`, `bb_rescan`, `bb_version-store`, `bb_sync`, `bb_create`, `bb_action`, `bb_vocabulary`, `bb_folder`). By design, MCP exposes **no delete tool**.

- **Claude Code**:
  ```bash
  claude mcp add bowerbird -- bb mcp --name <agent-name> --library <library-name>
  ```
- **`.mcp.json` / `claude_desktop_config.json`**:
  ```json
  {
    "mcpServers": {
      "bowerbird": {
        "command": "bb",
        "args": ["mcp", "--name", "modeler", "--library", "<library-name>"]
      }
    }
  }
  ```

### Operating Guardrails

- **Never pass `--host 0.0.0.0`** unless the user explicitly asks — Bowerbird has no built-in authentication.
- **Record provenance**: when registering AI-generated outputs, pass `--source` (derived from) or `--reference` (looked at only) and `--prompt`.
- **Dry-run batch writes**: always preview JSONL manifests with `bb apply <file> --dry-run` before writing.

## 2. Contributing to This Repository

Read the repo's authoritative `.spec/` entry docs before modifying code (also loaded in Claude Code via `CLAUDE.md`):

- [`.spec/AGENTS.md`](.spec/AGENTS.md) — Project overview, boundaries, and verification commands
- [`.spec/knowledge/README.md`](.spec/knowledge/README.md) — Architecture & feature docs index
- [`.spec/rules/system.md`](.spec/rules/system.md) — Repository-specific rules

Core workspace commands (Node `>=22.12`, pnpm 10, `ffmpeg` for sample fixtures):

```bash
pnpm install && pnpm build && pnpm test
pnpm e2e
```

## 3. Key Docs & Links

- Usage & CLI / MCP / HTTP / Docker reference: [docs/usage.md](docs/usage.md)
- Plugin development: [docs/plugin-development.md](docs/plugin-development.md) · LookDev: [docs/lookdev.md](docs/lookdev.md)
- README: [README.md](README.md) (中文) · [README.en.md](README.en.md) (English)
- Official links: [Lumio Games（lumiogames.cn）](https://lumiogames.cn/) · [创作中心](https://lumiogames.cn/studio/) · Overseas: [lumio.games](https://lumio.games/)
- License: source-available (PolyForm Shield 1.0.0 + Additional Permission, see [LICENSE](LICENSE); `@bowerbird/plugin-sdk`, `@bowerbird/plugin-build`, `@bowerbird/schema` are MIT).
