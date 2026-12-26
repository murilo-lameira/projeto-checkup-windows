# 🧠 Memory & Architecture - Projeto CheckUP Windows (v1.4.0)

Este arquivo serve como fonte da verdade das regras, arquitetura, design system e limites da stack tecnológica do projeto.
> **Estado de versão:** `package.json` e a release **v1.4.0** estão fechados. A 1.4.0 entrega a Onda 1 (segurança de elevação), as Ondas 2 e 3 (status honestos, desempenho, design system e acessibilidade), o Lote 1 do core e as correções da revisão. As pendências residuais estão em `backlog.md`.

## 1. Visão Geral do Produto & Governança do Squad (6 Agentes)
O **CheckUP Windows** é um utilitário desktop de diagnóstico, telemetria em tempo real (~0% CPU) e otimização profunda focado em dar ao usuário a sensação de "PC recém-formatado e seguro".
- **Squad Oficial (6 Agentes):** `checkup_dev` (Backend/PowerShell), `checkup_ui_ux` (Design System/Frontend), `checkup_qa` (Testes/Casos de Borda), `checkup_reviewer` (Segurança/Auditoria), `checkup_doc` (Cofre Obsidian & Regra das 200 Linhas) e `checkup_rea` (Engenharia Reversa REA & Algoritmos Nativos).

## 2. Arquitetura Atual (fato, v1.4.0)
- **Janela (`main.js`):** `BrowserWindow` com `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true` e `webviewTag: false`. Tamanho inicial 1100x700; mínimo **760x560**. Navegação restrita à URL do `index.html` (`will-navigate` e `will-redirect`); `setWindowOpenHandler` nega popups.
- **Preload (`src/preload.js`):** expõe **só** `window.checkupAPI` (objeto congelado com 34 funções: 33 canais `invoke` fixos e `onTelemetry` para push). Não existe mais `checkupBridge`. O renderer não acessa Node nem `child_process`.
- **Processo principal (`src/main/`):**
  - `ps.js`: chamadas a `powershell.exe` por caminho absoluto, com `-EncodedCommand`.
  - `routines.js`: jobs, lote, cancelamento e reserva de `jobId`.
  - `operations.js`, `elevatedOps.js`, `programs.js`: operações de perfil, elevadas e de programas.
  - `snapshot.js`: um único PowerShell de prefetch, com cache por TTL.
  - `telemetry.js`: PowerShell persistente, pausado com a janela oculta ou minimizada.
  - `audit.js`: auditoria em JSONL em `%LOCALAPPDATA%\CheckUP\auditoria.jsonl`.
  - `ipc.js`: checagem do remetente, validação estrita de argumentos e reserva síncrona do `jobId`.
  - `coreTrust.js`: cadeia de confiança do core (ver abaixo).
- **Renderer (`src/renderer/*.js`):** `antivirus`, `boot`, `core`, `acessibilidade`, `dashboard-dados`, `dashboard-telemetria`, `dialogos`, `historico`, `manutencao`, `perfis-bateria-agendamento`, `processos-otimizacao`, `programas-relatorio` e `rotinas`. O antigo `src/renderer.js` foi removido.
- **Core (`core/`):** PowerShell nativo (`Get-CimInstance`, P/Invoke Win32 em `ntdll.dll`, `psapi.dll` e `kernel32.dll!SetProcessInformation`, COM `Shell.Application` e `Microsoft.Update.Session`, Registro do Windows). **Sem DLLs de terceiros:** `core/lib/` foi removida na Onda 1.
- **Fontes e ícones locais (offline-first):** Space Grotesk, Geist e JetBrains Mono via `@fontsource` em `src/assets/fonts/`. Material Symbols em subset de ~18 KB, gerado por `npm run icons:subset` (`scripts/icons/subset-icons.py`). Sem Google Fonts. CSP sem domínios externos e sem `file:`.
- **Cadeia de confiança do core:** `scripts/gen-core-manifest.js` (`npm run manifest:core`, roda no build) grava o SHA-256 dos `.ps1` em `src/main/core-manifest.json` (gitignored, dentro do asar). Antes de uma rotina elevada, o main confere o core em disco e leva os hashes no `-EncodedCommand` aprovado no UAC. O bootstrap elevado cria `%ProgramData%\CheckUP\core`, copia e confere (exit 42 = core adulterado; exit 43 = pasta recusada) antes do dot-source.
- **Limitação Crítica:** **Zero Executáveis de Terceiros.** Toda automação usa ferramentas do Windows (`DISM`, `sfc`, `ipconfig`, `netsh`, `winget`, `powercfg`, `defrag`, `Optimize-Volume`, `rstrui.exe`). **Única exceção, aprovada pelo dono (dez/2026):** o motor ClamAV, instalado pelo `winget` (`Cisco.ClamAV`) quando o usuário pede. Não vai no pacote. Qualquer outro `.exe` continua proibido.

