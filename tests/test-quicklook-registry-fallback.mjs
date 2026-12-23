#!/usr/bin/env bun
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

if (process.platform !== 'darwin') {
  console.log('SKIP Quick Look registry fallback: requires macOS Swift runtime.');
  process.exit(0);
}
const temporary = mkdtempSync(join(tmpdir(), 'burette-registry-fallback-'));
const contents = join(temporary, 'RegistryFallback.app/Contents');
mkdirSync(join(contents, 'MacOS'), { recursive: true });
mkdirSync(join(contents, 'Resources'));
cpSync('config/preview-formats.json', join(contents, 'Resources/preview-formats.json'));
const harness = join(temporary, 'main.swift');
writeFileSync(harness, `
import Foundation
final class PreviewViewController: NSObject {}
for ext in ["cjson", "mrc", "map", "ccp4"] {
    let plan = BuretteCoreBridge.previewPlan(fileExtension: ext, requestedMode: "auto")!
    precondition(plan.strategy == (ext == "cjson" ? "external" : "direct"))
    let format = BuretteCoreBridge.format(fileExtension: ext)!
    precondition(format.molstarFormat == (ext == "cjson" ? "cjson" : "ccp4"))
    precondition(format.isBinary == (ext != "cjson"))
    precondition(format.isExternalXyzrenderOnly == (ext == "cjson"))
    for requested in ["auto", "molstar", "xyzrender-external"] {
        let policy = BuretteRendererPolicy.resolve(format: format, requestedMode: requested, fileExtension: ext)
        precondition(policy.renderer == (ext == "cjson" ? "xyzrender-external" : "molstar"))
        precondition(policy.molstarAvailable == (ext != "cjson"))
    }
}
precondition(BuretteCoreBridge.quickLookSizeLimit(fileExtension: "pdb") == 35 * 1024 * 1024)
precondition(BuretteCoreBridge.quickLookSizeLimit(fileExtension: "xtc") == 75 * 1024 * 1024)
precondition(BuretteCoreBridge.quickLookSizeLimit(fileExtension: "unknown") == 20 * 1024 * 1024)
let xtcPlan = BuretteCoreBridge.previewPlan(fileExtension: "xtc", requestedMode: "auto")!
precondition(xtcPlan.strategy == "trajectory" && xtcPlan.primary?.binary == true && xtcPlan.capabilities.hasTrajectoryControls)
let sdfGridPlan = BuretteCoreBridge.previewPlan(fileExtension: "sdf", requestedMode: "grid2d")!
precondition(sdfGridPlan.strategy == "grid" && sdfGridPlan.renderer == "grid2d")
let comPlan = BuretteCoreBridge.previewPlan(fileExtension: "com", requestedMode: "auto")!
precondition(comPlan.strategy == "external" && comPlan.renderer == "molstar" && comPlan.converter?.required == true)
precondition(comPlan.fallbacks.contains { $0.renderer == "xyzrender-external" })
precondition(BundledFormatRegistry.canOpenInVesta(fileExtension: "cif") == true)
precondition(BundledFormatRegistry.canOpenInVesta(fileExtension: "vasp") == true)
precondition(BundledFormatRegistry.canOpenInVesta(fileExtension: "pdb") == false)
precondition(BuretteCoreBridge.format(fileExtension: "not-a-structure") == nil)
precondition(BundledFormatRegistry.supportedExtension("CJSON") == true)
print("Quick Look bundled registry routing passed in-process without subprocess bridge")
`);
try {
  const binary = join(contents, 'MacOS/registry-fallback');
  const compile = spawnSync('xcrun', ['swiftc', 'PreviewExtension/RendererPolicy.swift', harness, '-o', binary],
    { encoding: 'utf8', timeout: 60000 });
  assert.equal(compile.status, 0, compile.stderr);
  const run = spawnSync(binary, [], { encoding: 'utf8', timeout: 15000 });
  assert.equal(run.status, 0, run.stderr);
  console.log(run.stdout.trim());
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
