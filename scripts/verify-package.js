#!/usr/bin/env node
// Verifica o pacote gerado pelo electron-builder (rodar DEPOIS de `npm run build`):
// 1) o app.asar só contém a whitelist de build.files (main.js, package.json, src/**) e nenhum
//    dado pessoal ou arquivo interno (historico/, relatorios/, .claude/, cofre "Check Up/", ...);
// 2) os arquivos que o main precisa em runtime estão lá (inclusive src/main/core-manifest.json);
// 3) os fuses do Electron no executável (RunAsNode e afins desligados, integridade do asar ligada).
// 4) resources/core (extraResources) só com os .ps1 do runtime: reprova .bat/.cmd desativados,
//    Instalar_Rotina.ps1, DLL/EXE e core/lib; exige os scripts de CORE_FILES.
// Uso: node scripts/verify-package.js [caminho\app.asar] [--exe caminho\CheckUP.exe] [--skip-fuses]
// Sai com 1 se encontrar qualquer problema.
'use strict';

const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const flag = (name) => argv.some((a) => a.toLowerCase() === name);
const opt = (name) => { const i = argv.findIndex((a) => a.toLowerCase() === name); return i >= 0 ? argv[i + 1] : ''; };
const positional = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].toLowerCase() === '--exe'));

const asarPath = path.resolve(positional[0] || path.join(ROOT, 'dist', 'win-unpacked', 'resources', 'app.asar'));
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const exeName = `${(pkg.build && pkg.build.executableName) || 'CheckUP'}.exe`;
const exePath = path.resolve(opt('--exe') || path.join(path.dirname(path.dirname(asarPath)), exeName));

// Proibidos em qualquer nível do asar (comparação sem diferenciar maiúsculas)
const FORBIDDEN = [
  { label: 'historico/', re: /(^|\/)historico(\/|$)/i },
  { label: 'relatorios/', re: /(^|\/)relatorios(\/|$)/i },
  { label: '.claude/', re: /(^|\/)\.claude(\/|$)/i },
  { label: '.agents/', re: /(^|\/)\.agents(\/|$)/i },
  { label: '.vscode/', re: /(^|\/)\.vscode(\/|$)/i },
  { label: '"Check Up/" (cofre Obsidian)', re: /(^|\/)check up(\/|$)/i },
  { label: '.obsidian', re: /(^|\/)\.obsidian(\/|$)/i },
  { label: 'memory.md', re: /(^|\/)memory\.md$/i },
  { label: 'AGENTS.md', re: /(^|\/)agents\.md$/i },
  { label: 'CLAUDE.md', re: /(^|\/)claude\.md$/i },
  { label: '*.log', re: /\.log$/i },
  { label: '__pycache__', re: /(^|\/)__pycache__(\/|$)/i },
  { label: 'dist/', re: /(^|\/)dist(\/|$)/i },
  { label: 'scripts/', re: /(^|\/)scripts(\/|$)/i },
  { label: '*.map', re: /\.map$/i },
  { label: '.git', re: /(^|\/)\.git(\/|$|attributes$|ignore$)/i },
  { label: 'graphify-out/', re: /(^|\/)graphify-out(\/|$)/i }
];
// Whitelist de raiz (espelha build.files); node_modules só se houver dependência de produção
const ALLOWED_ROOT = /^(main\.js|package\.json|src(\/.*)?)$/;
const REQUIRED = ['main.js', 'package.json', 'src/index.html', 'src/preload.js', 'src/style.css', 'src/main/ipc.js', 'src/main/core-manifest.json'];

const problems = [];
const info = [];