## 3. Execução Segura de PowerShell, EcoQoS & Rollback
- **Blindagem contra `cmd.exe`:** chamadas dinâmicas usam `runPowerShellEncoded` (Base64 UTF-16LE, `-EncodedCommand`) ou scripts `.ps1` parametrizados.
- **Despachante (`core/ExecutarRotina.ps1`) + pré-validação UAC (`Test-CheckupAdminPrivilege`):** cobre as **16 rotinas** da aba Otimização (`dns`, `temp`, `trim`, `sfc`, `dism`, `winget`, `wupdate`, `winsxs`, `browserclean`, `explorerclean`, `thumbclean`, `regclean`, `duplicates`, `cloudclean`, `driveraudit`, `processfreeze`), as auxiliares (`recyclebin`, `battery`, `profile`, `restore`, `restorereg`, `shield`, `antivirus`, `analise`, `clamav`) e o modo `lote`. Tabela completa em `Check Up/Catálogo de Rotinas.md`.
- **Lote (`-Rotina lote`):** várias rotinas em um processo, com um único UAC, progresso real (`percent`) e `item_i.json` por rotina. Cancelamento por sentinela `cancel\cancel.flag` e pelo `jobId`; exit 8 = cancelado.
- **`dns -Modo flush`:** limpa só o cache DNS, sem admin. O reset de Winsock e TCP/IP exige admin.
- **Antivírus (`antivirus`, em desenvolvimento para a 1.5.0):** comanda só o Microsoft Defender (módulo `Defender` por caminho absoluto e `MpCmdRun.exe`). Modos `rapida`, `completa`, `offline`, `atualizar`, `remover` e `ameacas`, todos com UAC.
  - A aba só diz "sem ameaças" quando o Defender confirma. Nunca desliga a proteção nem cria exceções.
  - **Pontos de atenção** (sem UAC, `snapshot.js`): ameaças com ação 6 (`Permitir`), desligamentos do tempo real (eventos 5001/5000, até 180 dias) e falta de verificação completa. Exclusões só no modo `ameacas`. Leitura que falha aparece como "não foi possível ler", nunca como zero.
  - Cancelar: a própria rotina lê a sentinela e chama `MpCmdRun -Scan -Cancel`; o pai do lote não a mata.
  - `offline` reinicia o PC na hora: exige confirmação, roda sozinha (nunca em lote com outras) e é recusada, também quando a checagem falha, com Defender passivo, ARM, WinRE desligado ou BitLocker ativo.
- **Análise própria (`analise`, `core/AnaliseAmeacas.ps1`):** sinais suspeitos em processos, inicialização, tarefas, serviços, rede e arquivos. Só leitura, sem elevação, sem depender do antivírus. Área que falha é avisada; nunca afirma que o PC está limpo. Não reabre arquivos que o Defender já detectou.
- **ClamAV (`clamav`, `core/VerificacaoClamAv.ps1`):** segundo antivírus, sob demanda. Modos `instalar`, `atualizar`, `rapida` e `completa`, sem elevação (o instalador pede o próprio UAC).
  - Só abre `%ProgramFiles%\ClamAV\*.exe` com assinatura Authenticode válida. Base e temporários em `%LOCALAPPDATA%\CheckUP\clamav`; a base com mais de 24 h é renovada antes da verificação.
  - Nunca apaga nem move arquivo. OneDrive fica de fora (ler baixaria da nuvem). Arquivo não lido ou grande demais é contado e o resultado vira `partial`.
  - Cancelar: a própria rotina encerra o `clamscan` que abriu e limpa a pasta temporária.
- **Registro (HKLM e HKCU):**
  - `regclean` faz scan por padrão, mostra prévia e aplica só os itens aprovados.
  - `-Modo apply` (HKLM, elevado) grava backup `reg export` em `%ProgramData%\CheckUP\Backups\Registry` (manifesto v3 com SHA-256).
  - `-Modo applyuser` (HKCU, **sem** elevação) grava backup em `%LOCALAPPDATA%\CheckUP\Backups\RegistryUser`.
  - `restorereg` lê só essas pastas, com whitelist e cabeçalhos conferidos. `restorereg -Modo user` restaura o HKCU sem elevação.
