import { existsSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { ketcherUiPlugin } from "./vite/ketcher-ui";
import { nativeWorkspaceCspPlugin } from "./vite/native-workspace-csp";
import {
  deferKetcherCssPlugin,
  desktopManualChunks,
  ketcherRaphaelImportShimPlugin,
  resolveModulePreloadDependencies,
} from "./vite/build-plugins";
import {
  registerBrowserDevAppIconRoute,
  registerBrowserDevRdkitWasmRoute,
} from "./vite/browser-dev/assets";
import { registerBrowserDevAgentIntegrationRoute } from "./vite/browser-dev/agent-integration";
import { registerBrowserDevAgentSessionRoute } from "./vite/browser-dev/agent-session";
import { registerBrowserDevConformerJobRoutes } from "./vite/browser-dev/conformer-jobs";
import { registerBrowserDevInlineConformerRoute } from "./vite/browser-dev/conformer-inline";
import {
  browserDevConformerPythonStatus,
  generate3DConformerForBrowserDev as generateBrowserDevInlineConformer,
} from "./vite/browser-dev/conformer-inline-runner";
import {
  browserDevConformerStatus,
  prepareBrowserDevConformerJob,
  runBrowserDevConformerJob,
} from "./vite/browser-dev/conformer-runner";
import { registerBrowserDevKetcherPdbRoute } from "./vite/browser-dev/ketcher-pdb";
import { registerBrowserDevDescriptorRoutes } from "./vite/browser-dev/descriptors";
import {
  browserDevDescriptorGridSummary,
  browserDevDescriptorJobs,
  browserDevDescriptorPythonCandidates,
  browserDevDescriptorStatus,
  calculateBrowserDevDescriptors,
  calculateBrowserDevGridDescriptors,
  cancelBrowserDevGridDescriptors,
  cancelBrowserDevDescriptorInstall,
  installBrowserDevDescriptorRuntime,
} from "./vite/browser-dev/descriptor-runner";
import { registerBrowserDevRequestGuard } from "./vite/browser-dev/http";
import {
  registerBrowserDevFileContentRoutes,
  registerBrowserDevFileDiscoveryRoute,
} from "./vite/browser-dev/files";
import { canonicalExistingPath } from "./vite/browser-dev/file-discovery";
import {
  createBrowserDevFileRouteHelpers,
  loadDevFileExtensions,
} from "./vite/browser-dev/file-helpers";
import { registerBrowserDevFoldingResultRoute } from "./vite/browser-dev/folding-results";
import { registerBrowserDevInteractionDiagramRoute } from "./vite/browser-dev/interaction-diagram";
import { cancelBrowserDevJob, execFileAsync } from "./vite/browser-dev/job-processes";
import { registerBrowserDevMdsmoothRoute } from "./vite/browser-dev/mdsmooth";
import { registerBrowserDevModelRuntimeRoutes } from "./vite/browser-dev/model-runtime";
import { registerBrowserDevMsbuddyRoutes } from "./vite/browser-dev/msbuddy";
import {
  annotateBrowserDevSpectrumWithMsbuddy,
  browserDevMsbuddyStatus,
} from "./vite/browser-dev/msbuddy-runner";
import { registerBrowserDevNativeComputeRoute } from "./vite/browser-dev/native-compute";
import { registerBrowserDevRuntimeDoctorRoute } from "./vite/browser-dev/runtime-doctor";
import { registerBrowserDevSshRoutes } from "./vite/browser-dev/ssh";
import { registerBrowserDevXtbRoutes } from "./vite/browser-dev/xtb";
import {
  browserDevXtbStatus,
  installBrowserDevXtb,
  runBrowserDevXtbJob,
  selectBrowserDevXtbExecutable,
} from "./vite/browser-dev/xtb-runner";
import { registerBrowserDevXyzrenderRoute } from "./vite/browser-dev/xyzrender";
import {
  browserDevXyzrenderStatus,
  buildXyzrenderArgs,
  normalizeOrientationRef,
  normalizeXyzrenderControls,
  normalizeXyzrenderInputExtension,
  normalizeXyzrenderPreset,
  resolveConfigArgument,
  resolveEffectivePreset,
  resolveXyzrenderExecutable,
  XYZRENDER_PRESET_OPTIONS,
} from "./vite/browser-dev/xyzrender-controls";

const desktopRoot = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const hostedMcpBuild = process.env.VITE_BURETTE_BUILD_IDENTIFIER === "hosted-mcp-widget";
const nativeMcpBuild = process.env.VITE_BURETTE_BUILD_IDENTIFIER === "native-mcp-workspace";
const prebuiltAgentShellBuild = Boolean(process.env.BURETTE_AGENT_SHELL_OUT_DIR);
const browserRuntimeRepoRoot = hostedMcpBuild || prebuiltAgentShellBuild ? "" : repoRoot;
const desktopDist = process.env.BURETTE_AGENT_SHELL_OUT_DIR
  ? resolve(process.env.BURETTE_AGENT_SHELL_OUT_DIR)
  : fileURLToPath(new URL("dist", import.meta.url));
const extraFsAllow = (process.env.BURETTE_DEV_FS_ALLOW ?? "").split(delimiter).filter(Boolean);
const defaultDevFileRoots = (process.env.BURETTE_DEV_DEFAULT_FILES ?? "").split(delimiter).filter(Boolean);
const defaultDesktopRoots = [
  join(homedir(), "Desktop", "BurettePreviewSamples"),
  join(homedir(), "Desktop", "BuretteMDAnalysisSamples"),
  join(homedir(), "Desktop", "xyzrender-main"),
].filter((path) => existsSync(path));
const defaultProjectFiles = [
  join(repoRoot, "samples", "large", "moses_10k.csv"),
].filter((path) => existsSync(path));
const defaultDevFileSources = defaultDevFileRoots.length > 0
  ? defaultDevFileRoots
  : [...defaultProjectFiles, ...defaultDesktopRoots];
const defaultFsAllow = defaultDevFileSources.map((path) => {
  try {
    return statSync(path).isDirectory() ? path : dirname(path);
  } catch (_) {
    return dirname(path);
  }
});
const BROWSER_DEV_APP_ICONS = {
  "default-app": join(repoRoot, "apps", "desktop", "src-tauri", "icons", "icon.png"),
  finder: "/System/Library/CoreServices/CoreTypes.bundle/Contents/Resources/FinderIcon.icns",
  maestro: async () => {
    if (process.platform !== "darwin" || !existsSync("/Applications")) return undefined;
    const standalone = "/Applications/Maestro.app/Contents/Resources/Maestro.icns";
    if (existsSync(standalone)) return standalone;
    try {
      const suites = (await readdir("/Applications"))
        .filter((name) => /^SchrodingerSuites\d{4}-\d+$/u.test(name))
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      return suites.map((suite) => join("/Applications", suite, "Maestro.app/Contents/Resources/Maestro.icns"))
        .find((path) => existsSync(path));
    } catch {
      return undefined;
    }
  },
  chimerax: "/Applications/ChimeraX-1.10.app/Contents/Resources/chimerax-icon.icns",
  pymol: "/Applications/PyMOL.app/Contents/Resources/pymol.icns",
  avogadro2: "/Applications/Avogadro2.app/Contents/Resources/avogadro.icns",
  datawarrior: "/Applications/DataWarrior.app/Contents/Resources/datawarrior.icns",
  vesta: "/Applications/VESTA.app/Contents/Resources/VESTA.icns",
};
const RDKIT_WASM_PATH = join(repoRoot, "PreviewExtension", "Web", "rdkit", "RDKit_minimal.wasm");
const RDKIT_CONFORMER_SCRIPT_PATH = join(repoRoot, "scripts", "rdkit_conformer.py");
const RDKIT_CREST_PREP_SCRIPT_PATH = join(repoRoot, "scripts", "rdkit_crest_prep.py");
const MDSMOOTH_RUNNER_PATH = join(repoRoot, "scripts", "mdsmooth_runner.py");
const BROWSER_DEV_GENERATED_FILES_ROOT = process.env.BURETTE_BROWSER_DEV_GENERATED_FILES_ROOT
  ? resolve(process.env.BURETTE_BROWSER_DEV_GENERATED_FILES_ROOT)
  : join(homedir(), ".cache", "burette", "generated-files");
const BROWSER_DEV_XTB_JOBS_ROOT = join(BROWSER_DEV_GENERATED_FILES_ROOT, "xTB Jobs");
const BROWSER_DEV_CONFORMER_JOBS_ROOT = join(BROWSER_DEV_GENERATED_FILES_ROOT, "Conformer Jobs");
const BROWSER_DEV_DERIVED_TOPOLOGY_ROOT = join(tmpdir(), "burette-browser-dev-derived-topology");
const browserDevGeneratedFileRoots = [BROWSER_DEV_GENERATED_FILES_ROOT, BROWSER_DEV_DERIVED_TOPOLOGY_ROOT];
const devFsAllowRoots = [repoRoot, ...defaultFsAllow, ...browserDevGeneratedFileRoots, ...extraFsAllow]
  .map(canonicalExistingPath);
const BROWSER_DEV_CCD_CACHE_ROOT = join(homedir(), ".cache", "burette", "ccd-ligands");
const DEV_FILE_EXTENSIONS = loadDevFileExtensions(repoRoot);
const { isDevFileReadAllowed, fileRoutes } = createBrowserDevFileRouteHelpers({
  devFileExtensions: DEV_FILE_EXTENSIONS,
  defaultDevFileSources,
  devFsAllowRoots,
});

const xtbRunnerContext = {
  isDevFileReadAllowed,
  xtbJobsRoot: BROWSER_DEV_XTB_JOBS_ROOT,
};
const conformerRunnerContext = {
  isDevFileReadAllowed,
  conformerJobsRoot: BROWSER_DEV_CONFORMER_JOBS_ROOT,
  ccdCacheRoot: BROWSER_DEV_CCD_CACHE_ROOT,
  rdkitCrestPrepScriptPath: RDKIT_CREST_PREP_SCRIPT_PATH,
};
const generate3DConformerForBrowserDev = (body: Record<string, unknown>) =>
  generateBrowserDevInlineConformer(body, RDKIT_CONFORMER_SCRIPT_PATH);

export function browserDevXyzrenderPlugin() {
  return {
    name: "burette-browser-dev-xyzrender",
    configureServer(server: import("vite").ViteDevServer) {
      registerBrowserDevRequestGuard(server);
      registerBrowserDevSshRoutes(server, repoRoot);
      registerBrowserDevFileDiscoveryRoute(server, fileRoutes);
      registerBrowserDevRdkitWasmRoute(server, RDKIT_WASM_PATH);
      registerBrowserDevInlineConformerRoute(server, generate3DConformerForBrowserDev);
      registerBrowserDevKetcherPdbRoute(server);
      registerBrowserDevMsbuddyRoutes(server, {
        annotateSpectrum: annotateBrowserDevSpectrumWithMsbuddy,
        status: browserDevMsbuddyStatus,
      });
      registerBrowserDevMdsmoothRoute(server, MDSMOOTH_RUNNER_PATH, { isDevFileReadAllowed });
      registerBrowserDevDescriptorRoutes(server, {
        calculate: calculateBrowserDevDescriptors,
        calculateGrid: (body) => calculateBrowserDevGridDescriptors(body, isDevFileReadAllowed),
        cancelGrid: cancelBrowserDevGridDescriptors,
        cancelInstall: cancelBrowserDevDescriptorInstall,
        gridJobs: browserDevDescriptorJobs,
        gridSummary: (documentId, path) => browserDevDescriptorGridSummary(documentId, path, isDevFileReadAllowed),
        install: installBrowserDevDescriptorRuntime,
        status: browserDevDescriptorStatus,
      });
      registerBrowserDevConformerJobRoutes(server, {
        cancel: cancelBrowserDevJob,
        prepare: (body) => prepareBrowserDevConformerJob(body, conformerRunnerContext),
        run: (body) => runBrowserDevConformerJob(body, conformerRunnerContext),
        status: browserDevConformerStatus,
      });
      registerBrowserDevXtbRoutes(server, {
        cancel: cancelBrowserDevJob,
        install: installBrowserDevXtb,
        run: (body) => runBrowserDevXtbJob(body, xtbRunnerContext),
        select: selectBrowserDevXtbExecutable,
        status: browserDevXtbStatus,
      });
      registerBrowserDevRuntimeDoctorRoute(server, {
        conformerStatus: browserDevConformerStatus,
        descriptorStatus: browserDevDescriptorStatus,
        rdkitConformerStatus: browserDevConformerPythonStatus,
        xtbStatus: browserDevXtbStatus,
        xyzrenderStatus: browserDevXyzrenderStatus,
      });
      registerBrowserDevAgentSessionRoute(server);
      registerBrowserDevAgentIntegrationRoute(server, { repoRoot });
      registerBrowserDevAppIconRoute(server, BROWSER_DEV_APP_ICONS, execFileAsync);
      registerBrowserDevNativeComputeRoute(server, repoRoot);
      registerBrowserDevModelRuntimeRoutes(server, repoRoot);
      registerBrowserDevFileContentRoutes(server, fileRoutes);
      registerBrowserDevFoldingResultRoute(server, { isDevFileReadAllowed });
      registerBrowserDevInteractionDiagramRoute(server, {
        runnerPath: join(repoRoot, "apps/desktop/src-tauri/src/commands/interaction_diagram_runner.py"),
        componentsDir: BROWSER_DEV_CCD_CACHE_ROOT,
        isDevFileReadAllowed,
        resolveXyzrenderExecutable,
        pythonCandidates: browserDevDescriptorPythonCandidates,
      });
      registerBrowserDevXyzrenderRoute(server, {
        buildArgs: buildXyzrenderArgs,
        execFileAsync,
        isDevFileReadAllowed,
        normalizeControls: normalizeXyzrenderControls,
        normalizeInputExtension: normalizeXyzrenderInputExtension,
        normalizeOrientationRef,
        normalizePreset: normalizeXyzrenderPreset,
        presetOptions: XYZRENDER_PRESET_OPTIONS,
        resolveConfigArgument,
        resolveEffectivePreset,
        resolveExecutable: resolveXyzrenderExecutable,
      });
    },
  };
}

// Limit React Compiler to the app's own TypeScript so viewer runtime imports stay untouched.
const reactCompiler = reactCompilerPreset();
reactCompiler.rolldown.filter = {
  ...reactCompiler.rolldown.filter,
  id: { include: [/[\\/]apps[\\/]desktop[\\/]src[\\/].*\.tsx?$/] },
};

export default defineConfig({
  root: desktopRoot,
  base: "./",
  plugins: [tailwindcss(), react(), babel({ presets: [reactCompiler] }), ketcherUiPlugin(), ketcherRaphaelImportShimPlugin(), deferKetcherCssPlugin(), browserDevXyzrenderPlugin(), ...(nativeMcpBuild ? [nativeWorkspaceCspPlugin()] : [])],
  worker: { plugins: () => nativeMcpBuild ? [nativeWorkspaceCspPlugin()] : [] },
  resolve: {
    alias: {
      "@": resolve(desktopRoot, "src"),
      ...(hostedMcpBuild
        ? {
            "./lib/ketcher-browser-require": resolve(
              desktopRoot,
              "src/lib/hosted-browser-require.ts",
            ),
          }
        : {}),
    },
    dedupe: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime"],
  },
  define: {
    global: "globalThis",
    "import.meta.env.BURETTE_REPO_ROOT": JSON.stringify(browserRuntimeRepoRoot),
    "import.meta.env.BURETTE_BROWSER_DEV_GENERATED_FILES_ROOT": JSON.stringify(BROWSER_DEV_GENERATED_FILES_ROOT),
    "import.meta.env.BURETTE_GRID_PERF_REPORT_PATH": JSON.stringify(
      hostedMcpBuild ? "" : "/private/tmp/burette-grid-real-app-perf.jsonl",
    ),
    process: JSON.stringify({ env: {} }),
    "process.env": "{}",
  },
  optimizeDeps: {
    esbuildOptions: {
      define: {
        global: "globalThis",
        process: JSON.stringify({ env: {} }),
        "process.env": "{}",
      },
    },
  },
  server: {
    port: 1420,
    strictPort: true,
    fs: { allow: devFsAllowRoots },
    watch: { ignored: ["src-tauri/target/**"] },
  },
  build: {
    outDir: desktopDist,
    emptyOutDir: true,
    assetsInlineLimit: (filePath, content) => (
      nativeMcpBuild ? /\.(svg|png)$/u.test(filePath) && content.length <= 32768 : filePath.endsWith("/RDKit_minimal.wasm")
        ? !prebuiltAgentShellBuild
        : undefined
    ),
    cssCodeSplit: !hostedMcpBuild && !nativeMcpBuild,
    modulePreload: nativeMcpBuild ? false : {
      resolveDependencies: resolveModulePreloadDependencies,
    },
    rollupOptions: {
      output: {
        entryFileNames: hostedMcpBuild
          ? "assets/burette-hosted-shell.js"
          : undefined,
        assetFileNames: hostedMcpBuild
          ? (assetInfo) => assetInfo.names.includes("style.css")
            ? "assets/burette-hosted-shell.css"
            : "assets/[name]-[hash][extname]"
          : undefined,
        manualChunks: hostedMcpBuild ? undefined : desktopManualChunks,
      },
    },
  },
  clearScreen: false,
});
