const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const utils = require('../shared/utils.js');

function readText(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function collectFiles(dir, extFilter) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(full, extFilter));
    else if (!extFilter || extFilter(full)) out.push(full);
  }
  return out;
}

test('version metadata is synchronized across package.json, shared/utils.js, and README.md', () => {
  assert.equal(utils.VERSION, pkg.version, 'shared/utils.js VERSION must match package.json version');
  const readme = readText('README.md');
  assert.ok(
    readme.includes(`version-${pkg.version}`),
    `README.md badge must mention current version ${pkg.version}`
  );
});

test('all HTML script and stylesheet imports resolve to existing non-empty files', () => {
  const entrypoints = ['src/index.html', 'src_mobile/index.html'];
  for (const htmlRel of entrypoints) {
    const htmlDir = path.dirname(path.join(ROOT, htmlRel));
    const html = readText(htmlRel);

    const refs = [
      ...[...html.matchAll(/<link[^>]+rel=["']stylesheet["'][^>]+href=["']([^"']+)["']/gi)].map((m) => m[1]),
      ...[...html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)].map((m) => m[1]),
      ...[...html.matchAll(/<img[^>]+src=["']([^"']+)["']/gi)].map((m) => m[1]).filter(Boolean)
    ];

    assert.ok(refs.length >= 8, `${htmlRel} should load modular stylesheets and scripts`);
    for (const ref of refs) {
      if (/^https?:\/\//i.test(ref) || ref.startsWith('data:')) continue;
      const resolved = path.resolve(htmlDir, ref);
      assert.ok(fs.existsSync(resolved), `Missing referenced file "${ref}" in ${htmlRel} -> ${resolved}`);
      assert.ok(fs.statSync(resolved).size > 0, `Empty referenced file "${ref}" in ${htmlRel}`);
    }
  }
});

test('all CSS url(...) asset references exist on disk and !important creep is prevented', () => {
  const cssDirs = [path.join(ROOT, 'src', 'css'), path.join(ROOT, 'src_mobile', 'css')];
  let pcImportantCount = 0;

  for (const dir of cssDirs) {
    const cssFiles = collectFiles(dir, (f) => f.endsWith('.css'));
    assert.ok(cssFiles.length >= 4, `Expected modular CSS files inside ${dir}`);

    for (const cssFile of cssFiles) {
      const content = fs.readFileSync(cssFile, 'utf8');
      if (cssFile.includes(path.join('src', 'css'))) {
        const matches = content.match(/!important/g);
        pcImportantCount += matches ? matches.length : 0;
      }

      const urls = [...content.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)].map((m) => m[1].trim());
      for (const u of urls) {
        if (/^(?:data:|https?:|cover:|#)/i.test(u)) continue;
        const resolved = path.resolve(path.dirname(cssFile), u);
        assert.ok(
          fs.existsSync(resolved),
          `Broken CSS asset url("${u}") in ${path.relative(ROOT, cssFile)} -> ${resolved}`
        );
      }
    }
  }

  assert.ok(
    pcImportantCount < 30,
    `Desktop CSS !important count (${pcImportantCount}) must stay below 30 to prevent specificity wars`
  );
});

test('native C++20 and standalone Android Java sources exist with zero hardcoded local drive paths', () => {
  const requiredFiles = [
    'native/CMakeLists.txt',
    'native/res/resource.rc',
    'native/src/main.cpp',
    'native/src/mini_island.cpp',
    'native/src/lan_sync.cpp',
    'native/src/http_client.cpp',
    'native/src/audio_proxy.cpp',
    'native/src/data_store.cpp',
    'native/src/tag_scanner.cpp',
    'android/AndroidManifest.xml',
    'android/java/com/mintpy/app/MainActivity.java',
    'android/java/com/mintpy/app/PlaybackService.java',
    'android/java/com/mintpy/app/LocalAudioProxy.java'
  ];

  for (const rel of requiredFiles) {
    const full = path.join(ROOT, rel);
    assert.ok(fs.existsSync(full), `Missing core source file: ${rel}`);
    assert.ok(fs.statSync(full).size > 20, `Core source file is unexpectedly empty: ${rel}`);
  }

  const scanDirs = ['shared', 'src', 'src_mobile', 'native/src', 'native/include', 'native/res', 'android', 'scripts'];
  const hardcodedDriveRe = /[A-Za-z]:\\\\mintpy|[A-Za-z]:\\mintpy|C:\\Users\\/i;

  for (const relDir of scanDirs) {
    const files = collectFiles(path.join(ROOT, relDir), (f) => /\.(js|css|html|cpp|h|rc|java|xml|py|ps1|nsi)$/i.test(f));
    for (const file of files) {
      const txt = fs.readFileSync(file, 'utf8');
      assert.ok(
        !hardcodedDriveRe.test(txt),
        `Hardcoded machine-specific path found in ${path.relative(ROOT, file)}`
      );
    }
  }
});

test('legacy Electron dead files, v1-v5 artifacts, and old concept icons remain absent, and CSP is enforced', () => {
  for (const dead of [
    'app.js', 'preload.js', 'src/main', 'src/mobile-bridge.js', 'src/styles.css', 'src_mobile/styles.css', 'landing',
    'src/pets.js', 'assets/pets', 'assets/mintpy-logo-chroma.png'
  ]) {
    assert.ok(!fs.existsSync(path.join(ROOT, dead)), `Obsolete path should not exist: ${dead}`);
  }
  const desktopHtml = readText('src/index.html');
  const mobileHtml = readText('src_mobile/index.html');
  const desktopJs = readText('src/main.js');
  const desktopFxJs = readText('src/ui-fx.js');
  const desktopBaseCss = readText('src/css/base.css');
  const desktopThemesCss = readText('src/css/themes.css');
  const desktopAnimCss = readText('src/css/animations.css');

  assert.ok(!desktopHtml.includes('mintpy-setup-overlay'), 'In-app Master Setup overlay must remain removed from src/index.html');
  assert.ok(!desktopJs.includes('initSetupWizard'), 'In-app Master Setup wizard must remain removed from src/main.js');
  assert.ok(!/class=["']hd\b/.test(desktopHtml), 'All legacy vector titlebar SVGs (.hd-*) must remain removed from src/index.html');
  assert.ok(!desktopBaseCss.includes('.hd-'), 'Legacy .hd-* titlebar SVG rules must remain removed from src/css/base.css');
  assert.ok(!desktopThemesCss.includes('.hd-'), 'Legacy .hd-* titlebar SVG rules must remain removed from src/css/themes.css');
  assert.ok(!desktopFxJs.includes('ensureVinylHalo') && !desktopAnimCss.includes('mp-vinyl-halo-canvas'), 'Legacy radial halo circle behind vinyl disc must remain removed');
  assert.ok(!desktopHtml.includes('rising-sun') && !desktopHtml.includes('ink-mountain'), 'Legacy v1 CSS sun/mountain divs must remain removed');
  assert.ok(!desktopJs.includes('home-vinyl-grooves') && !desktopJs.includes('createPetCompanion'), 'Legacy vinyl grooves and disabled pets stub must remain removed');
  assert.ok(desktopHtml.includes('Content-Security-Policy'), 'Desktop index.html must enforce CSP');
  assert.ok(mobileHtml.includes('Content-Security-Policy'), 'Mobile index.html must enforce CSP');
});

test('living wallpaper v3 shaders preserve stationary texture sampling (zero UV shake) and expose hardware video API', () => {
  for (const rel of ['src/wallpaper-shader.js', 'src_mobile/wallpaper-shader.js']) {
    const code = readText(rel);
    assert.ok(code.includes('window.mintpyWallpaperVideo'), `${rel} must expose window.mintpyWallpaperVideo controller`);
    assert.ok(code.includes('texture2D(tex, u)'), `${rel} must sample stationary coverUV without time-based UV displacement`);
    assert.ok(!/texture2D\s*\(\s*tex\s*,\s*clamp\s*\(/.test(code), `${rel} must not distort base artwork UVs with sin/cos waves`);
  }
});

test('all desktop previewSettings keys are whitelisted in native DataStore::default_settings', () => {
  const mainJs = readText('src/main.js');
  const dataStoreCpp = readText('native/src/data_store.cpp');
  const m = mainJs.match(/const\s+previewSettings\s*=\s*\{([\s\S]*?)\};/);
  assert.ok(m, 'previewSettings object must exist in src/main.js');
  const block = m[1];
  const keys = [];
  for (const line of block.split(/\r?\n/)) {
    const km = line.match(/^\s*([A-Za-z0-9_]+)\s*:/);
    if (km) keys.push(km[1]);
  }
  assert.ok(keys.length >= 25, 'Expected at least 25 keys in previewSettings');
  for (const key of keys) {
    assert.ok(
      dataStoreCpp.includes(`{"${key}"`),
      `Setting "${key}" from previewSettings is missing in native/src/data_store.cpp default_settings()`
    );
  }
});
