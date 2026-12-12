// Builds www/, the web folder the Android app wraps: the same index.html plus the native Bluetooth layer.
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
rmSync('www', { recursive: true, force: true });
mkdirSync('www');
await build({ entryPoints: ['src/native.js'], bundle: true, format: 'iife', target: 'es2020', outfile: 'www/native.js', logLevel: 'warning' });
let html = readFileSync('index.html', 'utf8');
if (!html.includes('<head>')) throw new Error('index.html has no <head>');
html = html.replace('<head>', '<head>\n<script src="native.js"></script>');
writeFileSync('www/index.html', html);
cpSync('icons', 'www/icons', { recursive: true });
cpSync('manifest.webmanifest', 'www/manifest.webmanifest');
console.log('www/ built');
