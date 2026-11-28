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

// 1. Validação de Sintaxe JavaScript (node --check)
function validateJavaScriptSyntax() {
  logStep('1. Sintaxe JavaScript (node --check)');
  const jsFiles = ['main.js', 'src/renderer.js', 'scripts/pixel_agents_bridge.js'];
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
  // 3.1.1 src/renderer.js
  const rendererPath = path.join(projectRoot, 'src', 'renderer.js');
  if (!fs.existsSync(rendererPath)) {
    logFail('src/renderer.js não encontrado para verificação de invariantes.');
  } else {
    const rendererContent = fs.readFileSync(rendererPath, 'utf8');
    const lines = rendererContent.split(/\r?\n/);

    const tempCleanupLines = [];
    const unprotectedLines = [];

    lines.forEach((line, idx) => {
      const hasEnvTemp = /\$env:TEMP/i.test(line);
      const isCleanupOrEnum = /\b(Remove-Item|Get-ChildItem)\b/i.test(line);
      if (hasEnvTemp && isCleanupOrEnum) {
        tempCleanupLines.push(idx + 1);
        const hasExcludeCheckup = /-Exclude\s+\\?["']\*checkup\*\\?["']/i.test(line);
        if (!hasExcludeCheckup) {
          unprotectedLines.push(idx + 1);
        }
      }
    });

    if (tempCleanupLines.length === 0) {
      logFail('Nenhuma referência de limpeza de $env:TEMP encontrada em src/renderer.js.');
    } else if (unprotectedLines.length > 0) {
      logFail(
        `Limpeza(s) de $env:TEMP sem proteção -Exclude "*checkup*" em src/renderer.js nas linhas: ${unprotectedLines.join(', ')}`
      );
    } else {
      logPass(
        `Proteção -Exclude "*checkup*" verificada em todas as ${tempCleanupLines.length} ocorrências de $env:TEMP em src/renderer.js (linhas ${tempCleanupLines.join(', ')})`
      );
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
  const sysFiles = ['src/renderer.js', 'main.js']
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
  for (const rel of ['src/renderer.js', 'main.js']) {
    const content = readIf(path.join(projectRoot, rel));
    if (content === null) continue;
    content.split(/\r?\n/).forEach((line, idx) => {
      if (/checkup_run_|RunMaintenanceTask\.bat/i.test(line)) {
        logFail(`Launcher .bat previsível em TEMP (${rel}:${idx + 1}): ${line.trim()}`);
        batViolations++;
      }
    });
  }
  if (batViolations === 0) logPass('Nenhum launcher .bat em %TEMP% (checkup_run_ / RunMaintenanceTask.bat) em renderer.js/main.js');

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

  // 4.g/4.h/4.i Heurísticas de segurança em src/renderer.js (scripts PowerShell gerados)
  const rend = readIf(path.join(projectRoot, 'src', 'renderer.js'));
  if (rend === null) {
    logFail('src/renderer.js não encontrado para heurísticas 4.g/4.h/4.i');
  } else {
    const rl = rend.split(/\r?\n/);
    // Exceções justificadas: { numeroDaLinha: 'motivo' } (vazio = nenhuma exceção)
    const RECURSE_ALLOW = {};
    const isComment = (l) => /^\s*(\/\/|#|\*|\/\*)/.test(l);
    const g = [];
    const h = [];
    const iv = [];
    rl.forEach((line, idx) => {
      if (isComment(line)) return;
      const n = idx + 1;
      // (g) Remove-Item + -Recurse na mesma linha ou em até 2 linhas de continuação (crase)
      if (/\bRemove-Item\b/i.test(line)) {
        let span = line;
        for (let k = 0; k < 2 && /`\s*$/.test(rl[idx + k] || ''); k++) span += ' ' + (rl[idx + k + 1] || '');
        if (/-Recurse\b/i.test(span) && !RECURSE_ALLOW[n]) g.push(n);
      }
      // (h) cmd.exe /c junto com -Verb RunAs na mesma linha
      if (/\bcmd(\.exe)?\s+\/c\b/i.test(line) && /-Verb\s+RunAs/i.test(line)) h.push(n);
      // (i) icacls com /T
      if (/\bicacls\b/i.test(line) && /(^|\s)\/T\b/.test(line)) iv.push(n);
    });
    if (g.length) logFail(`Remove-Item com -Recurse em script gerado de src/renderer.js nas linhas: ${g.join(', ')} (PS 5.1 segue junctions)`);
    else logPass('4.g Nenhum Remove-Item -Recurse (fora de comentários) em src/renderer.js');
    if (h.length) logFail(`cmd.exe /c junto com -Verb RunAs em src/renderer.js nas linhas: ${h.join(', ')}`);
    else logPass('4.h Nenhum "cmd.exe /c" junto com "-Verb RunAs" na mesma linha em src/renderer.js');
    if (iv.length) logFail(`icacls com /T em src/renderer.js nas linhas: ${iv.join(', ')}`);
    else logPass('4.i Nenhum icacls com /T em src/renderer.js');
  }
}

function main() {
  console.log('Iniciando Validador Automatizado de QA — CheckUP Windows...');
  validateJavaScriptSyntax();
  validatePowerShellAst();
  validateSecurityAndGovernanceInvariants();
  validateWave1Invariants();

  if (hasFailed) {
    console.error('\n[QA VALIDATION FAILED] Um ou mais testes de qualidade falharam.');
    process.exit(1);
  } else {
    console.log('\n[QA VALIDATION PASSED] Todos os testes sintáticos, AST e invariantes passaram com sucesso!');
    process.exit(0);
  }
}

main();
