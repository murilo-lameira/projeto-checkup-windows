# 🧠 Memory & Architecture - Projeto CheckUP Windows (v1.4.0)

Este arquivo serve como fonte da verdade das regras, arquitetura, design system e limites da stack tecnológica do projeto.
> **Estado de versão:** `package.json` está em **v1.3.0**. A release **v1.4.0 está em preparação** (Onda 1 de segurança). O bump é decisão do dono.

## 1. Visão Geral do Produto & Governança do Squad (6 Agentes)
O **CheckUP Windows** é um utilitário desktop de diagnóstico, telemetria em tempo real (~0% CPU) e otimização profunda focado em dar ao usuário a sensação de "PC recém-formatado e seguro".
- **Squad Oficial (6 Agentes):** `checkup_dev` (Backend/PowerShell), `checkup_ui_ux` (Design System Stitch/Frontend), `checkup_qa` (Testes/Casos de Borda), `checkup_reviewer` (Segurança/Auditoria), `checkup_doc` (Cofre Obsidian & Regra das 200 Linhas) e `checkup_rea` (Engenharia Reversa REA & Algoritmos Nativos).

## 2. Stack Tecnológica & Regra Zero Third-Party .exe
- **Frontend:** HTML5, CSS3, JavaScript puro + **ApexCharts** empacotado localmente (`src/assets/vendor/apexcharts.min.js`, 100% Offline-First).
- **Backend / Wrapper:** Node.js + Electron (`main.js`). Versões: Electron `^44.11.6`, electron-builder `^26.18.0`.
- **IPC atual (fato, não alvo):** `main.js` cria a janela com `nodeIntegration: true` e `contextIsolation: false`. O renderer (`src/renderer.js`) chama `child_process` diretamente. `src/preload.js` expõe apenas `checkupBridge` com 2 canais (`getFileIcon` → `get-file-icon`, `relaunchAsAdmin` → `relaunch-as-admin`), e o renderer usa `window.checkupBridge` pelo fallback. **Não existe `checkupAPI` nem whitelist de canais por rotina.** A migração para `contextIsolation: true` + `sandbox` com IPC por rotina está pendente (ver `backlog.md`, item a).
- **Core Lógico (`core/`):** 100% dependente de comandos nativos do **Windows PowerShell**, WMI/CIM (`Get-CimInstance`), P/Invoke Win32 (`ntdll.dll`, `psapi.dll`, `kernel32.dll!SetProcessInformation`), COM (`Shell.Application`, `Microsoft.Update.Session`) e Registro do Windows. **Sem DLLs de terceiros:** `core/lib/` foi removida na Onda 1.
- **Limitação Crítica:** **Zero Executáveis de Terceiros** (`.exe` externos proibidos). Toda automação apoia-se em ferramentas legítimas do Windows (`DISM`, `sfc`, `ipconfig`, `netsh`, `winget`, `powercfg`, `defrag`, `Optimize-Volume`, `rstrui.exe`).

## 3. Execução Segura de PowerShell, EcoQoS Real & Rollback Transacional
- **Blindagem contra `cmd.exe`:** Chamadas dinâmicas usam `runPowerShellEncoded` com Base64 UTF-16LE (`-EncodedCommand`) ou scripts `.ps1` parametrizados.
- **Despachante Granular (`core/ExecutarRotina.ps1`) + Pre-Validação UAC (`Test-CheckupAdminPrivilege`):**
  Suporta as **16 rotinas individuais** da aba Otimização (`dns`, `temp`, `trim`, `sfc`, `dism`, `winget`, `wupdate`, `winsxs`, `browserclean`, `explorerclean`, `thumbclean`, `regclean`, `duplicates`, `cloudclean`, `driveraudit`, `processfreeze`) + rotinas auxiliares (`recyclebin`, `battery`, `profile`, `restore`, `restorereg`, `shield`). Tabela completa em `Check Up/Catálogo de Rotinas.md`.
  - **EcoQoS Win11 & RAM Trimming (`processfreeze`):** `kernel32.dll!SetProcessInformation` com `ProcessPowerThrottling`, medição de delta de WorkingSet (via `psapi!EmptyWorkingSet`) e bloco `finally` com `$p.Dispose()`.
  - **Rollback de Registro (`restorereg`):** backup `reg export` obrigatório em `%ProgramData%\CheckUP\Backups\Registry` (manifesto v3 com SHA-256) antes de qualquer remoção. Backups antigos em `%LOCALAPPDATA%` não são mais restaurados.

