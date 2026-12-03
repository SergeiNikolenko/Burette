# burette-mcp

Zero-install `uvx` launcher for Burette's local stdio MCP server and inline MCP Apps molecular viewer.
Uses `nodejs-wheel-binaries` so users do not need to install Node.js, Bun, or build anything locally.

## Quick Start

From a repository checkout:

```bash
PYTHONPATH=packages/burette-mcp/src python3 -m burette_mcp
```

## Building a Standalone Wheel

From the repository root:

```bash
node scripts/build-burette-mcp.mjs
uv build packages/burette-mcp
uvx --from packages/burette-mcp/dist/burette_mcp-*.whl burette-mcp
```

This stages `mcp/lib/server-bundle.mjs`, `.codex-plugin/plugin.json`, and the vendored Mol* assets into `src/burette_mcp/bundle/`.