// resources/core (extraResources): só os .ps1 do runtime. Os .bat desativados e o
// Instalar_Rotina.ps1 (desativado) não podem ir para o pacote.
const CORE_FORBIDDEN = [
  { label: '*.bat / *.cmd (desativados)', re: /\.(bat|cmd)$/i },
  { label: 'Instalar_Rotina.ps1 (desativado)', re: /(^|\/)instalar_rotina\.ps1$/i },
  { label: 'DLL/EXE em core', re: /\.(dll|exe)$/i },
  { label: 'core/lib', re: /(^|\/)lib(\/|$)/i }
];
function listDirRecursive(dir, base = '') {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${ent.name}` : ent.name;
    out.push(rel);
    if (ent.isDirectory()) out.push(...listDirRecursive(path.join(dir, ent.name), rel));
  }
  return out;
}
function checkCoreDir(coreDir) {
  const entries = listDirRecursive(coreDir);
  info.push(`${entries.length} entradas em resources/core`);
  for (const f of CORE_FORBIDDEN) {
    const list = entries.filter((e) => f.re.test(e));
    if (list.length) problems.push(`proibido em resources/core: ${f.label} (${list.slice(0, 5).join(', ')})`);
  }
  let coreFiles = [];
  try { coreFiles = require(path.join(ROOT, 'src', 'main', 'coreTrust.js')).CORE_FILES; } catch (_) {}
  const lower = new Set(entries.map((e) => e.toLowerCase()));
  for (const name of coreFiles) if (!lower.has(name.toLowerCase())) problems.push(`script do core ausente em resources/core: ${name}`);
}

function listAsar(file) {
  let asar;
  try { asar = require('@electron/asar'); } catch (_) {
    problems.push('@electron/asar não instalado (npm install --save-dev @electron/asar).');
    return [];
  }
  return asar.listPackage(file, { isPack: false }).map((p) => p.replace(/\\/g, '/').replace(/^\/+/, ''));
}

async function checkFuses() {
  if (!fs.existsSync(exePath)) { problems.push(`executável não encontrado para conferir os fuses: ${exePath}`); return; }
  let fuses;
  try { fuses = require('@electron/fuses'); } catch (_) { problems.push('@electron/fuses não instalado.'); return; }
  const { FuseV1Options, getCurrentFuseWire } = fuses;
  const wire = await getCurrentFuseWire(exePath);
  const ENABLE = 49;
  const DISABLE = 48;
  const expected = {
    RunAsNode: DISABLE,
    EnableNodeOptionsEnvironmentVariable: DISABLE,
    EnableNodeCliInspectArguments: DISABLE,
    EnableEmbeddedAsarIntegrityValidation: ENABLE,
    OnlyLoadAppFromAsar: ENABLE
  };
  for (const [name, want] of Object.entries(expected)) {
    const got = wire[FuseV1Options[name]];
    const txt = (v) => (v === ENABLE ? 'ligado' : v === DISABLE ? 'desligado' : `estado ${v}`);
    if (got !== want) problems.push(`fuse ${name}: ${txt(got)} (esperado ${txt(want)})`);
    else info.push(`fuse ${name}: ${txt(got)}`);
  }
}

(async () => {
  console.log(`Verificando pacote: ${asarPath}`);
  if (!fs.existsSync(asarPath)) {
    console.log(`  [FAIL] app.asar não encontrado. Rode \`npm run build\` antes.`);
    process.exit(1);
  }
  const entries = listAsar(asarPath);
  info.push(`${entries.length} entradas no app.asar`);
  const hits = new Map();
  for (const e of entries) {
    for (const f of FORBIDDEN) {
      if (f.re.test(e)) { if (!hits.has(f.label)) hits.set(f.label, []); hits.get(f.label).push(e); }
    }
  }
  for (const [label, list] of hits) {
    problems.push(`proibido no asar: ${label} (${list.length} entrada(s); ex.: ${list.slice(0, 3).join(', ')})`);
  }
  const outside = entries.filter((e) => !ALLOWED_ROOT.test(e) && !/^node_modules(\/|$)/.test(e));
  if (outside.length) problems.push(`fora da whitelist de build.files: ${outside.length} entrada(s); ex.: ${outside.slice(0, 5).join(', ')}`);
  const set = new Set(entries);
  for (const r of REQUIRED) if (!set.has(r)) problems.push(`arquivo de runtime ausente no asar: ${r}`);

  const coreDir = path.join(path.dirname(asarPath), 'core');
  if (!fs.existsSync(coreDir)) problems.push(`resources/core ausente ao lado do app.asar (extraResources)`);
  else checkCoreDir(coreDir);

  if (!flag('--skip-fuses')) await checkFuses();

  for (const i of info) console.log(`  [INFO] ${i}`);
  for (const p of problems) console.log(`  [FAIL] ${p}`);
  console.log(problems.length ? `\nPacote REPROVADO: ${problems.length} problema(s).` : '\nPacote aprovado.');
  process.exit(problems.length ? 1 : 0);
})().catch((err) => {
  console.log(`  [FAIL] erro ao verificar: ${err && err.message}`);
  process.exit(1);
});