- **Duplicados:** scan, aprovação na prévia e envio à Lixeira. Só varre `%USERPROFILE%\Downloads`. Recebe `-ItemsFile` + `-ItemsSha256`.
- **Economia:** medida pelo espaço livre antes e depois. TRIM roda no volume do sistema. O benchmark usa leitura e escrita sem cache (`NO_BUFFERING` e `WRITE_THROUGH`) em `%LOCALAPPDATA%\CheckUP\bench`.
- **EcoQoS & RAM Trimming (`processfreeze`):** `SetProcessInformation` com `ProcessPowerThrottling`, medição de delta de WorkingSet (`psapi!EmptyWorkingSet`) e `$p.Dispose()` no bloco `finally`.

## 4. Design System Obsidian Telemetry & Grid 6 Colunas
- **Estética:** Dark Glassmorphism. Cor de vidro canônica: `--surface-card: rgba(19, 23, 34, 0.72)` com `backdrop-filter: blur(16px)` nos cards (a Otimização usa blur 2px por desempenho). Base `--bg-obsidian: #0c0e14`.
- **Divergência resolvida (dez/2026):** `AGENTS.md` citava `rgba(24, 24, 27, 0.82)`, que não existe no CSS; agora cita `rgba(19, 23, 34, 0.72)` (`--surface-card`).
- **Tokens em `:root`:** os `rgba` soltos caíram de 359 para 23. Paleta única: ciano, esmeralda `#10b981`, cobre `#cf663f`, âmbar `#fbbf24`, vermelho `#f87171`.
- **Texto secundário:** `--text-subtle: #8f8e96` (5,0:1 sobre o fundo), substituindo `#71717a` (3,7:1).
- **Tipografia tríade local:** `Space Grotesk` (números hero e scores), `Geist` (interface) e `JetBrains Mono` (telemetria). Fonte mínima de 11 px; texto de leitura em 12 px.
- **Acessibilidade:** `:focus-visible`; abas e perfis como `radiogroup` com teclado; modais com focus trap, Esc e `inert`; `prefers-reduced-motion`.
- **Layout:** grid de 6 colunas. Abaixo de 1080 px a sidebar vira um trilho de 76 px.
- **Gráficos:** ApexCharts atualizado por `updateSeries` (`ckUpsertChart`), sem recriar o gráfico a cada ciclo.
- **Selos de risco:** Seguro / Atenção / Irreversível, definidos em `ROUTINE_RISK` (`src/renderer/rotinas.js`). `profile`, `restore` e `shield` agora têm selo e confirmação.

## 5. Resiliência Operacional & Ciclo de Vida
- **Instância única:** `app.requestSingleInstanceLock()`. Log em `%USERPROFILE%\checkup_app.log` **só** quando o app não está elevado. Elevado, o log fica em memória.
- **Auto-elevação:** `relaunch-as-admin` é recusado na versão portátil; o caminho é o instalador.
- **Blindagem contra auto-deleção portátil:** toda limpeza em `%TEMP%` aplica `-Exclude "*checkup*"`. Não segue junctions e checa a cadeia inteira de ancestrais.
- **Governança Git (`.gitattributes`):** `.md` com LF e UTF-8 **sem** BOM. **Exceção:** `core/*.ps1` usa UTF-8 **com BOM** e CRLF, porque o Windows PowerShell 5.1 lê arquivo sem BOM como ANSI. Não "corrija" esses arquivos.

## 6. Governança Documental, Testes & Build
- Nenhum `.md` do repositório pode ultrapassar **200 linhas** (meta `<= 175`). Notas longas são divididas em `<Nota> - Parte 2.md` com links bidirecionais.
- Sincronização obrigatória com o cofre `Check Up/` e com `backlog.md`.
- **Testes:** `npm run validate` (`scripts/validate-qa.js`, seções 1 a 4), `npm run test:core` (`scripts/test-core-contracts.ps1`), `npm run test:main` (`scripts/test-main-contracts.js`), `npm run test:antivirus` (`scripts/test-antivirus.ps1`, Defender simulado), `npm run test:analise` (`scripts/test-analise.ps1`), `npm run test:clamav` (`scripts/test-clamav.ps1`), `scripts/test-static-coherence.js` e `scripts/smoke-electron.js` (janela invisível, com `-TimeoutSec`).
- **Build:** `win.target` = `nsis` (perMachine, sem escolher pasta; `CheckUP Windows Setup 1.4.0.exe`) e `portable` (`CheckUP Windows 1.4.0.exe`). `build.files` em whitelist (`main.js`, `package.json`, `src/**`). `extraResources` = só `core/`, com filtro que exclui `.bat`, `.cmd` e `Instalar_Rotina.ps1`.
- **Fuses:** `runAsNode` off, `enableNodeCliInspectArguments` off, `enableNodeOptionsEnvironmentVariable` off, integridade do asar e `onlyLoadAppFromAsar` on.
- **`npm run verify:package`** reprova o asar que tiver dados pessoais, arquivos internos ou fuses errados.
- **Aviso de redistribuição:** os `.exe` 1.2.x e 1.3.0 empacotavam `historico/historico_checkup.json` (nome do PC, uso de CPU e RAM), o cofre `Check Up/`, `.agents/` e `.vscode/`. **Não redistribuir** esses executáveis.

