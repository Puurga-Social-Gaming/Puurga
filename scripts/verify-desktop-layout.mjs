#!/usr/bin/env node
/**
 * Guard: desktop sidebar widths must stay locked (+10% left / ~+40% right).
 * Fails build/deploy if tokens regress to the old 220/260 baseline.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lockPath = path.join(root, 'src/styles/desktop-layout.lock.css');
const indexPath = path.join(root, 'src/index.css');
const mainPath = path.join(root, 'src/main.tsx');

function fail(msg) {
  console.error(`\n❌ Desktop layout lock failed: ${msg}\n`);
  process.exit(1);
}

if (!fs.existsSync(lockPath)) {
  fail(`missing ${path.relative(root, lockPath)}`);
}

const lock = fs.readFileSync(lockPath, 'utf8');

for (const px of ['242px', '264px']) {
  if (!lock.includes(`--desktop-nav-w: ${px} !important`)) {
    fail(`left menu must be --desktop-nav-w: ${px} !important`);
  }
}
for (const px of ['374px', '432px']) {
  if (!lock.includes(`--desktop-aside-w: ${px} !important`)) {
    fail(`Actions rapides must be --desktop-aside-w: ${px} !important`);
  }
}

if (!fs.existsSync(mainPath)) fail('missing src/main.tsx');
const main = fs.readFileSync(mainPath, 'utf8');
if (!main.includes("import './styles/desktop-layout.lock.css'")) {
  fail("src/main.tsx must import './styles/desktop-layout.lock.css' after other CSS");
}

if (fs.existsSync(indexPath)) {
  const index = fs.readFileSync(indexPath, 'utf8');
  if (/--desktop-nav-w:\s*220px\s*;/.test(index) || /--desktop-aside-w:\s*260px\s*;/.test(index)) {
    fail('src/index.css still has old 220/260 sidebar tokens — widths belong only in the lock file');
  }
}

console.log('✅ Desktop layout lock OK (left +10% / Actions rapides ~+40%)');
