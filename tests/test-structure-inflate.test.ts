import { describe, expect, test } from "bun:test";
import { gzipSync, gunzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";
import { readableTextBytes } from "../apps/desktop/vite/browser-dev/file-helpers";

// Browser reads of compressed files use the shared bounded decoder; see test-compressed-routes.test.tsx.
describe("bounded structure decompression", () => {
  test("server and CLI entry points reject inflation before conversion", () => {
    const bomb = gzipSync(Buffer.alloc(64 * 1024 * 1024 + 1, 32));
    expect(readableTextBytes(gzipSync(Buffer.from("ordinary")), "maegz").toString()).toBe("ordinary");
    expect(() => readableTextBytes(bomb, "maegz")).toThrow();
    const shellServerSource = readFileSync(new URL("../scripts/agent-shell-server.mjs", import.meta.url), "utf8");
    const shellStart = shellServerSource.indexOf("function readableTextBytes(");
    const shellEnd = shellServerSource.indexOf("\nfunction ", shellStart + 1);
    const shellCode = new Bun.Transpiler({ loader: "ts" }).transformSync(shellServerSource.slice(shellStart, shellEnd));
    const readShell = new Function("gunzipSync", `${shellCode}\nreturn readableTextBytes;`)(gunzipSync);
    expect(readShell(gzipSync(Buffer.from("ordinary")), "maegz").toString()).toBe("ordinary");
    expect(() => readShell(bomb, "maegz")).toThrow();
    const source = readFileSync(new URL("../scripts/agent-preview.mjs", import.meta.url), "utf8");
    const start = source.indexOf("function preparePreviewPayload(");
    const end = source.indexOf("\nfunction previewExtension(", start);
    let conversions = 0;
    const prepare = new Function("gunzipSync", "basename", "isPreferredTextArtifact", "previewExtension", "coordinateArtifactExtensions", "textArtifactExtensions", "isMaestroPreviewFile", "maestroPdbDataFromText", "inferFormat", "isBinaryFormat", `${source.slice(start, end)}\nreturn preparePreviewPayload;`)(
      gunzipSync, basename, () => false, (path: string) => extname(path).slice(1), new Set(), new Set(), () => true,
      () => { conversions++; return { text: "PDB" }; }, () => "mae", () => false,
    );
    expect(prepare("small.mae.gz", gzipSync(Buffer.from("ordinary"))).format).toBe("pdb");
    expect(() => prepare("bomb.mae.gz", bomb)).toThrow();
    expect(conversions).toBe(1);
  });
});
