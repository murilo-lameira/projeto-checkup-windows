const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const vm = require('vm');

const projectRoot = path.resolve(__dirname, '..');
let hasFailed = false;

function logStep(title) {
  console.log(`\n=== ${title} ===`);
}

function logPass(msg) {
  console.log(`  [PASS] ${msg}`);
}

function logFail(msg) {
  console.error(`  [FAIL] ${msg}`);
  hasFailed = true;
}

// Módulos do processo principal (src/main/*.js), relativos à raiz
function listMainModules() {
  const dir = path.join(projectRoot, 'src', 'main');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.js')).sort().map((f) => `src/main/${f}`);
}

// Scripts clássicos do renderer (src/renderer/*.js), na ordem em que o index.html os carrega
function listRendererFiles() {
  const html = (() => { try { return fs.readFileSync(path.join(projectRoot, 'src', 'index.html'), 'utf8'); } catch (_) { return ''; } })();
  const fromHtml = [...html.matchAll(/<script\s+src=["'](renderer\/[\w.-]+\.js)["']/g)].map((m) => `src/${m[1]}`);
  if (fromHtml.length) return fromHtml;
  const dir = path.join(projectRoot, 'src', 'renderer');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((x) => x.endsWith('.js')).sort().map((x) => `src/renderer/${x}`);
}

// Arquivos JS que montam scripts PowerShell (renderer + processo principal)
function listPsBuilderFiles() {
  return listRendererFiles().concat(['main.js'], listMainModules());
}

// 1. Validação de Sintaxe JavaScript (node --check)
function validateJavaScriptSyntax() {
  logStep('1. Sintaxe JavaScript (node --check)');
  // Descobre por glob todo .js novo em scripts/ (exceto vendor) em vez de manter lista fixa
  const scriptsDir = path.join(projectRoot, 'scripts');
  const scriptFiles = fs.existsSync(scriptsDir)
    ? fs.readdirSync(scriptsDir, { withFileTypes: true }).filter((d) => d.isFile() && d.name.endsWith('.js')).map((d) => `scripts/${d.name}`).sort()
    : [];
  const jsFiles = ['main.js']
    .concat(scriptFiles, listRendererFiles(), listMainModules());
  if (listRendererFiles().length === 0) logFail('Nenhum script do renderer encontrado em src/renderer/');
  const preloadPath = path.join(projectRoot, 'src', 'preload.js');
  if (fs.existsSync(preloadPath)) {
    jsFiles.push('src/preload.js');
  }

  for (const relPath of jsFiles) {
    const fullPath = path.join(projectRoot, relPath);
    if (!fs.existsSync(fullPath)) {
      logFail(`Arquivo JS não encontrado: ${relPath}`);
      continue;
    }

    const res = spawnSync(process.execPath, ['--check', fullPath], {
      encoding: 'utf8'
    });

    if (res.status === 0) {
      logPass(`${relPath} (sintaxe válida)`);
    } else {
      const errOut = (res.stderr || res.stdout || 'Erro desconhecido').trim();
      logFail(`${relPath} falhou na validação sintática:\n${errOut}`);
    }
  }
}

// 2. Validação de Sintaxe AST PowerShell Nativa (core/*.ps1)
function validatePowerShellAst() {
  logStep('2. Sintaxe AST PowerShell Nativa (core/*.ps1)');
  const coreDir = path.join(projectRoot, 'core');
  const requiredPs1 = [
    'checkup.ps1',
    'ExecutarRotina.ps1',
    'RotinasLimpeza.ps1',
    'AnaliseAmeacas.ps1',
    'VerificacaoClamAv.ps1',
    'Instalar_Rotina.ps1'
  ];

  if (!fs.existsSync(coreDir)) {
    logFail('Diretório core/ não encontrado.');
    return;
  }

  const discoveredPs1 = fs
    .readdirSync(coreDir)
    .filter((f) => f.toLowerCase().endsWith('.ps1'));

  for (const req of requiredPs1) {
    if (!discoveredPs1.includes(req)) {
      logFail(`Script PowerShell obrigatório ausente em core/: ${req}`);
    }
  }

  if (discoveredPs1.length === 0) {
    logFail('Nenhum arquivo .ps1 encontrado em core/.');
    return;
  }

  // Script PowerShell que analisa a AST de cada arquivo usando Language.Parser::ParseFile
  const psCheckScript = `
    $ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    $coreDir = ${JSON.stringify(coreDir)}
    $files = Get-ChildItem -LiteralPath $coreDir -Filter '*.ps1' -File
    $results = @()
    foreach ($f in $files) {
      $tokens = $null
      $errors = $null
      try {
        $null = [System.Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$tokens, [ref]$errors)
        $errMessages = @()
        if ($errors -and $errors.Count -gt 0) {
          foreach ($e in $errors) {
            $errMessages += "Linha $($e.Extent.StartLineNumber): $($e.Message)"
          }
        }
        $results += [PSCustomObject]@{
          File = $f.Name
          Valid = ($errMessages.Count -eq 0)
          Errors = $errMessages
        }
      } catch {
        $results += [PSCustomObject]@{
          File = $f.Name
          Valid = $false
          Errors = @($_.Exception.Message)
        }
      }
    }
    $results | ConvertTo-Json -Compress -Depth 4
  `;

  const encoded = Buffer.from(psCheckScript, 'utf16le').toString('base64');
  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    { encoding: 'utf8', timeout: 30000 }
  );

  if (res.error || res.status !== 0) {
    const errMsg = res.error ? res.error.message : (res.stderr || res.stdout || '').trim();
    logFail(`Falha ao invocar PowerShell AST Parser: ${errMsg}`);
    return;
  }

  try {
    const rawOut = (res.stdout || '').trim();
    const parsed = JSON.parse(rawOut);
    const list = Array.isArray(parsed) ? parsed : [parsed];

    for (const item of list) {
      if (item.Valid) {
        logPass(`core/${item.File} (AST PowerShell válida)`);
      } else {
        const details = Array.isArray(item.Errors) ? item.Errors.join(' | ') : String(item.Errors);
        logFail(`core/${item.File} possui erro(s) de sintaxe AST: ${details}`);
      }
    }
  } catch (err) {
    logFail(`Erro ao interpretar saída JSON do AST Parser: ${err.message}`);
  }
}

// 3. Invariantes Críticos de Segurança e Governança (memory.md e AGENTS.md)
function validateSecurityAndGovernanceInvariants() {
  logStep('3. Invariantes Críticos de Segurança & Governança');

  // 3.1 Proteção contra auto-deleção portátil (-Exclude "*checkup*" nas limpezas de $env:TEMP)
  // 3.1.1 src/renderer/*.js + src/main/*.js (scripts gerados pelo processo principal)
  {
    const tempCleanupLines = [];
    const unprotectedLines = [];
    for (const rel of listRendererFiles().concat(listMainModules())) {
      const full = path.join(projectRoot, rel);
      if (!fs.existsSync(full)) {
        logFail(`${rel} não encontrado para verificação de invariantes.`);
        continue;
      }
      fs.readFileSync(full, 'utf8').split(/\r?\n/).forEach((line, idx) => {
        const hasEnvTemp = /\$env:TEMP/i.test(line);
        const isCleanupOrEnum = /\b(Remove-Item|Get-ChildItem)\b/i.test(line);
        if (hasEnvTemp && isCleanupOrEnum) {
          tempCleanupLines.push(`${rel}:${idx + 1}`);
          if (!/-Exclude\s+\\?["']\*checkup\*\\?["']/i.test(line)) unprotectedLines.push(`${rel}:${idx + 1}`);
        }
      });
    }

    if (tempCleanupLines.length === 0) {
      logFail('Nenhuma referência de limpeza de $env:TEMP encontrada em src/renderer/*.js ou src/main/*.js.');
    } else if (unprotectedLines.length > 0) {
      logFail(`Limpeza(s) de $env:TEMP sem proteção -Exclude "*checkup*" em: ${unprotectedLines.join(', ')}`);
    } else {
      logPass(`Proteção -Exclude "*checkup*" verificada em todas as ${tempCleanupLines.length} ocorrências de $env:TEMP (${tempCleanupLines.join(', ')})`);
    }
  }

  // 3.1.2 core/ExecutarRotina.ps1
  const executarRotinaPath = path.join(projectRoot, 'core', 'ExecutarRotina.ps1');
  if (!fs.existsSync(executarRotinaPath)) {
    logFail('core/ExecutarRotina.ps1 não encontrado para verificação de invariantes.');
  } else {
    const content = fs.readFileSync(executarRotinaPath, 'utf8');
    const lines = content.split(/\r?\n/);
    const tempCleanupLines = [];
    const unprotectedLines = [];

    lines.forEach((line, idx) => {
      const hasEnvTemp = /\$env:TEMP/i.test(line);
      const isCleanupOrEnum = /\b(Remove-Item|Get-ChildItem)\b/i.test(line);
      if (hasEnvTemp && isCleanupOrEnum) {
        tempCleanupLines.push(idx + 1);
        const hasExcludeCheckup = /-Exclude\s+["']\*checkup\*["']/i.test(line);
        if (!hasExcludeCheckup) {
          unprotectedLines.push(idx + 1);
        }
      }
    });

    if (tempCleanupLines.length === 0) {
      logFail('Nenhuma referência de limpeza de $env:TEMP com Get-ChildItem/Remove-Item encontrada em core/ExecutarRotina.ps1.');
    } else if (unprotectedLines.length > 0) {
      logFail(
        `Limpeza(s) de $env:TEMP sem proteção -Exclude "*checkup*" em core/ExecutarRotina.ps1 nas linhas: ${unprotectedLines.join(', ')}`
      );
    } else {
      logPass(
        `Proteção -Exclude "*checkup*" verificada no uso de $env:TEMP em core/ExecutarRotina.ps1 (linha ${tempCleanupLines.join(', ')})`
      );
    }
  }

  // 3.2 Proibição de Get-WmiObject em core/*.ps1 (exigindo Get-CimInstance)
  const coreDir = path.join(projectRoot, 'core');
  if (!fs.existsSync(coreDir)) {
    logFail('Diretório core/ não encontrado para verificação de WMI/CIM.');
  } else {
    const ps1Files = fs.readdirSync(coreDir).filter((f) => f.toLowerCase().endsWith('.ps1'));
    let wmiViolations = 0;

    for (const file of ps1Files) {
      const fullPath = path.join(coreDir, file);
      const content = fs.readFileSync(fullPath, 'utf8');
      const lines = content.split(/\r?\n/);

      lines.forEach((line, idx) => {
        const codeOnly = line.split('#')[0];
        if (/\bGet-WmiObject\b/i.test(codeOnly)) {
          logFail(
            `Uso proibido de Get-WmiObject detectado em core/${file}:${idx + 1}. Utilize o cmdlet moderno Get-CimInstance.`
          );
          wmiViolations++;
        }
      });
    }

    if (wmiViolations === 0) {
      logPass(
        `Nenhum uso de Get-WmiObject detectado em core/*.ps1 (${ps1Files.length} scripts em conformidade com Get-CimInstance)`
      );
    }
  }

  // 3.3 Zero Downloads de Binários/Drivers de Terceiros em core/*.ps1
  if (fs.existsSync(coreDir)) {
    const ps1Files = fs.readdirSync(coreDir).filter((f) => f.toLowerCase().endsWith('.ps1'));
    let downloadViolations = 0;

    for (const file of ps1Files) {
      const fullPath = path.join(coreDir, file);
      const content = fs.readFileSync(fullPath, 'utf8');
      const lines = content.split(/\r?\n/);

      lines.forEach((line, idx) => {
        const codeOnly = line.split('#')[0];
        if (!codeOnly.trim()) return;

        // Proíbe download de LibreHardwareMonitor ou referências de download de zip/dll/sys
        const isLhmDownload =
          /LibreHardwareMonitor/i.test(codeOnly) &&
          /(download|releases|\.zip|\.dll|\.sys)/i.test(codeOnly);

        // Proíbe Invoke-WebRequest / Invoke-RestMethod baixando binários/drivers de terceiros
        const isBinaryDownload =
          /\b(Invoke-WebRequest|Invoke-RestMethod|Start-BitsTransfer)\b/i.test(codeOnly) &&
          /(\.sys|\.dll|\.zip|\.exe|LibreHardwareMonitor|lhm)/i.test(codeOnly);

        if (isLhmDownload || isBinaryDownload) {
          logFail(
            `Violação de Zero Binários de Terceiros em core/${file}:${idx + 1}: Download ou extração de binário de terceiros detectado (${codeOnly.trim()})`
          );
          downloadViolations++;
        }
      });
    }

    if (downloadViolations === 0) {
      logPass(
        'Nenhum download de binário/driver de terceiros (LibreHardwareMonitor/.sys/.dll) detectado em core/*.ps1'
      );
    }
  }

  // 3.4 Invariantes dos Documentos .md: UTF-8 sem BOM, LF puro ('\\n') e Regra das 200 Linhas
  const mdFilesToInspect = [];

  // Raiz (apenas arquivos diretos .md)
  for (const entry of fs.readdirSync(projectRoot, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
      mdFilesToInspect.push(path.join(projectRoot, entry.name));
    }
  }

  // Check Up/ e .agents/ (recursivo)
  function collectMdRecursive(dirPath) {
    if (!fs.existsSync(dirPath)) return;
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        collectMdRecursive(full);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        mdFilesToInspect.push(full);
      }
    }
  }

  collectMdRecursive(path.join(projectRoot, 'Check Up'));
  collectMdRecursive(path.join(projectRoot, '.agents'));

  let md200Violations = 0;
  let mdEncodingViolations = 0;

  for (const mdPath of mdFilesToInspect) {
    const rel = path.relative(projectRoot, mdPath).replace(/\\/g, '/');
    const buffer = fs.readFileSync(mdPath);

    // 1. Verificação de BOM UTF-8 (0xEF, 0xBB, 0xBF)
    const hasBom =
      (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) ||
      buffer.toString('utf8').startsWith('\uFEFF');

    if (hasBom) {
      logFail(`Arquivo .md com BOM UTF-8 detectado: ${rel} (exigido UTF-8 sem BOM)`);
      mdEncodingViolations++;
    }

    // 2. Verificação de quebra de linha CRLF (\r\n) vs LF (\n)
    const content = buffer.toString('utf8');
    if (content.includes('\r\n')) {
      logFail(`Arquivo .md com quebras de linha CRLF (\\r\\n) detectado: ${rel} (exigido LF puro '\\n')`);
      mdEncodingViolations++;
    }

    // 3. Regra das 200 Linhas
    const normalized = content.replace(/\r\n/g, '\n').replace(/\n$/, '');
    const lineCount = normalized.length === 0 ? 0 : normalized.split('\n').length;

    if (lineCount > 200) {
      logFail(`Regra das 200 Linhas violada: ${rel} possui ${lineCount} linhas (máximo permitido: 200)`);
      md200Violations++;
    }
  }

  if (mdEncodingViolations === 0) {
    logPass(
      `Codificação UTF-8 sem BOM e LF puro ('\\n') verificada em todos os ${mdFilesToInspect.length} arquivos .md`
    );
  }

  if (md200Violations === 0) {
    logPass(
      `Regra das 200 Linhas cumprida em todos os ${mdFilesToInspect.length} arquivos .md inspecionados (raiz, Check Up/ e .agents/)`
    );
  }

  // 3.5 Governança de Repositório: .gitattributes na raiz com diretiva LF para markdown
  const gitattributesPath = path.join(projectRoot, '.gitattributes');
  if (!fs.existsSync(gitattributesPath)) {
    logFail('Arquivo .gitattributes não encontrado na raiz do projeto.');
  } else {
    const gitattrContent = fs.readFileSync(gitattributesPath, 'utf8');
    if (/\*\.md\s+text\s+eol=lf/i.test(gitattrContent)) {
      logPass('.gitattributes presente na raiz com diretiva "*.md text eol=lf"');
    } else {
      logFail('.gitattributes presente na raiz, mas sem a diretiva "*.md text eol=lf"');
    }
  }

  // 3.6 Governança de Multi-Agentes: Squad completo em scripts/pixel_agents_bridge.js
  const bridgePath = path.join(projectRoot, 'scripts', 'pixel_agents_bridge.js');
  if (!fs.existsSync(bridgePath)) {
    logFail('scripts/pixel_agents_bridge.js não encontrado para verificação do Squad.');
  } else {
    const bridgeContent = fs.readFileSync(bridgePath, 'utf8');
    const squadMatch = bridgeContent.match(/const\s+SQUAD\s*=\s*(\[[\s\S]*?\n\]);/);
    const hasExport = /\bmodule\.exports\s*=\s*\{[\s\S]*?\bSQUAD\b/.test(bridgeContent);

    let squadLength = 0;
    if (squadMatch) {
      try {
        const parsedSquad = vm.runInNewContext(squadMatch[1]);
        if (Array.isArray(parsedSquad)) {
          squadLength = parsedSquad.length;
        }
      } catch {
        const idMatches = bridgeContent.match(/id:\s*['"]checkup-[a-z_-]+['"]/g) || [];
        squadLength = idMatches.length;
      }
    }

    if (hasExport && squadLength === 6) {
      logPass(
        `scripts/pixel_agents_bridge.js exporta os 6 agentes do Squad (SQUAD.length === 6)`
      );
    } else {
      logFail(
        `scripts/pixel_agents_bridge.js inválido: exporta SQUAD? ${hasExport} | Quantidade de agentes: ${squadLength} (esperado: 6)`
      );
    }
  }
}

// 4. Invariantes da Onda 1 (encoding dos .ps1, elevação segura, dependências, CSP)
function validateWave1Invariants() {
  logStep('4. Invariantes da Onda 1 (BOM, SYSTEM, .bat em TEMP, core/lib, versão, CSP)');
  const coreDir = path.join(projectRoot, 'core');
  const readIf = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);

  // 4.a Todo core/*.ps1 com caractere não-ASCII precisa de BOM UTF-8 (Windows PowerShell 5.1 lê como ANSI sem BOM)
  if (fs.existsSync(coreDir)) {
    let bad = 0;
    const ps1 = fs.readdirSync(coreDir).filter((f) => f.toLowerCase().endsWith('.ps1'));
    for (const f of ps1) {
      const buf = fs.readFileSync(path.join(coreDir, f));
      const nonAscii = buf.some((b) => b > 127);
      const bom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
      if (nonAscii && !bom) {
        logFail(`core/${f} contém não-ASCII mas não tem BOM UTF-8 (acentos corrompem no PowerShell 5.1)`);
        bad++;
      }
    }
    if (bad === 0) logPass(`BOM UTF-8 presente em todo core/*.ps1 com não-ASCII (${ps1.length} scripts)`);
  }

  // 4.b Tarefa SYSTEM não pode executar script em local gravável pelo usuário
  const sysFiles = listPsBuilderFiles()
    .concat(fs.existsSync(coreDir) ? fs.readdirSync(coreDir).map((f) => `core/${f}`) : []);
  const userPath = /(os\.homedir\(\)|%USERPROFILE%|\$env:USERPROFILE|%TEMP%|\$env:TEMP|os\.tmpdir\(\)|%LOCALAPPDATA%|\$env:LOCALAPPDATA|%APPDATA%|\$env:APPDATA)/i;
  let systemViolations = 0;
  let systemTasks = 0;
  for (const rel of sysFiles) {
    const content = readIf(path.join(projectRoot, rel));
    if (content === null) continue;
    const lines = content.split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (!/\/ru\s+SYSTEM/i.test(line)) return;
      systemTasks++;
      const from = Math.max(0, idx - 40);
      for (let i = from; i <= idx; i++) {
        if (/(\$script\s*=|\$tr\s*=|\$dir\s*=|\/tr\b)/i.test(lines[i]) && userPath.test(lines[i])) {
          logFail(`Tarefa SYSTEM (${rel}:${idx + 1}) aponta para caminho do usuário em ${rel}:${i + 1}: ${lines[i].trim()}`);
          systemViolations++;
        }
      }
    });
  }
  if (systemViolations === 0) {
    logPass(`Nenhuma tarefa schtasks /ru SYSTEM aponta para %USERPROFILE%/homedir/%TEMP% (${systemTasks} tarefa(s) SYSTEM analisada(s))`);
  }

  // 4.c Sem .bat previsível em tmpdir seguido de RunAs
  let batViolations = 0;
  for (const rel of listPsBuilderFiles()) {
    const content = readIf(path.join(projectRoot, rel));
    if (content === null) continue;
    content.split(/\r?\n/).forEach((line, idx) => {
      if (/checkup_run_|RunMaintenanceTask\.bat/i.test(line)) {
        logFail(`Launcher .bat previsível em TEMP (${rel}:${idx + 1}): ${line.trim()}`);
        batViolations++;
      }
    });
  }
  if (batViolations === 0) logPass('Nenhum launcher .bat em %TEMP% (checkup_run_ / RunMaintenanceTask.bat) em src/renderer/main.js/src/main');

  // 4.d core/lib inexistente e nenhum .dll em core/
  const libDir = path.join(coreDir, 'lib');
  const dlls = [];
  (function walk(d) {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.(dll|sys)$/i.test(e.name)) dlls.push(path.relative(projectRoot, full));
    }
  })(coreDir);
  if (fs.existsSync(libDir)) logFail('core/lib existe (binários de terceiros removidos na Onda 1)');
  else if (dlls.length > 0) logFail(`Binários .dll/.sys em core/: ${dlls.join(', ')}`);
  else logPass('core/lib não existe e não há .dll/.sys em core/');

  // 4.e Versão do package.json vs memory.md (aviso, não falha)
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
    const mem = readIf(path.join(projectRoot, 'memory.md')) || '';
    const m = mem.match(/\(v(\d+\.\d+\.\d+)\)/);
    if (!m) console.log('  [WARN] memory.md não cita versão no formato (vX.Y.Z)');
    else if (m[1] !== pkg.version) console.log(`  [WARN] Versão divergente: package.json=${pkg.version} vs memory.md=${m[1]}`);
    else logPass(`Versão ${pkg.version} consistente entre package.json e memory.md`);
  } catch (err) {
    logFail(`Falha ao comparar versões: ${err.message}`);
  }

  // 4.f CSP em index.html
  const html = readIf(path.join(projectRoot, 'src', 'index.html'));
  if (html === null) logFail('src/index.html não encontrado');
  else if (/<meta[^>]+http-equiv=["']Content-Security-Policy["'][^>]*>/i.test(html)) logPass('src/index.html possui meta Content-Security-Policy');
  else logFail('src/index.html sem meta Content-Security-Policy');

  // 4.g/4.h/4.i Heurísticas de segurança nos scripts PowerShell gerados (renderer + processo principal)
  {
    // Exceções justificadas: { 'arquivo:linha': 'motivo' } (vazio = nenhuma exceção)
    const RECURSE_ALLOW = {};
    const isComment = (l) => /^\s*(\/\/|#|\*|\/\*)/.test(l);
    const g = [];
    const h = [];
    const iv = [];
    for (const rel of listPsBuilderFiles()) {
      const content = readIf(path.join(projectRoot, rel));
      if (content === null) {
        logFail(`${rel} não encontrado para heurísticas 4.g/4.h/4.i`);
        continue;
      }
      const rl = content.split(/\r?\n/);
      rl.forEach((line, idx) => {
        if (isComment(line)) return;
        const key = `${rel}:${idx + 1}`;
        // (g) Remove-Item + -Recurse na mesma linha ou em até 2 linhas de continuação (crase)
        if (/\bRemove-Item\b/i.test(line)) {
          let span = line;
          for (let k = 0; k < 2 && /`\s*$/.test(rl[idx + k] || ''); k++) span += ' ' + (rl[idx + k + 1] || '');
          if (/-Recurse\b/i.test(span) && !RECURSE_ALLOW[key]) g.push(key);
        }
        // (h) cmd.exe /c junto com -Verb RunAs na mesma linha
        if (/\bcmd(\.exe)?\s+\/c\b/i.test(line) && /-Verb\s+RunAs/i.test(line)) h.push(key);
        // (i) icacls com /T
        if (/\bicacls\b/i.test(line) && /(^|\s)\/T\b/.test(line)) iv.push(key);
      });
    }
    if (g.length) logFail(`Remove-Item com -Recurse em script gerado: ${g.join(', ')} (PS 5.1 segue junctions)`);
    else logPass('4.g Nenhum Remove-Item -Recurse (fora de comentários) em src/renderer/main.js/src/main');
    if (h.length) logFail(`cmd.exe /c junto com -Verb RunAs: ${h.join(', ')}`);
    else logPass('4.h Nenhum "cmd.exe /c" junto com "-Verb RunAs" na mesma linha em src/renderer/main.js/src/main');
    if (iv.length) logFail(`icacls com /T: ${iv.join(', ')}`);
    else logPass('4.i Nenhum icacls com /T em src/renderer/main.js/src/main');
  }

  validateRendererIsolation(readIf);
}

// 4.j-4.o Isolamento do renderer (Lote 2): contextIsolation + sandbox, preload sem ipcRenderer cru,
// nenhum canal IPC genérico de execução e cadeia de confiança do core para rotinas elevadas
function validateRendererIsolation(readIf) {
  const mainJs = readIf(path.join(projectRoot, 'main.js'));
  if (mainJs === null) {
    logFail('main.js não encontrado para os invariantes de isolamento');
  } else {
    const code = mainJs.replace(/\/\/.*$/gm, '');
    const want = [
      ['contextIsolation', /contextIsolation\s*:\s*true\b/, /contextIsolation\s*:\s*false\b/],
      ['sandbox', /sandbox\s*:\s*true\b/, /sandbox\s*:\s*false\b/],
      ['nodeIntegration', /nodeIntegration\s*:\s*false\b/, /nodeIntegration\s*:\s*true\b/]
    ];
    for (const [name, okRe, badRe] of want) {
      if (okRe.test(code) && !badRe.test(code)) logPass(`4.j main.js: ${name} configurado com segurança (${okRe.source.replace(/\\s\*/g, ' ').replace(/\\b/g, '')})`);
      else logFail(`4.j main.js: ${name} fora do padrão (esperado ${name === 'nodeIntegration' ? 'false' : 'true'})`);
    }
  }

  {
    const bad = [];
    for (const rel of listRendererFiles()) {
      const rend = readIf(path.join(projectRoot, rel));
      if (rend === null) { bad.push(`${rel} (ausente)`); continue; }
      rend.split(/\r?\n/).forEach((line, idx) => {
        if (/^\s*\/\//.test(line)) return;
        if (/\brequire\s*\(/.test(line) || /\bipcRenderer\b/.test(line) || /window\.checkupBridge/.test(line)) bad.push(`${rel}:${idx + 1}`);
      });
    }
    if (bad.length) logFail(`4.k renderer usa require()/ipcRenderer/checkupBridge em: ${bad.join(', ')}`);
    else logPass('4.k src/renderer/*.js sem require(), ipcRenderer ou window.checkupBridge (só window.checkupAPI)');
  }

  const preload = readIf(path.join(projectRoot, 'src', 'preload.js'));
  if (preload === null) {
    logFail('4.l src/preload.js não encontrado');
  } else {
    const code = preload.replace(/\/\/.*$/gm, '');
    const problems = [];
    if (/exposeInMainWorld\s*\([^)]*ipcRenderer\s*[,)]/.test(code)) problems.push('expõe ipcRenderer direto');
    if (/\bipcRenderer\s*[,}]/.test(code.replace(/const\s*\{[^}]*\}\s*=\s*require\([^)]*\)\s*;?/g, ''))) problems.push('ipcRenderer como valor de propriedade');
    if (/ipcRenderer\s*:/.test(code)) problems.push('propriedade ipcRenderer');
    if (/\.\.\.\s*ipcRenderer\b/.test(code)) problems.push('spread de ipcRenderer');
    // invoke com canal em variável só dentro dos helpers internos (parâmetro "channel"), e todo
    // uso dos helpers call()/invokeJob() com canal literal: o renderer nunca escolhe o canal
    const dynInvoke = code.match(/invoke\s*\(\s*([a-zA-Z_$][\w$]*)\s*[,)]/g) || [];
    if (dynInvoke.some((s) => !/invoke\s*\(\s*channel\s*[,)]/.test(s))) problems.push('ipcRenderer.invoke com canal vindo de variável (canal genérico)');
    if (/\b(?:call|invokeJob)\s*\(\s*[^'"\s]/.test(code.replace(/function\s+invokeJob\s*\(/g, '').replace(/const\s+call\s*=\s*\(/g, ''))) problems.push('helper de IPC chamado com canal não literal');
    if (/\(\s*channel\b/.test(code.replace(/function\s+invokeJob\s*\(\s*channel\b/g, '').replace(/const\s+call\s*=\s*\(\s*channel\b/g, '').replace(/invoke\s*\(\s*channel\b/g, ''))) problems.push('função exposta recebe "channel" como parâmetro');
    if (/checkupBridge/.test(code)) problems.push('window.checkupBridge ainda exposto');
    if (!/exposeInMainWorld\s*\(\s*['"]checkupAPI['"]/.test(code)) problems.push('checkupAPI não exposto via contextBridge');
    if (problems.length) logFail(`4.l src/preload.js: ${problems.join('; ')}`);
    else logPass('4.l src/preload.js expõe só window.checkupAPI (funções por operação, sem ipcRenderer cru)');
  }

  // 4.m Nenhum handler IPC genérico de execução (exec/spawn/powershell/shell/run-command)
  const ipcFiles = ['main.js'].concat(listMainModules());
  const generic = [];
  const channels = [];
  for (const rel of ipcFiles) {
    const content = readIf(path.join(projectRoot, rel));
    if (content === null) continue;
    content.split(/\r?\n/).forEach((line, idx) => {
      const m = line.match(/(?:ipcMain\.(?:handle|on|once)|\bhandle)\s*\(\s*['"`]([^'"`]+)['"`]/);
      if (!m) return;
      channels.push(m[1]);
      if (/(^|[:\-_])(exec|spawn|run-?powershell|powershell|ps|shell|cmd|run-?command|eval|execute)($|[:\-_])/i.test(m[1])) {
        generic.push(`${rel}:${idx + 1} (${m[1]})`);
      }
    });
    // ipcMain.handle(variável) só dentro do wrapper "const handle = (channel, fn)" e todo handle() com literal
    const dynRegs = content.match(/ipcMain\.(?:handle|on|once)\s*\(\s*[a-zA-Z_$][\w$]*\s*,/g) || [];
    const wrapperOk = /const\s+handle\s*=\s*\(\s*channel\s*,\s*fn\s*\)\s*=>/.test(content);
    if (dynRegs.length > 1 || (dynRegs.length === 1 && !(wrapperOk && /ipcMain\.handle\s*\(\s*channel\s*,/.test(dynRegs[0])))) {
      generic.push(`${rel} (canal IPC registrado a partir de variável)`);
    }
    if (wrapperOk && /(^|[^\w.])handle\s*\(\s*[^'"\s]/m.test(content.replace(/const\s+handle\s*=\s*\(/g, ''))) {
      generic.push(`${rel} (handle() chamado com canal não literal)`);
    }
  }
  if (generic.length) logFail(`4.m Canal IPC genérico de execução: ${generic.join(', ')}`);
  else if (channels.length === 0) logFail('4.m Nenhum canal IPC encontrado (esperado src/main/ipc.js)');
  else logPass(`4.m ${channels.length} canais IPC por operação, nenhum genérico de execução`);

  // 4.n Cadeia de confiança do core: gerador de manifesto no build + verificação no main
  const pkgRaw = readIf(path.join(projectRoot, 'package.json'));
  const trust = readIf(path.join(projectRoot, 'src', 'main', 'coreTrust.js'));
  try {
    const pkg = JSON.parse(pkgRaw || '{}');
    const build = String((pkg.scripts && pkg.scripts.build) || '');
    const manifestScript = String((pkg.scripts && pkg.scripts['manifest:core']) || '');
    const runsGenerator = /gen-core-manifest\.js/.test(build) || (/manifest:core/.test(build) && /gen-core-manifest\.js/.test(manifestScript));
    if (!runsGenerator) logFail('4.n "npm run build" não gera o manifesto do core (scripts/gen-core-manifest.js)');
    else if (!fs.existsSync(path.join(projectRoot, 'scripts', 'gen-core-manifest.js'))) logFail('4.n scripts/gen-core-manifest.js ausente');
    else if (!trust || !/getVerifiedCoreHashes/.test(trust) || !/Get-FileHash|SHA256/i.test(trust)) logFail('4.n src/main/coreTrust.js sem verificação SHA-256 do core');
    else logPass('4.n Manifesto do core gerado no build e conferido (SHA-256) antes de rotina elevada');
    const nsis = pkg.build && pkg.build.nsis;
    const targets = [].concat((pkg.build && pkg.build.win && pkg.build.win.target) || []);
    if (targets.includes('nsis') && nsis && nsis.perMachine === true) logPass('4.o Alvo NSIS per-machine configurado (Program Files)');
    else logFail('4.o Alvo NSIS per-machine ausente em package.json (build.win.target + build.nsis.perMachine)');

    // 4.p Whitelist do pacote: o electron-builder NÃO respeita o .gitignore; sem build.files o asar
    // leva histórico (nome do PC), relatórios, .claude/, cofre "Check Up/", scripts/...
    const files = pkg.build && pkg.build.files;
    const BROAD = /^(\*\*|\*\*\/\*|\*|\.\/?|\.\/\*\*(\/\*)?|\/?\*\*\/\*\.\*)$/;
    // extraResources aceito: a string "core/**" ou { from: "core", to: "core", filter } cujo filtro
    // só inclui dentro de core/ e exclui os .bat/.cmd e o Instalar_Rotina.ps1 desativados.
    const isCoreOnlyExtra = (e) => {
      if (e === 'core/**') return true;
      if (!e || typeof e !== 'object' || e.from !== 'core' || e.to !== 'core') return false;
      const filter = [].concat(e.filter || []);
      if (filter.some((f) => typeof f !== 'string' || f.includes('..'))) return false;
      return ['!**/*.bat', '!**/*.cmd', '!**/Instalar_Rotina.ps1'].every((x) => filter.includes(x));
    };
    if (!Array.isArray(files) || files.length === 0) {
      logFail('4.p build.files ausente em package.json (whitelist obrigatória do app.asar)');
    } else {
      const broad = files.filter((f) => typeof f !== 'string' || (!f.startsWith('!') && BROAD.test(f.trim())));
      const required = ['main.js', 'package.json'].filter((r) => !files.includes(r));
      const extras = [].concat((pkg.build && pkg.build.extraResources) || []);
      if (broad.length) logFail(`4.p build.files com padrão amplo (inclui tudo): ${broad.join(', ')}`);
      else if (required.length) logFail(`4.p build.files sem ${required.join(', ')}`);
      else if (extras.length !== 1 || !isCoreOnlyExtra(extras[0])) logFail(`4.p extraResources deve ser só core/ (atual: ${JSON.stringify(extras)})`);
      else if (!(pkg.scripts && /verify-package\.js/.test(String(pkg.scripts['verify:package'] || '')))) logFail('4.p script "verify:package" ausente (scripts/verify-package.js)');
      else logPass(`4.p build.files em whitelist (${files.length} padrões), extraResources só com core/ e verify:package presente`);
    }

    // 4.q Fuses do Electron no pacote: sem RunAsNode/NODE_OPTIONS/--inspect, asar íntegro e obrigatório
    const fz = (pkg.build && pkg.build.electronFuses) || {};
    const wantFuses = { runAsNode: false, enableNodeOptionsEnvironmentVariable: false, enableNodeCliInspectArguments: false, enableEmbeddedAsarIntegrityValidation: true, onlyLoadAppFromAsar: true };
    const badFuses = Object.entries(wantFuses).filter(([k, v]) => fz[k] !== v).map(([k]) => k);
    if (badFuses.length) logFail(`4.q build.electronFuses fora do esperado: ${badFuses.join(', ')}`);
    else if (pkg.build.asar !== true || pkg.build.disableAsarIntegrity) logFail('4.q asar desligado ou integridade do asar desativada');
    else logPass('4.q Fuses: RunAsNode/NODE_OPTIONS/--inspect desligados; integridade do asar e OnlyLoadAppFromAsar ligados');
  } catch (err) {
    logFail(`4.n/4.o Falha ao ler package.json: ${err.message}`);
  }
}

// 5. Invariantes da Onda 2: status honesto, telemetria sem netstat, cancelamento só por jobId,
// Add-Type sob demanda, benchmark sem cache e caminho único da manutenção
function validateWave2Invariants() {
  logStep('5. Invariantes da Onda 2 (telemetria, saúde, cancelamento, Add-Type, benchmark, manutenção)');
  const readIf = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
  const stripComments = (c) => c.split(/\r?\n/).map((l) => (/^\s*(\/\/|\*|\/\*)/.test(l) ? '' : l)).join('\n');
  const jsFiles = listRendererFiles().concat(['main.js', 'src/preload.js'], listMainModules());

  // 5.a Nenhum netstat (nem periódico nem avulso) no app
  {
    const hits = [];
    for (const rel of jsFiles) {
      const c = readIf(path.join(projectRoot, rel));
      if (c === null) continue;
      stripComments(c).split('\n').forEach((l, i) => { if (/\bnetstat(\.exe)?\b|NETSTAT_EXE/i.test(l)) hits.push(`${rel}:${i + 1}`); });
    }
    if (hits.length) logFail(`5.a netstat ainda usado: ${hits.join(', ')}`);
    else logPass('5.a Telemetria sem netstat (rede via PowerShell persistente com GetIPStatistics)');
  }

  // 5.b Renderer sem setInterval de coleta (a telemetria é empurrada pelo main e pausa com a janela oculta)
  {
    const hits = [];
    for (const rel of listRendererFiles()) {
      const c = readIf(path.join(projectRoot, rel));
      if (c === null) continue;
      const lines = stripComments(c).split('\n');
      lines.forEach((l, i) => {
        if (/sampleNetwork|getRealtimeMetrics/.test(l)) hits.push(`${rel}:${i + 1} (canal removido)`);
        if (/setInterval\s*\(/.test(l) && /checkupAPI|monitor(Network|Realtime)/.test(lines.slice(i, i + 4).join(' '))) hits.push(`${rel}:${i + 1} (setInterval chamando o main)`);
      });
    }
    const tel = readIf(path.join(projectRoot, 'src', 'main', 'telemetry.js')) || '';
    const pauseOk = /'hide'/.test(tel) && /'minimize'/.test(tel) && /'restore'/.test(tel) && /'show'/.test(tel) && /isMinimized\(\)/.test(tel);
    if (hits.length) logFail(`5.b Coleta periódica no renderer: ${hits.join(', ')}`);
    else if (!pauseOk) logFail('5.b src/main/telemetry.js não pausa com hide/minimize e retoma com show/restore');
    else logPass('5.b Telemetria por push do main, pausada com a janela oculta/minimizada');
  }

  // 5.c Painel de saúde sem nota fixa: "--" até existir diagnóstico
  {
    const html = readIf(path.join(projectRoot, 'src', 'index.html')) || '';
    const m = html.match(/id=["']healthScoreNumber["'][^>]*>([^<]*)</);
    const off = html.match(/id=["']healthScoreCircle["'][^>]*stroke-dashoffset=["'](\d+)["']/);
    if (!m) logFail('5.c healthScoreNumber não encontrado no index.html');
    else if (/\d/.test(m[1])) logFail(`5.c Nota de saúde fixa no HTML ("${m[1].trim()}"); deve ser "--" até o diagnóstico`);
    else if (off && off[1] !== '264') logFail(`5.c Anel de saúde pré-preenchido (stroke-dashoffset=${off[1]})`);
    else logPass('5.c Painel de saúde começa em "sem diagnóstico" (sem 92/100 fixo)');
  }

  // 5.d Cancelamento: o renderer só manda o jobId
  {
    const ipc = readIf(path.join(projectRoot, 'src', 'main', 'ipc.js')) || '';
    const pre = readIf(path.join(projectRoot, 'src', 'preload.js')) || '';
    const h = ipc.match(/handle\('routine:cancel',\s*\(e,\s*jobId,\s*\.\.\.rest\)\s*=>\s*\{([\s\S]*?)\n\s*\}\);/);
    const preOk = /cancelRoutine:\s*\(jobId\)\s*=>\s*ipcRenderer\.invoke\('routine:cancel',\s*jobId\)/.test(pre);
    if (!h || !/vNoArgs\(rest\)/.test(h[1]) || !/vJobId\(jobId\)/.test(h[1])) logFail('5.d routine:cancel deve aceitar só o jobId (vJobId + vNoArgs)');
    else if (!preOk) logFail('5.d preload: cancelRoutine deve repassar só o jobId');
    else logPass('5.d Cancelamento só pelo jobId (nenhum caminho/PID vem do renderer)');
  }

  // 5.e Add-Type só sob demanda e só se o tipo ainda não existir
  {
    const bad = [];
    const files = fs.readdirSync(path.join(projectRoot, 'core')).filter((x) => x.toLowerCase().endsWith('.ps1')).map((x) => `core/${x}`).concat(jsFiles);
    for (const rel of files) {
      const c = readIf(path.join(projectRoot, rel));
      if (c === null) continue;
      const lines = c.split(/\r?\n/);
      lines.forEach((l, i) => {
        if (!/\bAdd-Type\b/.test(l) || /^\s*(#|\/\/|\*)/.test(l)) return;
        const ctx = lines.slice(Math.max(0, i - 3), i + 1).join('\n');
        if (!/-as\s*\[type\]|PSTypeName/i.test(ctx)) bad.push(`${rel}:${i + 1}`);
      });
    }
    if (bad.length) logFail(`5.e Add-Type sem checar se o tipo já existe: ${bad.join(', ')}`);
    else logPass('5.e Todo Add-Type confere antes se o tipo já existe (compilação sob demanda)');
  }

  // 5.f Benchmark sem cache, na pasta do app, apagado no fim
  {
    const ops = readIf(path.join(projectRoot, 'src', 'main', 'operations.js')) || '';
    const ok = /NO_BUFFERING\s*=\s*0x20000000/.test(ops) && /WRITE_THROUGH\s*=\s*0x80000000/.test(ops)
      && /'CheckUP',\s*'bench'/.test(ops) && /finally\s*\{\s*Remove-Item -LiteralPath \$file/.test(ops) && !/GetTempPath\(\)/.test(ops);
    if (ok) logPass('5.f Benchmark com NO_BUFFERING/WRITE_THROUGH em %LOCALAPPDATA%\\CheckUP\\bench, arquivo apagado no finally');
    else logFail('5.f Benchmark de disco fora do padrão (cache do Windows, pasta TEMP ou arquivo não apagado)');
  }

  // 5.g Caminho único: manutenção e tarefa agendada pelo lote do ExecutarRotina.ps1; TRIM no volume do sistema
  {
    const el = readIf(path.join(projectRoot, 'src', 'main', 'elevatedOps.js')) || '';
    const er = readIf(path.join(projectRoot, 'core', 'ExecutarRotina.ps1')) || '';
    const maint = readIf(path.join(projectRoot, 'src', 'renderer', 'manutencao.js')) || '';
    const problems = [];
    if (/buildMaintElevatedBody|maintenanceElevatedPhase|maintenanceUserPhase/.test(el)) problems.push('fases antigas da manutenção em elevatedOps.js');
    if (!/-Rotina lote -Lote/.test(el)) problems.push('tarefa agendada não usa o lote do ExecutarRotina.ps1');
    if (/Optimize-Volume\s+-DriveLetter\s+C\b/.test(el + er)) problems.push('Optimize-Volume com letra C fixa');
    if (/Get-PhysicalDisk\s*\|\s*Select-Object\s+-First\s+1/.test(el + er)) problems.push('TRIM decidido pelo primeiro disco físico');
    if (!/runRoutineBatch\(/.test(maint)) problems.push('manutenção do renderer fora do lote');
    if (problems.length) logFail(`5.g ${problems.join('; ')}`);
    else logPass('5.g Manutenção e tarefa mensal pelo lote do ExecutarRotina.ps1; TRIM no volume do sistema');
  }

  // 5.h Elevação só pelo mapa do main (o renderer não escolhe UAC)
  {
    const rt = readIf(path.join(projectRoot, 'src', 'main', 'routines.js')) || '';
    const rendHits = [];
    for (const rel of listRendererFiles()) {
      const c = readIf(path.join(projectRoot, rel));
      if (c && /elevate\s*:\s*(true|elevate)/.test(stripComments(c))) rendHits.push(rel);
    }
    if (!/const elevate = routineNeedsElevation\(routineKey, modo\);/.test(rt) || /o\.elevate/.test(rt)) logFail('5.h routines.js deve decidir a elevação só pelo mapa (sem opts.elevate)');
    else if (rendHits.length) logFail(`5.h renderer ainda pede elevação: ${rendHits.join(', ')}`);
    else logPass('5.h Elevação decidida só pelo mapa do main (memory.md, seção 7)');
  }
}

// 6. Onda 3: design system, acessibilidade e desempenho visual (src/style.css, index.html, renderer)
function validateWave3Invariants() {
  logStep('6. Onda 3: design system e acessibilidade');
  const read = (rel) => { try { return fs.readFileSync(path.join(projectRoot, rel), 'utf8'); } catch (_) { return ''; } };
  const css = read('src/style.css');
  const html = read('src/index.html');
  const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');

  // 6.a Nenhum texto abaixo de 11px (11px só para rótulos auxiliares)
  const small = [...cssNoComments.matchAll(/font-size:\s*([0-9.]+)px/g)].map((m) => Number(m[1])).filter((v) => v < 11);
  const smallInline = [];
  for (const rel of ['src/index.html'].concat(listRendererFiles())) {
    for (const m of read(rel).matchAll(/font-size:\s*([0-9.]+)px/g)) if (Number(m[1]) < 11) smallInline.push(`${rel}: ${m[0]}`);
  }
  if (small.length || smallInline.length) logFail(`6.a font-size abaixo de 11px: ${small.length} no CSS; ${smallInline.slice(0, 5).join(', ')}`);
  else logPass('6.a Nenhum font-size abaixo de 11px (CSS, index.html e renderer)');

  // 6.b blur só em containers de nível superior (limite de regras com backdrop-filter)
  const BLUR_LIMIT = 8;
  const blurRules = (cssNoComments.match(/(^|[;{\s])backdrop-filter\s*:/g) || []).length;
  if (blurRules > BLUR_LIMIT) logFail(`6.b ${blurRules} regras com backdrop-filter (limite ${BLUR_LIMIT}); blur só em sidebar, modais e toast`);
  else logPass(`6.b ${blurRules} regras com backdrop-filter (limite ${BLUR_LIMIT})`);

  // 6.c prefers-reduced-motion e :focus-visible presentes
  if (!/@media\s*\(prefers-reduced-motion:\s*reduce\)/.test(cssNoComments)) logFail('6.c Falta @media (prefers-reduced-motion: reduce) no style.css');
  else if (!/:focus-visible/.test(cssNoComments) || !/\.nav-tab:focus-visible/.test(cssNoComments)) logFail('6.c Falta :focus-visible (geral e nas abas) no style.css');
  else logPass('6.c prefers-reduced-motion e :focus-visible presentes');

  // 6.d rgba() soltos: só no :root e no gradiente de fundo do body (o resto usa tokens)
  const RGBA_LIMIT = 30;
  const rgbaCount = (cssNoComments.match(/rgba\(/g) || []).length;
  if (rgbaCount > RGBA_LIMIT) logFail(`6.d ${rgbaCount} rgba() soltos no style.css (limite ${RGBA_LIMIT}); use as variáveis do :root`);
  else logPass(`6.d ${rgbaCount} rgba() no style.css (limite ${RGBA_LIMIT})`);

  // 6.e Modais escondidos com inert + aria-hidden; perfis de serviço como radiogroup focável
  const dialogs = [...html.matchAll(/<div[^>]*role="dialog"[^>]*>/g)].map((m) => m[0]);
  const badDialogs = dialogs.filter((d) => / hidden"/.test(d) && !(/\sinert[\s>]/.test(d) && /aria-hidden="true"/.test(d)));
  if (!dialogs.length || badDialogs.length) logFail(`6.e Modal escondido sem inert + aria-hidden: ${badDialogs.length}`);
  else if (!/role="radiogroup"/.test(html) || /\.profile-radio-input\s*\{[^}]*display:\s*none/.test(cssNoComments)) logFail('6.e Perfis de serviço precisam de role="radiogroup" e rádio focável (sem display:none)');
  else logPass(`6.e ${dialogs.length} modais escondidos com inert + aria-hidden; perfis em radiogroup focável`);

  // 6.f Ícones usados existem na fonte enxuta (src/assets/fonts/material-symbols-icons.txt)
  const iconList = new Set(read('src/assets/fonts/material-symbols-icons.txt').split(/\r?\n/).filter(Boolean));
  const missing = new Set();
  for (const rel of ['src/index.html'].concat(listRendererFiles())) {
    for (const m of read(rel).matchAll(/material-symbols-outlined[^"]*"[^>]*>\s*([a-z0-9_]+)\s*</g)) if (!iconList.has(m[1])) missing.add(m[1]);
  }
  if (!iconList.size) logFail('6.f Lista de ícones da fonte enxuta ausente (src/assets/fonts/material-symbols-icons.txt)');
  else if (missing.size) logFail(`6.f Ícones fora da fonte enxuta (regere a fonte): ${[...missing].join(', ')}`);
  else logPass(`6.f Todos os ícones usados estão na fonte enxuta (${iconList.size} nomes)`);
}
function main() {
  console.log('Iniciando Validador Automatizado de QA — CheckUP Windows...');
  validateJavaScriptSyntax();
  validatePowerShellAst();
  validateSecurityAndGovernanceInvariants();
  validateWave1Invariants();
  validateWave2Invariants();
  validateWave3Invariants();

  if (hasFailed) {
    console.error('\n[QA VALIDATION FAILED] Um ou mais testes de qualidade falharam.');
    process.exit(1);
  } else {
    console.log('\n[QA VALIDATION PASSED] Todos os testes sintáticos, AST e invariantes passaram com sucesso!');
    process.exit(0);
  }
}

main();
