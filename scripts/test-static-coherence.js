#!/usr/bin/env node
// Coerência estática (sem abrir janela, sem UAC): ids do JS x ids do HTML, ícones x fonte enxuta,
// e o renderer isolado sem require/process/Buffer. Uso: node scripts/test-static-coherence.js
// Sai com 1 se algo falhar. IDs montados dinamicamente (template com ${}) são listados à parte.
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const html = read('src/index.html');
const rendererDir = path.join(ROOT, 'src', 'renderer');
const rendererFiles = fs.readdirSync(rendererDir).filter((f) => f.endsWith('.js')).sort().map((f) => `src/renderer/${f}`);
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:\'"`])\/\/[^\n]*/g, '$1');

let fail = 0;
const ok = (n) => console.log(`  [PASS] ${n}`);
const bad = (n) => { fail++; console.log(`  [FAIL] ${n}`); };
const info = (n) => console.log(`  [INFO] ${n}`);

console.log('\n[A] ids referenciados no JS existem no index.html');
const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
const referenced = new Map(); // id -> [arquivo:linha]
const dynamic = new Set();
const addRef = (id, file, text, idx) => {
  const line = text.slice(0, idx).split('\n').length;
  if (id.includes('${')) { dynamic.add(`${file}:${line} ${id}`); return; }
  if (!referenced.has(id)) referenced.set(id, []);
  referenced.get(id).push(`${file}:${line}`);
};
const createdInJs = new Set(); // ids criados pelo próprio JS (id="x" em template, .id = 'x')
for (const rel of rendererFiles) {
  const src = stripComments(read(rel));
  for (const m of src.matchAll(/getElementById\(\s*(['"`])([^'"`]+)\1/g)) addRef(m[2], rel, src, m.index);
  for (const m of src.matchAll(/querySelector(?:All)?\(\s*(['"`])([^'"`]+)\1/g)) {
    for (const id of m[2].matchAll(/#([A-Za-z_][\w-]*)/g)) addRef(id[1], rel, src, m.index);
  }
  for (const m of src.matchAll(/\bid=\?["']([A-Za-z_][\w-]*)\?["']/g)) createdInJs.add(m[1]);
  for (const m of src.matchAll(/\.id\s*=\s*['"]([\w-]+)['"]/g)) createdInJs.add(m[1]);
  for (const m of src.matchAll(/setAttribute\(\s*['"]id['"]\s*,\s*['"]([\w-]+)['"]/g)) createdInJs.add(m[1]);
}
const missing = [...referenced].filter(([id]) => !htmlIds.has(id) && !createdInJs.has(id));
if (missing.length) missing.forEach(([id, w]) => bad(`id "${id}" não existe no index.html (${w.slice(0, 3).join(', ')})`));
else ok(`${referenced.size} ids referenciados existem no HTML (ou são criados pelo próprio JS)`);
if (dynamic.size) info(`${dynamic.size} referências dinâmicas não checadas: ${[...dynamic].slice(0, 6).join(' | ')}`);
const dup = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]).filter((id, i, a) => a.indexOf(id) !== i);
if (dup.length) bad(`ids duplicados no HTML: ${[...new Set(dup)].join(', ')}`); else ok('nenhum id duplicado no index.html');
const unused = [...htmlIds].filter((id) => !referenced.has(id) && !new RegExp(`['"\`#]${id}['"\`\s]|aria-(?:controls|labelledby|describedby)="${id}"|for="${id}"|href="#${id}"`).test(html + rendererFiles.map(read).join('\n')));
info(`${unused.length} ids do HTML sem nenhuma referência (provável código morto): ${unused.slice(0, 12).join(', ')}${unused.length > 12 ? '...' : ''}`);

console.log('\n[B] ícones usados existem na fonte enxuta');
const iconSet = new Set(read('src/assets/fonts/material-symbols-icons.txt').split(/\r?\n/).filter(Boolean));
const iconUse = new Map();
const addIcon = (n, where) => { if (!/^[a-z][a-z0-9_]*$/.test(n)) return; if (!iconUse.has(n)) iconUse.set(n, where); };
for (const rel of ['src/index.html'].concat(rendererFiles)) {
  const src = read(rel);
  for (const m of src.matchAll(/material-symbols-outlined[^"'`]*["'`][^>]*>([^<]*)</g)) {
    const inner = m[1].trim();
    if (/^[a-z0-9_]+$/.test(inner)) addIcon(inner, rel);
    else for (const q of inner.matchAll(/['"]([a-z0-9_]+)['"]/g)) addIcon(q[1], `${rel} (expr)`);
  }
  for (const m of src.matchAll(/\b(?:icon|iconName|ico|symbol)\s*[:=]\s*['"]([a-z][a-z0-9_]*)['"]/g)) addIcon(m[1], `${rel} (prop)`);
  for (const m of src.matchAll(/\b(?:icon|iconName|ico)\s*[:=]\s*[^;\n]*\?\s*['"]([a-z0-9_]+)['"]\s*:\s*['"]([a-z0-9_]+)['"]/g)) { addIcon(m[1], `${rel} (ternário)`); addIcon(m[2], `${rel} (ternário)`); }
}
const iconMissing = [...iconUse].filter(([n]) => !iconSet.has(n));
if (!iconSet.size) bad('lista de ícones vazia');
else if (iconMissing.length) iconMissing.forEach(([n, w]) => bad(`ícone "${n}" fora da fonte enxuta (${w})`));
else ok(`${iconUse.size} ícones usados (HTML, template, ternário, propriedades) estão na fonte (${iconSet.size} nomes)`);

console.log('\n[C] renderer isolado: sem require/process/Buffer/Node');
const forbidden = [
  [/(^|[^\w.$])require\s*\(/, 'require()'], [/(^|[^\w.$])process\.(env|platform|argv|cwd|versions|nextTick|exit|on)\b/, 'process.*'],
  [/(^|[^\w.$])Buffer\b/, 'Buffer'], [/\bmodule\.exports\b|\bexports\./, 'module.exports'], [/\b__dirname\b|\b__filename\b/, '__dirname/__filename'],
  [/\bipcRenderer\b|\bchild_process\b|\bwindow\.checkupBridge\b|\bnodeRequire\b/, 'ipcRenderer/child_process/checkupBridge']
];
let cBad = 0;
for (const rel of rendererFiles) {
  const src = stripComments(read(rel)).split('\n');
  src.forEach((ln, i) => {
    const clean = ln.replace(/(['"`])(?:\.|(?!\1).)*\1/g, '""');
    for (const [re, name] of forbidden) if (re.test(clean)) { cBad++; bad(`${name} em ${rel}:${i + 1}: ${ln.trim().slice(0, 90)}`); }
  });
}
if (!cBad) ok(`${rendererFiles.length} arquivos de src/renderer sem APIs do Node`);
const scriptTags = [...html.matchAll(/<script\s+src=["']([^"']+)["']/g)].map((m) => m[1]);
const notLoaded = rendererFiles.filter((f) => !scriptTags.includes(f.replace('src/', '')));
if (notLoaded.length) bad(`arquivos em src/renderer não carregados pelo index.html: ${notLoaded.join(', ')}`); else ok('todo src/renderer/*.js é carregado pelo index.html');
const missingScripts = scriptTags.filter((s) => !fs.existsSync(path.join(ROOT, 'src', s)));
if (missingScripts.length) bad(`<script src> inexistente: ${missingScripts.join(', ')}`); else ok(`${scriptTags.length} <script src> existem em disco`);

console.log(`\nResultado: ${fail ? 'FALHOU' : 'OK'} (${fail} falha(s))`);
process.exit(fail ? 1 : 0);
