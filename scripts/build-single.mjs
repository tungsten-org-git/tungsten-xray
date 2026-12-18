#!/usr/bin/env node
// Shared Tungsten single-file build: Version A (PWA) -> Version B (one HTML file).
//
// Usage:  node scripts/build-single.mjs
// Config: build.config.json in the repo root (see build.config.example.json).
//
// The output is complete on its own: CSS, the bundled ES module entry, icons and
// any app data are inline. It makes no network requests and runs from file://.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configPath = path.join(root, 'build.config.json');
if (!fs.existsSync(configPath)) {
  console.error('Missing build.config.json in the repository root.');
  process.exit(1);
}
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const sourceDir = path.join(root, config.sourceDir || 'version-a');
const outFile = path.join(root, config.outFile || 'version-b/index.html');
const read = (rel) => fs.readFileSync(path.join(sourceDir, rel), 'utf8');
const readJson = (rel) => JSON.parse(read(rel));
const indent = (text, spaces) => text.split('\n').map((line) => ' '.repeat(spaces) + line).join('\n');
const safeScript = (text) => text.replace(/<\/script/gi, '<\\/script');
const exists = (rel) => fs.existsSync(path.join(sourceDir, rel));

function runEsbuild(args) {
  const local = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'esbuild.cmd' : 'esbuild');
  const bin = process.env.ESBUILD_BIN && fs.existsSync(process.env.ESBUILD_BIN)
    ? process.env.ESBUILD_BIN
    : (fs.existsSync(local) ? local : null);
  if (bin) {
    execFileSync(bin, args, { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] });
  } else {
    // Same pinned version as OpenPolyglot. Needs network only on the first run.
    execFileSync('npx', ['--yes', 'esbuild@0.25.10', ...args], { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] });
  }
}

// 1. Optional app prelude: embedded data or extra inline scripts.
let preludeScripts = [];
let preludeStats = '';
if (config.prelude) {
  const mod = await import(pathToFileURL(path.join(root, config.prelude)).href);
  const result = await mod.prelude({ root, sourceDir, config, read, readJson, indent });
  if (result) {
    preludeScripts = result.scripts || [];
    preludeStats = result.stats || '';
  }
}

// 2. Bundle the ES module entry with esbuild. The output is an IIFE.
const entryRel = config.entry || 'js/main.js';
if (!exists(entryRel)) throw new Error(`Entry not found: ${path.join(config.sourceDir || 'version-a', entryRel)}`);
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tungsten-build-'));
const bundlePath = path.join(tempDir, 'bundle.js');
try {
  runEsbuild([path.join(sourceDir, entryRel), '--bundle', '--format=iife', '--target=es2020', '--legal-comments=none', `--outfile=${bundlePath}`]);
  const bundle = fs.readFileSync(bundlePath, 'utf8');
  const engineBanner = `/* ============================================================================\n   ${(config.appName || 'Tungsten app').toUpperCase()} ENGINE (standalone bundle)\n   Bundled from ${config.sourceDir || 'version-a'}/${entryRel} and its imports.\n   No external dependencies, no network requests.\n   ============================================================================ */\n`;
  const engineScript = safeScript(engineBanner + bundle);

  // 3. Inline all stylesheets, in the configured order.
  const cssFiles = config.css || ['css/tokens.css', 'css/base.css', 'css/shell.css', 'css/components.css'];
  const css = cssFiles.map((file) => `/* ===== ${file} ===== */\n${read(file)}`).join('\n');
  if (/<\/style/i.test(css)) throw new Error('CSS unexpectedly contains a closing style tag');

  // 4. Turn Version A's HTML shell into one inline document.
  let html = read('index.html');
  html = html.replace(/\s*<link rel="manifest"[^>]*>/gi, '');
  html = html.replace(/\s*<link rel="icon"[^>]*>/gi, '');
  html = html.replace(/\s*<link rel="apple-touch-icon"[^>]*>/gi, '');
  html = html.replace(/\s*<link rel="stylesheet"[^>]*>/gi, '');
  const entryPattern = new RegExp(`\\s*<script type="module" src="${entryRel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"></script>`, 'i');
  html = html.replace(entryPattern, '');
  if (/<script type="module" src=/i.test(html)) throw new Error('index.html still has a module script that the build does not know about');

  const faviconFile = config.favicon || (exists('icons/favicon.svg') ? 'icons/favicon.svg' : null);
  let faviconTag = '';
  if (faviconFile && exists(faviconFile)) {
    const svg = read(faviconFile).replace(/\s+/g, ' ').trim();
    faviconTag = `  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${encodeURIComponent(svg)}">\n`;
  }
  if (!html.includes('</head>')) throw new Error('index.html has no closing head tag');
  const headInjection = `  <!-- Version B: single-file standalone build. Regenerate with node scripts/build-single.mjs -->\n${faviconTag}  <style>\n${css}\n  </style>`;
  // Use function replacements so `$&`/`$'` sequences in the bundle stay literal.
  html = html.replace('</head>', () => `${headInjection}\n</head>`);

  const flag = config.singleFlag === false ? '' : `<script>window.${config.singleFlag || '__TUNGSTEN_SINGLE_FILE__'} = true;</script>\n`;
  const preludeHtml = preludeScripts.map((script) => `<script>\n${safeScript(script)}\n</script>\n`).join('');
  const scripts = `${flag}${preludeHtml}<script>\n${engineScript}\n</script>\n`;
  if (!html.includes('</body>')) throw new Error('index.html has no closing body tag');
  html = html.replace('</body>', () => `${scripts}</body>`);

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, html, 'utf8');

  const sizeKb = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1);
  console.log(`Built ${path.relative(root, outFile)} (${sizeKb} KB)`);
  if (preludeStats) console.log(preludeStats);
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
