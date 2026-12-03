"""Launch Burette's bundled Node.js stdio MCP server using nodejs-wheel-binaries."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path


def resolve_node_binary() -> str:
    try:
        import nodejs_wheel  # type: ignore[import-not-found]

        bin_dir = getattr(nodejs_wheel, "ROOT_DIR", None)
        if bin_dir:
            candidate = Path(bin_dir) / ("node.exe" if os.name == "nt" else "bin/node")
            if candidate.is_file():
                return str(candidate)
        node_fn = getattr(nodejs_wheel, "node", None)
        if callable(node_fn):
            # Fallback to system lookup below when direct binary path is unavailable.
            pass
    except ImportError:
        pass
    system_node = shutil.which("node")
    if system_node:
        return system_node
    raise RuntimeError(
        "Could not locate a Node.js binary (neither nodejs-wheel-binaries nor system node was found)."
    )


def resolve_plugin_root() -> Path:
    override = os.environ.get("BURETTE_PLUGIN_ROOT")
    if override:
        return Path(override).expanduser().resolve()
    pkg_dir = Path(__file__).resolve().parent
    bundled = pkg_dir / "bundle"
    if (bundled / "mcp" / "lib" / "server-bundle.mjs").is_file():
        return bundled
    # Source checkout fallback (packages/burette-mcp/src/burette_mcp -> repo root)
    repo_plugin = pkg_dir.parents[3] / "plugins" / "burette-agent"
    if (repo_plugin / "mcp" / "lib" / "server-bundle.mjs").is_file():
        return repo_plugin
    raise FileNotFoundError(
        "Burette MCP bundle not found. Run `node scripts/build-burette-mcp.mjs` before packaging."
    )


def main(argv: list[str] | None = None) -> int:
    extra_args = list(sys.argv[1:] if argv is None else argv)
    plugin_root = resolve_plugin_root()
    bundle_path = plugin_root / "mcp" / "lib" / "server-bundle.mjs"
    node_bin = resolve_node_binary()
    env = os.environ.copy()
    env.setdefault("BURETTE_PLUGIN_ROOT", str(plugin_root))
    cmd = [node_bin, "--max-semi-space-size=1", str(bundle_path), "--stdio", *extra_args]
    if os.name != "nt":
        os.execvpe(node_bin, cmd, env)
    completed = subprocess.run(cmd, env=env, check=False)
    return int(completed.returncode)

