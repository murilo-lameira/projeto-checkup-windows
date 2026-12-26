'use strict';
// =====================================================================
// CheckUP Windows - Cadeia de confiança do core PowerShell (itens b/k do backlog)
//
// 1) Manifesto: `npm run build` gera src/main/core-manifest.json (SHA-256 de cada core/*.ps1),
//    empacotado DENTRO do app.asar. No app empacotado, o main recusa lançar qualquer rotina se
//    o core no disco (resources/core, fora do asar) divergir do manifesto.
// 2) Bootstrap elevado: o comando aprovado no UAC (-EncodedCommand) leva os hashes calculados
//    pelo main na hora do launch. O processo elevado, ANTES de qualquer dot-source:
//      - cria/valida %ProgramData%\CheckUP (SYSTEM + Administradores, dono Administradores) e
//        %ProgramData%\CheckUP\core (idem + Users só leitura), recusando reparse points;
//      - lê cada .ps1 do core empacotado para a memória, confere o SHA-256, grava a cópia na
//        pasta protegida e confere o SHA-256 de novo relendo a cópia;
//      - só então executa/dot-source a partir da cópia protegida.
//    Exit 42 = core divergente do hash aprovado; 43 = pasta protegida recusada.
//
// RISCO RESIDUAL (documentado): no build portable (ou instalação por usuário), a pasta do app é
// gravável pelo próprio usuário. Um malware rodando com o MESMO usuário pode alterar o app
// inteiro (inclusive o app.asar com o main e o manifesto) ANTES do launch, e o UAC mostraria o
// comando já adulterado. O bootstrap fecha a janela entre o launch e o dot-source (troca dos
// .ps1 durante o prompt do UAC ou durante a execução), mas não protege um app já adulterado.
// O instalador NSIS per-machine (Program Files, gravável só por Administradores) fecha isso.
// =====================================================================
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { psSingleQuote } = require('./ps');

const CORE_FILES = ['ExecutarRotina.ps1', 'RotinasLimpeza.ps1', 'PastaStatusElevada.ps1', 'checkup.ps1', 'AnaliseAmeacas.ps1', 'VerificacaoClamAv.ps1'];
const CORE_FILE_RE = /^[A-Za-z0-9_]+\.ps1$/;
const MANIFEST_PATH = path.join(__dirname, 'core-manifest.json');
const EXIT_CORE_TAMPERED = 42;
const EXIT_CORE_DIR_REFUSED = 43;

let appRef = null;
function init(app) {
  appRef = app;
}

function isPackaged() {
  return !!(appRef && appRef.isPackaged);
}

// Pasta do core no disco: resources/core (extraResources) no app empacotado; <app>/core em dev
function getCoreDir() {
  if (isPackaged()) return path.join(process.resourcesPath, 'core');
  return path.join(__dirname, '..', '..', 'core');
}

