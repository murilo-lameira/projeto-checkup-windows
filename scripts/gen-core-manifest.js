#!/usr/bin/env node
// Gera src/main/core-manifest.json com o SHA-256 de cada script do core usado em modo elevado.
// Roda no "npm run build" (antes do electron-builder): o manifesto vai dentro do app.asar e o
// processo principal recusa iniciar rotina elevada se core/ no disco divergir dele.
// Saída: UTF-8 sem BOM, LF.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const CORE_DIR = path.join(ROOT, 'core');
const OUT = path.join(ROOT, 'src', 'main', 'core-manifest.json');
const { CORE_FILES } = require(path.join(ROOT, 'src', 'main', 'coreTrust.js'));

function main() {
  const files = {};
  for (const name of CORE_FILES) {
    const full = path.join(CORE_DIR, name);
    const st = fs.lstatSync(full);
    if (!st.isFile() || st.isSymbolicLink()) {
      throw new Error(`core/${name} não é um arquivo comum.`);
    }
    files[name] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
  }
  const manifest = {
    format: 'checkup-core-manifest',
    version: 1,
    generatedAt: new Date().toISOString(),
    files
  };
  fs.writeFileSync(OUT, `${JSON.stringify(manifest, null, 2)}\n`, { encoding: 'utf8' });
  console.log(`Manifesto do core gravado em ${path.relative(ROOT, OUT)} (${CORE_FILES.length} arquivos).`);
}

try {
  main();
} catch (err) {
  console.error(`Falha ao gerar o manifesto do core: ${err.message}`);
  process.exit(1);
}