## 4. Design System Obsidian Telemetry (Google Stitch) & Grid 6 Colunas
- **Estética:** Dark Glassmorphism (`--bg-obsidian: #0c0e14`, `--surface-card: rgba(19, 23, 34, 0.72)`, `backdrop-filter: blur(16px)`), iluminação atmosférica *Stitch Ambient Glow* e acentos em Cobre (`--copper-primary: #cf663f`), Esmeralda (`#10b981`) e Ciano (`#06b6d4`).
- **Tipografia Tríade:** `Space Grotesk` (números hero e scores), `Geist` (interface) e `JetBrains Mono` (telemetria). Hoje carregadas do Google Fonts, o que conflita com o offline-first (ver backlog, item e).
- **Feedback Visual & Contrato JSON:** Badges de economia real (MB disco / MB RAM), selos de privilégio UAC e **selos de risco** (Seguro / Atenção / Irreversível) com confirmação antes de rotinas destrutivas.

## 5. Resiliência Operacional & Ciclo de Vida
- **Zero Broken State & Auto-Elevação UAC:** Detecção de integridade e relançamento administrativo transparente (`relaunch-as-admin`).
- **Blindagem Contra Auto-Deleção Portátil:** Toda limpeza em `%TEMP%` aplica obrigatoriamente `-Exclude "*checkup*"`. Não segue junctions; checa a cadeia inteira de ancestrais.
- **Governança Git (`.gitattributes`):** Fins de linha `lf` para `.md`, UTF-8 **sem** BOM. **Exceção:** `core/*.ps1` usa UTF-8 **com BOM** e CRLF, porque o Windows PowerShell 5.1 lê arquivo sem BOM como ANSI. Não "corrija" esses arquivos para LF sem BOM.

## 6. Governança Documental & Regra das 200 Linhas
- Nenhum arquivo `.md` do repositório pode ultrapassar **200 linhas** (meta segura `<= 175` linhas).
- Sincronização obrigatória com o cofre `Check Up/` e `backlog.md`.
- Execução mandatória de `npm run validate` (`scripts/validate-qa.js`, seções 1 a 4).

## 7. Onda 1 de Segurança: princípio de elevação e decisões travadas
Aprovada pelo dono. Estas regras valem para qualquer código novo.

**Princípio:** processo elevado não lê nem escreve em pasta controlada pelo usuário. Limpeza de perfil roda sem elevação.
- **Sem elevação (exit 6 se o app estiver elevado, `requiresNoAdmin`):** `temp -Modo user`, `browserclean`, `explorerclean`, `thumbclean`, `cloudclean`, `duplicates`, `battery`, `recyclebin`. Também sem elevação: `driveraudit`, `winget`, `processfreeze`, `regclean` (scan) e `restore -Modo abrir` (o `rstrui.exe` pede o próprio UAC).
- **Com elevação:** `sfc`, `dism`, `winsxs`, `wupdate`, `trim`, `shield`, `dns`, `profile`, `restore`, `restorereg`, `regclean -Modo apply` e `temp -Modo system`.
- **Códigos de saída:** 5 = falta de admin; 6 = rotina de perfil com app elevado; 41 = pasta de status protegida recusada (`checkup.ps1`); 2 = parâmetros ou itens recusados.

**Contrato de status (elevado):**
- O renderer (não elevado) sorteia o nome `checkup-<32 hex>` e passa **só o nome** e o SID do usuário. Nunca passa caminho.
- O próprio processo elevado cria `%SystemRoot%\Temp\<nome>` via `core/PastaStatusElevada.ps1` (`New-CheckupElevatedStatusDir`). Recusa se já existir, se for reparse point ou se dono/conteúdo não for o esperado.
- ACL: SYSTEM e Administradores com controle total; SID do usuário só leitura; dono Administradores. A pasta é apagada pelo próprio elevado no fim.

**Itens de registro (apply):**
- Só HKLM. A prévia é gerada pelo scan; o apply recebe só os itens aprovados, por `-ItemsB64` ou `-ItemsFile` + `-ItemsSha256` (obrigatório para processo elevado).
- Backup `reg export` obrigatório em `%ProgramData%\CheckUP\Backups\Registry`. `restorereg` só lê essa pasta, com whitelist e cabeçalhos conferidos.

**Agendamento:** script em `%ProgramData%\CheckUP` criado com `New-CheckupSecureDirectory`; tarefa `CheckUP_Windows_Mensal` com caminhos absolutos. Nunca tarefa SYSTEM apontando para pasta gravável pelo usuário. `.bat` (`CriarTarefa.bat`, `ExecutarCheckup.bat`, `Ferramenta_Reparo.bat`) e `Instalar_Rotina.ps1` estão desativados.

**Proibições (validadas por `npm run validate`, seção 4):**
- `Remove-Item -Recurse` em scripts gerados (PS 5.1 segue junctions).
- `cmd /c` junto com `-Verb RunAs`.
- `icacls /T`.
- `.bat` previsível em `%TEMP%` seguido de RunAs.
- DLLs em `core/` ou pasta `core/lib`.

**Empacotamento:** `extraResources` = só `core/**`. `relatorios/**` saiu do pacote.

**Pendente (não é regra de hoje, é dívida registrada):** `nodeIntegration: true` continua. A migração para `contextIsolation` fica para uma onda própria (ver `backlog.md`).