## 7. Decisões travadas (Onda 1 e correções da revisão)
Aprovadas pelo dono. Valem para qualquer código novo.

**Princípio:** processo elevado não lê nem grava em pasta controlada pelo usuário. Limpeza de perfil roda sem elevação.
- **Sem elevação (exit 6 se o app estiver elevado, `requiresNoAdmin`):** `temp -Modo user`, `browserclean`, `explorerclean`, `thumbclean`, `cloudclean`, `duplicates`, `battery`, `recyclebin`, `dns -Modo flush`, `driveraudit`, `winget`, `processfreeze`, `analise`, `clamav`, `regclean` (scan e `applyuser`), `restorereg -Modo user` e `restore -Modo abrir` (o `rstrui.exe` pede o próprio UAC).
- **Com elevação:** `sfc`, `dism`, `winsxs`, `wupdate`, `trim`, `shield`, `dns` (reset), `profile`, `restore` (criar), `restorereg` (HKLM), `regclean -Modo apply`, `temp -Modo system` e `antivirus` (todos os modos).
- **Códigos de saída:** 0 = ok ou parcial; 1 = erro; 2 = parâmetros ou itens recusados; 5 = falta de admin; 6 = rotina de perfil com app elevado; 8 = cancelado; 41 = pasta de status recusada; 42 = core adulterado; 43 = pasta protegida recusada; 1223 = UAC cancelado.

**Contrato de status (elevado):**
- O renderer (não elevado) sorteia `checkup-<32 hex>` e passa **só o nome** e o SID. Nunca passa caminho.
- O elevado cria `%SystemRoot%\Temp\<nome>` (`core/PastaStatusElevada.ps1`). Recusa se já existir, se for reparse point ou se dono e conteúdo não forem os esperados.
- `-StatusReaderSid` aceita só `S-1-5-21-*` de perfil local; qualquer outro valor recebe exit 41 e nada é criado.
- Se a checagem pós-criação falhar, a pasta vazia é apagada no `catch`.
- ACL: SYSTEM e Administradores com controle total; SID do usuário só leitura; dono Administradores. A pasta é apagada pelo próprio elevado no fim.

**Itens de registro (apply):** só HKLM. A prévia vem do scan; o apply recebe só os itens aprovados, por `-ItemsB64` ou `-ItemsFile` + `-ItemsSha256` (obrigatório para processo elevado). Hash divergente = exit 2.

**Agendamento:** script em `%ProgramData%\CheckUP` criado com `New-CheckupSecureDirectory`; tarefa `CheckUP_Windows_Mensal` com caminhos absolutos. Nunca tarefa SYSTEM apontando para pasta gravável pelo usuário. Tarefas antigas (`ProjetoCheckUP_Automatico`) devem ser removidas; a UI avisa. `.bat` (`CriarTarefa.bat`, `ExecutarCheckup.bat`, `Ferramenta_Reparo.bat`) e `Instalar_Rotina.ps1` estão desativados.

**Com app elevado (correções da revisão):**
- Não grava nem abre nada no perfil. Relatório e relatório de bateria são recusados com "Abra o CheckUP sem administrador para usar esta função."
- Diagnóstico, agendamento, auditoria e log ficam só em memória.
- Desinstalação de entrada HKCU é bloqueada.
- "Relançar como Administrador" fica desativado no portátil.
- Encerrar processo confere nome, hora de criação e PPL pelo mesmo handle. Há denylist com Defender e antivírus comuns.
- Relatório exportado é salvo em `%USERPROFILE%\checkup_relatorios`.

**Proibições (validadas por `npm run validate`, seção 4):**
- `Remove-Item -Recurse` em scripts gerados (PS 5.1 segue junctions).
- `cmd /c` junto com `-Verb RunAs`.
- `icacls /T`.
- `.bat` previsível em `%TEMP%` seguido de RunAs.
- DLLs em `core/` ou em `core/lib`.

**Resolvido na 1.4.0:** o renderer não tem mais `nodeIntegration` nem `child_process`; a migração para `contextIsolation` + `sandbox` com IPC por rotina foi concluída. As dívidas vivas estão em `backlog.md`.
