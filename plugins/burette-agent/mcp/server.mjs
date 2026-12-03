import { readFileSync } from "node:fs";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { pluginPath } from "./lib/plugin-root.mjs";
import { registerDeepLinks } from "./registrations/deep-links/register.mjs";
import { registerFetch } from "./registrations/fetch/register.mjs";
import { registerGeometryEdit } from "./registrations/geometry-edit/register.mjs";
import { registerInlineApps } from "./registrations/inline-apps/register.mjs";
import { registerMolecularReport } from "./registrations/molecular-report/register.mjs";
import { registerMolecularWorkspace } from "./registrations/molecular-workspace/register.mjs";
import { registerMvsStory } from "./registrations/mvs-story/register.mjs";
import { registerMoleculeTable } from "./registrations/molecule-table/register.mjs";
import { registerTrajectoryReview } from "./registrations/trajectory-review/register.mjs";

const pluginManifest = JSON.parse(readFileSync(pluginPath(".codex-plugin", "plugin.json"), "utf8"));

const server = new McpServer(
  {
    name: pluginManifest.name,
    version: pluginManifest.version,
  },
  {
    instructions:
      "Expose Burette tools. Skills own workflow routing. MCP tools wrap the repository CLI, validate bounded molecular artifacts, and provide control surfaces for structures, molecule collections, trajectories, and molecular reports.",
  },
);

registerFetch(server);
registerDeepLinks(server);
registerMolecularWorkspace(server);
registerGeometryEdit(server);
registerInlineApps(server);
registerMvsStory(server);
registerMoleculeTable(server);
registerTrajectoryReview(server);
registerMolecularReport(server);

const transport = new StdioServerTransport();
await server.connect(transport);