function getCoreFilePath(fileName) {
  if (!CORE_FILES.includes(fileName)) throw new Error(`Arquivo do core fora da lista: ${fileName}`);
  return path.join(getCoreDir(), fileName);
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function hashCoreFile(fileName, coreDir = getCoreDir()) {
  if (!CORE_FILE_RE.test(fileName)) throw new Error('Nome de arquivo do core inválido.');
  const full = path.join(coreDir, fileName);
  const st = fs.lstatSync(full);
  if (!st.isFile() || st.isSymbolicLink()) throw new Error(`${fileName} não é um arquivo comum.`);
  return sha256Hex(fs.readFileSync(full));
}

function loadManifest(manifestPath = MANIFEST_PATH) {
  try {
    const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (!m || m.format !== 'checkup-core-manifest' || m.version !== 1 || !m.files || typeof m.files !== 'object') return null;
    return m;
  } catch (_) {
    return null;
  }
}

// Hashes dos arquivos pedidos, conferidos contra o manifesto empacotado.
// Retorna { ok: true, hashes: {nome: hex} } ou { ok: false, reason }.
// Em dev (app não empacotado) o manifesto só é exigido com CHECKUP_ENFORCE_MANIFEST=1.
function getVerifiedCoreHashes(fileNames, { coreDir = getCoreDir(), manifestPath = MANIFEST_PATH, enforce } = {}) {
  const mustEnforce = typeof enforce === 'boolean' ? enforce : (isPackaged() || process.env.CHECKUP_ENFORCE_MANIFEST === '1');
  const manifest = loadManifest(manifestPath);
  if (mustEnforce && !manifest) return { ok: false, reason: 'Manifesto de integridade do core ausente ou inválido no pacote.' };
  const hashes = {};
  for (const name of fileNames) {
    if (!CORE_FILES.includes(name)) return { ok: false, reason: `Arquivo do core fora da lista: ${name}` };
    let hex;
    try {
      hex = hashCoreFile(name, coreDir);
    } catch (err) {
      return { ok: false, reason: `core/${name} ausente ou ilegível (${err.message}).` };
    }
    if (mustEnforce) {
      const expected = manifest.files[name];
      if (typeof expected !== 'string' || !/^[0-9a-f]{64}$/.test(expected) || expected !== hex) {
        return { ok: false, reason: `core/${name} diverge do manifesto empacotado (arquivo alterado no disco).` };
      }
    }
    hashes[name] = hex;
  }
  return { ok: true, hashes };
}

// ---------------------------------------------------------------------
// Bootstrap PowerShell (vai inteiro no -EncodedCommand aprovado no UAC).
// Pequeno de propósito: nada é dot-sourced antes da conferência dos hashes.
// Depois dele, o script `body` usa $CheckupCoreDir (cópia protegida).
// ---------------------------------------------------------------------
function buildTrustedBootstrap(hashes, body, { coreDir = getCoreDir() } = {}) {
  const names = Object.keys(hashes);
  if (names.length === 0) throw new Error('Nenhum arquivo do core para conferir.');
  for (const n of names) {
    if (!CORE_FILES.includes(n) || !/^[0-9a-f]{64}$/.test(hashes[n])) throw new Error('Lista de hashes inválida.');
  }
  if (/[\r\n\0]/.test(coreDir) || !path.win32.isAbsolute(coreDir)) throw new Error('Pasta do core inválida.');
  const table = names.map((n) => `${psSingleQuote(n)}=${psSingleQuote(hashes[n])}`).join(';');
  return [
    "$ErrorActionPreference='Stop'",
    `$CheckupCoreSrc=${psSingleQuote(coreDir)}`,
    `$CheckupCoreHashes=@{${table}}`,
    "$ckSidSys='S-1-5-18';$ckSidAdm='S-1-5-32-544';$ckSidUsr='S-1-5-32-545'",
    // SHA-256 em hex minúsculo
    'function Get-CkHash([byte[]]$b){$h=[Security.Cryptography.SHA256]::Create();try{-join($h.ComputeHash($b)|ForEach-Object{$_.ToString(\'x2\')})}finally{$h.Dispose()}}',
    // ACL protegida: SYSTEM + Administradores FullControl (+ Users leitura se $u), dono Administradores
    'function New-CkSec([bool]$u){$s=New-Object Security.AccessControl.DirectorySecurity;$s.SetAccessRuleProtection($true,$false);$i=[Security.AccessControl.InheritanceFlags]\'ContainerInherit,ObjectInherit\';$r=@(@($ckSidSys,\'FullControl\'),@($ckSidAdm,\'FullControl\'));if($u){$r+=,@($ckSidUsr,\'ReadAndExecute\')};foreach($x in $r){$s.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier($x[0])),[Security.AccessControl.FileSystemRights]$x[1],$i,\'None\',\'Allow\')))};$s.SetOwner((New-Object Security.Principal.SecurityIdentifier($ckSidAdm)));$s}',
    // Pasta confiável: diretório real (sem reparse point), dono SYSTEM/Admins, só ACEs Allow esperadas
    'function Test-CkDir([string]$p,[bool]$u){try{$a=[IO.File]::GetAttributes($p);if(($a -band 1024) -or -not($a -band 16)){return $false};$c=[IO.Directory]::GetAccessControl($p);if(@($ckSidSys,$ckSidAdm) -notcontains $c.GetOwner([Security.Principal.SecurityIdentifier]).Value){return $false};$seen=@{};foreach($r in $c.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){$id=$r.IdentityReference.Value;$m=[int]$r.FileSystemRights;if($r.AccessControlType -ne \'Allow\'){return $false};if(@($ckSidSys,$ckSidAdm) -contains $id){if(($m -band 0x1F01FF) -ne 0x1F01FF){return $false};$seen[$id]=1}elseif($u -and $id -eq $ckSidUsr){if(($m -band (-bnot 0x1200A9)) -ne 0){return $false}}else{return $false}};if(-not($seen[$ckSidSys] -and $seen[$ckSidAdm])){return $false};return -not([IO.File]::GetAttributes($p) -band 1024)}catch{return $false}}',
    // Cria/saneia (mesma lógica de New-CheckupSecureDirectory): link -> remove só o link;
    // ACL/dono fora do padrão -> renomeia para .untrusted-<data> e recria; relê no fim.
    'function Initialize-CkDir([string]$p,[bool]$u){for($k=0;$k -lt 3;$k++){$a=$null;try{$a=[IO.File]::GetAttributes($p)}catch{};if($null -ne $a){if($a -band 1024){if($a -band 16){[IO.Directory]::Delete($p,$false)}else{[IO.File]::Delete($p)}}elseif(Test-CkDir $p $u){return}else{$q=$p+\'.untrusted-\'+(Get-Date -Format yyyyMMddHHmmssfff);if($a -band 16){[IO.Directory]::Move($p,$q)}else{[IO.File]::Move($p,$q)}}};$null=[IO.Directory]::CreateDirectory($p,(New-CkSec $u));if(Test-CkDir $p $u){return}};throw \'pasta protegida recusada\'}',
    'try{',
    "  $pdRoot=[Environment]::GetFolderPath('CommonApplicationData')",
    "  if(([IO.File]::GetAttributes($pdRoot) -band 1024)){throw 'ProgramData é reparse point'}",
    "  $pdApp=Join-Path $pdRoot 'CheckUP'",
    '  Initialize-CkDir $pdApp $false',
    "  $CheckupCoreDir=Join-Path $pdApp 'core'",
    '  Initialize-CkDir $CheckupCoreDir $true',
    `}catch{exit ${EXIT_CORE_DIR_REFUSED}}`,
    'try{',
    '  foreach($n in @($CheckupCoreHashes.Keys)){',
    '    $b=[IO.File]::ReadAllBytes((Join-Path $CheckupCoreSrc $n))',
    `    if((Get-CkHash $b) -ne $CheckupCoreHashes[$n]){exit ${EXIT_CORE_TAMPERED}}`,
    '    $t=Join-Path $CheckupCoreDir $n',
    '    $ta=$null;try{$ta=[IO.File]::GetAttributes($t)}catch{}',
    "    if($null -ne $ta){if($ta -band 16){if($ta -band 1024){[IO.Directory]::Delete($t,$false)}else{throw 'destino é diretório'}}else{[IO.File]::Delete($t)}}",
    '    [IO.File]::WriteAllBytes($t,$b)',
    `    if(([IO.File]::GetAttributes($t) -band 1024) -or ((Get-CkHash ([IO.File]::ReadAllBytes($t))) -ne $CheckupCoreHashes[$n])){exit ${EXIT_CORE_TAMPERED}}`,
    '  }',
    `}catch{exit ${EXIT_CORE_DIR_REFUSED}}`,
    "$CheckupPsExe=Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'",
    '# ---- corpo (só usa a cópia protegida em $CheckupCoreDir) ----',
    body
  ].join('\n');
}

// Corpo que roda um script do core pela cópia protegida, num powershell.exe filho (-File):
// mesmo contrato de exit code e $PSScriptRoot = pasta protegida (dot-sources internos também).
function buildRunProtectedFileBody(fileName, args) {
  if (!CORE_FILES.includes(fileName)) throw new Error('Script do core fora da lista.');
  const list = args.map((a) => psSingleQuote(a)).join(',');
  return [
    `$ckArgs=@(${list})`,
    `& $CheckupPsExe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File (Join-Path $CheckupCoreDir ${psSingleQuote(fileName)}) @ckArgs`,
    'exit $LASTEXITCODE'
  ].join('\n');
}

module.exports = {
  CORE_FILES,
  MANIFEST_PATH,
  EXIT_CORE_TAMPERED,
  EXIT_CORE_DIR_REFUSED,
  init,
  getCoreDir,
  getCoreFilePath,
  sha256Hex,
  hashCoreFile,
  loadManifest,
  getVerifiedCoreHashes,
  buildTrustedBootstrap,
  buildRunProtectedFileBody
};
