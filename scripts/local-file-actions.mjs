import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { promisify } from 'node:util';

const runFile = promisify(execFile);
const DISCOVERY_CACHE_TTL_MS = 60_000;
const ICON_CACHE_TTL_MS = 10 * 60_000;
const discoveryCache = new Map();
const iconCache = new Map();
const inFlightDiscovery = new Map();
const inFlightIcons = new Map();

function readTimedCache(cache, key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);
    return null;
  }
  return entry.value;
}

function writeTimedCache(cache, key, value, ttlMs, maxEntries) {
  cache.set(key, { value, expiresAt: Date.now() + ttlMs });
  if (cache.size > maxEntries) cache.delete(cache.keys().next().value);
}
const readAppIcon = `ObjC.import("AppKit"); function run(argv) {
  const workspace = $.NSWorkspace.sharedWorkspace;
  const path = argv[1] === 'finder' ? '/System/Library/CoreServices/Finder.app'
    : argv[1] === 'default' ? ObjC.unwrap(workspace.URLForApplicationToOpenURL($.NSURL.fileURLWithPath(argv[0])).path) : argv[1];
  const bundle = $.NSBundle.bundleWithPath(path);
  const iconName = ObjC.unwrap(bundle.objectForInfoDictionaryKey('CFBundleIconFile'));
  const resource = iconName ? bundle.pathForResourceOfType(iconName.replace(/\\.icns$/i, ''), 'icns') : null;
  // Read the application's artwork directly. Launch Services can add a light
  // system tile to legacy app icons; that decoration does not belong in a menu.
  const icon = resource && ObjC.unwrap(resource) ? $.NSImage.alloc.initWithContentsOfFile(resource) : workspace.iconForFile(path);
  const bitmap = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, 64, 64, 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0);
  $.NSGraphicsContext.saveGraphicsState;
  $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(bitmap));
  $.NSColor.clearColor.set;
  $.NSRectFillUsingOperation($.NSMakeRect(0, 0, 64, 64), $.NSCompositingOperationClear);
  icon.drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, 64, 64), $.NSZeroRect, $.NSCompositingOperationSourceOver, 1);
  $.NSGraphicsContext.restoreGraphicsState;
  return ObjC.unwrap(bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({})).base64EncodedStringWithOptions(0));
}`;
// Fixed program: file names are argv values, never AppleScript/JavaScript source.
const discoverApps = `ObjC.import("AppKit"); function run(argv) {
  const urls = $.NSWorkspace.sharedWorkspace.URLsForApplicationsToOpenURL($.NSURL.fileURLWithPath(argv[0]));
  const apps = [];
  for (let i = 0; i < Math.min(Number(urls.count), 40); i++) {
    const url = urls.objectAtIndex(i);
    const bundle = $.NSBundle.bundleWithURL(url);
    apps.push({ appPath: ObjC.unwrap(url.path), name: ObjC.unwrap($.NSFileManager.defaultManager.displayNameAtPath(url.path)), bundleId: ObjC.unwrap(bundle.bundleIdentifier) });
  }
  return JSON.stringify(apps);
}`;

/** Caller supplies its existing session's path authorization boundary. */
export async function localFileAction(input, { authorize, platform = process.platform, execute = runFile }) {
  if (!['list_apps', 'app_icon', 'reveal', 'open_default', 'open_with'].includes(input.type)) throw new Error('Unsupported file action.');
  const path = await realpath(input.path);
  if (!await authorize(path) || !(await stat(path)).isFile()) throw new Error('File is not authorized for this workspace.');
  if (platform !== 'darwin') {
    if (input.type === 'list_apps') return { targets: [], supported: false };
    throw new Error('Finder and Open With require macOS.');
  }
  const options = { timeout: 8000, maxBuffer: 64 * 1024, encoding: 'utf8' };
  const useCache = execute === runFile;
  const extensionKey = extname(path).slice(1).toLowerCase();
  const icon = async target => {
    const cacheKey = target === 'default' ? `default:${extensionKey}` : target;
    if (useCache) {
      const cached = readTimedCache(iconCache, cacheKey);
      if (cached) return { iconUrl: cached };
      const active = inFlightIcons.get(cacheKey);
      if (active) return { iconUrl: await active };
    }
    const load = (async () => {
      const { stdout } = await execute('/usr/bin/osascript', ['-l', 'JavaScript', '-e', readAppIcon, path, target], options);
      const png = stdout.trim();
      if (png.length > 49152 || !/^iVBORw0KGgo[A-Za-z0-9+/=]+$/u.test(png)) throw new Error('Invalid application icon.');
      const iconUrl = `data:image/png;base64,${png}`;
      if (useCache) writeTimedCache(iconCache, cacheKey, iconUrl, ICON_CACHE_TTL_MS, 128);
      return iconUrl;
    })();
    if (useCache) {
      inFlightIcons.set(cacheKey, load);
      try { return { iconUrl: await load }; }
      finally { inFlightIcons.delete(cacheKey); }
    }
    return { iconUrl: await load };
  };
  if (input.type === 'app_icon' && ['finder', 'default'].includes(input.targetId)) return icon(input.targetId);
  if (input.type === 'reveal' || input.type === 'open_default') {
    await execute('/usr/bin/open', [...(input.type === 'reveal' ? ['-R'] : []), path], options);
    return { ok: true };
  }
  const discoverTargets = async () => {
    if (useCache) {
      const cached = readTimedCache(discoveryCache, extensionKey);
      if (cached) return cached;
      const active = inFlightDiscovery.get(extensionKey);
      if (active) return active;
    }
    const load = (async () => {
      const { stdout } = await execute('/usr/bin/osascript', ['-l', 'JavaScript', '-e', discoverApps, path], options);
      const apps = JSON.parse(stdout);
      if (!Array.isArray(apps) || apps.length > 40) throw new Error('Invalid application discovery result.');
      const list = apps.filter(app => typeof app.appPath === 'string' && app.appPath.endsWith('.app') && typeof app.name === 'string')
        .map((app, index) => ({ ...app,
          id: createHash('sha256').update(app.appPath).digest('hex').slice(0, 24), rank: index,
          supportedExtensions: [extensionKey], matchReason: 'Registered macOS application',
        }));
      if (useCache) writeTimedCache(discoveryCache, extensionKey, list, DISCOVERY_CACHE_TTL_MS, 64);
      return list;
    })();
    if (useCache) {
      inFlightDiscovery.set(extensionKey, load);
      try { return await load; }
      finally { inFlightDiscovery.delete(extensionKey); }
    }
    return load;
  };
  const targets = await discoverTargets();
  if (input.type === 'list_apps') return { targets, supported: true };
  const target = targets.find(app => app.id === input.targetId);
  if (!target) throw new Error('Application is not registered for this file. Refresh Open With.');
  if (input.type === 'app_icon') return icon(target.appPath);
  await execute('/usr/bin/open', ['-a', target.appPath, path], options);
  return { ok: true };
}
