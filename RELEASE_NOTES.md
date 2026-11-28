# 🛡️ CheckUP Windows 1.4.0 (em preparação) - Onda 1 de Segurança

> **Status:** em preparação. A versão `package.json` segue em 1.3.0 até o bump aprovado pelo dono.

## 🌟 Destaques da Onda 1
Esta onda fecha os riscos de segurança mais altos da revisão. O CheckUP deixa de mexer em pastas do usuário com privilégio de Administrador e passa a pedir confirmação antes de qualquer ação irreversível.

### 🔐 Segurança e elevação
- **Limpeza de perfil sem Administrador:** temporários do usuário, caches de navegadores, Explorer, miniaturas, nuvem, duplicados, bateria e lixeira rodam sem UAC. Se o app estiver aberto como Administrador, esses botões ficam desativados.
- **Pasta de status protegida:** rotinas elevadas gravam o status em uma pasta criada por elas mesmas, só com acesso de Administradores, SYSTEM e leitura do seu usuário. A pasta é apagada no fim.
- **Agendamento seguro:** a tarefa mensal fica em `C:\ProgramData\CheckUP`, com caminhos absolutos. Os atalhos `.bat` antigos foram desativados.
- **Dependências removidas:** a pasta `core/lib` com 28 DLLs de terceiros saiu do projeto. O pacote também não inclui mais a pasta de relatórios.
- **Navegação restrita e CSP:** o app bloqueia navegação para sites externos e aplica uma Política de Conteúdo (CSP).

### 🧹 Limpeza e registro
- **Limpador de registro com prévia:** a varredura é só leitura. Você aprova os itens na prévia, e somente eles são removidos. Só atua em HKLM.
- **Backup obrigatório antes de remover:** o `.reg` é salvo em `C:\ProgramData\CheckUP\Backups\Registry`, com verificação SHA-256. A restauração usa só essa pasta. Backups antigos de `%LOCALAPPDATA%` não são mais restaurados.
- **Limpeza mais segura:** não segue junctions, preserva `*checkup*`, não esvazia a Lixeira nem o Prefetch ao limpar temporários e não apaga o cache do OneDrive nem do Office.
- **DISM sem watchdog** e correções no localizador de duplicados e na auditoria de drivers.

### 🖥️ Interface
- **Selos de risco:** cada rotina mostra **Seguro**, **Atenção** ou **Irreversível**, e as destrutivas pedem confirmação.
- **Diálogos acessíveis** e timeouts por rotina, com aviso de "ainda em execução".
- **Temporários em duas fases:** a parte do usuário roda sem UAC; a do sistema pede UAC.

### ⚙️ Build e qualidade
- **Electron 44.11.6** e **electron-builder 26.18.x**.
- `npm run validate` ganhou invariantes de segurança (seção 4).
- Scripts `core/*.ps1` agora são UTF-8 com BOM e CRLF, necessário para o PowerShell 5.1.

### ⚠️ Atenção ao atualizar
- Se você criou tarefas agendadas antigas do CheckUP, remova ou reagende-as. A nova tarefa é `CheckUP_Windows_Mensal`.
- O `nodeIntegration` continua ativo nesta versão. A migração para isolamento de contexto virá em uma onda própria.

---

# 🚀 CheckUP Windows v1.3.0 - Obsidian Telemetry, 16 Granular Routines & REA Engine

> **Release Date:** 21 de Setembro de 2026  
> **Target OS:** Windows 10 e Windows 11 (64-bit)  
> **Build Target:** Portable (.exe autocontido) & Instalador  
> **Branch:** `feature/stitch-obsidian-telemetry`  

---

## 🌟 Destaques da Versão 1.3.0

A versão **1.3.0** do **CheckUP Windows** consolida a reformulação visual **Obsidian Telemetry** (adaptada do **Google Stitch**), expande a **Central de Otimização para 16 Rotinas Granulares Independentes** através do despachante `core/ExecutarRotina.ps1` e introduz o submódulo avançado **`core/RotinasLimpeza.ps1`** (projetado via Engenharia Reversa REA pelo agente `checkup_rea`). Esta versão também adiciona diagnóstico de bateria, perfis inteligentes de serviços, ponto de restauração One-Click, limpeza de **GPU Shader Cache**, **Delivery Optimization**, **Working Set RAM Trimming** no Modo Eficiência (EcoQoS) e blindagem portátil contra auto-deleção em `%TEMP%`.

---

## ✨ Novas Funcionalidades & Melhorias

### 1. 🧩 16 Opções Individuais de Melhoria, Submódulo REA & Master Card 6 em 1
* **Master Card Hero Panorâmico:** Mantém o acionamento em 1 clique da rotina mestre ("Checkup & Manutenção Geral 6 em 1") no topo da aba Otimização com modal animado, cronômetro e checklist Cobre/Teal.
* **Grid de 16 Funções Granulares Independentes (`core/ExecutarRotina.ps1` + `core/RotinasLimpeza.ps1`):**
  1. 🌐 **Otimização de Rede & DNS (`dns`):** Flush DNS (`ipconfig /flushdns`) e reset de sockets Winsock/TCP via `netsh`.
  2. 🧹 **Limpeza de Temporários (`temp`):** Purga de `%TEMP%` (com filtro `-Exclude "*checkup*"`), `C:\Windows\Temp`, cache de **Delivery Optimization** e **GPU Shader Cache** (DirectX `D3DSCache`, NVIDIA `DXCache`/`GLCache`, AMD `DxCache`).
  3. ⚡ **Otimização TRIM / Defrag (`trim`):** `Optimize-Volume -ReTrim` para SSD/NVMe ou `defrag C: /O` para HDDs.
  4. 🛡️ **Integridade de Arquivos SFC (`sfc`):** Varredura e restauração de arquivos protegidos via `sfc /scannow`.
  5. 🔧 **Reparo de Imagem DISM (`dism`):** Restauração da imagem do Windows (`DISM /RestoreHealth`) com watchdog de 180s.
  6. 📦 **Atualização via Winget (`winget`):** Upgrade silencioso em lote via `winget upgrade --all`.
  7. 🔄 **Reparador do Windows Update (`wupdate`):** Limpeza de `SoftwareDistribution` e reinicialização de `wuauserv`, `cryptSvc` e `bits`.
  8. 🗄️ **Limpeza de Componentes WinSxS (`winsxs`):** `DISM /StartComponentCleanup /ResetBase` e purga de logs WER/CBS.
  9. 🌍 **Caches de Navegadores & Shaders (`browserclean`):** Limpeza de Cache HTTP, Code Cache e **GPU Shader Cache** (`GPUCache`, `GrShaderCache`, `DawnCache`) em Edge, Chrome, Brave, Opera e Firefox.
  10. 📂 **Histórico do Explorer & MRU (`explorerclean`):** Limpeza de `Recent`, Jump Lists (`AutomaticDestinations`) e `RunMRU`.
  11. 🖼️ **Cache de Miniaturas & Ícones (`thumbclean`):** Renovação segura dos bancos `thumbcache_*.db` e `iconcache_*.db`.
  12. 🧬 **Limpador de Registro Órfão (`regclean`):** Auditoria com `Test-Path` e remoção segura de chaves órfãs em `SharedDLLs`, `App Paths`, `MuiCache` e `Uninstall`.
  13. 📑 **Localizador de Duplicados (`duplicates`):** Pipeline em 3 estágios (tamanho exato, pre-hash de 8 KB via `FileStream` e SHA-256).
  14. ☁️ **Limpador de Caches em Nuvem (`cloudclean`):** Higienização de logs `.odl` e caches locais de OneDrive, Google Drive e Dropbox.
  15. 🔌 **Auditoria de Drivers WHQL (`driveraudit`):** Diagnóstico de falhas PnP (`Get-PnpDevice`) e consulta ao catálogo WHQL (`Microsoft.Update.Session`).
  16. 🍃 **Modo Eficiência EcoQoS & RAM Trimming (`processfreeze`):** Aplica `PriorityClass = Idle` (EcoQoS), **Working Set RAM Trimming** (`psapi!EmptyWorkingSet`) e suspensão nativa via `ntdll!NtSuspendProcess`.
* **Subsistemas Adicionais:** Saúde da Bateria (`Win32_Battery` + `powercfg /batteryreport`), Perfis Inteligentes de Serviços (*Gamer*, *Equilibrado*, *Economia*) com backup JSON e Ponto de Restauração One-Click (`Checkpoint-Computer` + `rstrui.exe`).

---

### 2. 🎨 Design System Obsidian Telemetry (Google Stitch)
* **Atmosfera & Tipografia Tríade:** Gradiente industrial escuro com *Stitch Ambient Glow* e fontes **Space Grotesk**, **Geist** e **JetBrains Mono**.
* **Widgets Heróicos:** Gauge Circular SVG de Saúde (`#healthScoreCircle`) com selo `#healthPillText` (`SISTEMA ESTÁVEL`), Live Load Sensors (1s) e botão One-Click **"Copiar Specs"** (`#btnCopySpecs`).

---

### 3. 🛡️ Correções Críticas & Resiliência Operacional

| Problema Identificado | Causa Raiz | Solução Aplicada |
| :--- | :--- | :--- |
| **Ambiguidade de Telemetria na UI** | `#healthPillText` exibia `"Índice de Telemetria Crítico"` ao detectar erros do EventLog do SO. | Padronizado para `"SISTEMA ESTÁVEL"` / `"Integridade do Sistema: Estável / Atenção / Crítico"`. |
| **Crash ICU na Versão Portátil** | `Remove-Item "$env:TEMP\*"` apagava a pasta `%TEMP%\checkup-windows` em execução. | Filtro obrigatório `-Exclude "*checkup*"` em todas as rotinas PowerShell e Batch. |
| **Travamento em Diagnóstico / DISM** | Testes de rede longos ou conexões lentas do Windows Update travavam a execução. | Timeout de 3.5s no teste de rede (auditoria em ~12s), watchdog de 35s no diagnóstico e 180s no DISM. |
| **Perda de Histórico em Limpezas** | Relatórios salvos apenas em `%TEMP%` eram removidos em limpezas profundas. | Persistência dupla em `%USERPROFILE%\checkup_relatorios` e diretório raiz. |

---

## 📦 Como Executar / Instalar

```bash
git clone https://github.com/murilo-lameira/projeto-checkup-windows.git
cd projeto-checkup-windows
npm install && npm run validate
npm start        # Desenvolvimento
npm run build    # Gera executável portátil em dist/CheckUP Windows 1.3.0.exe
```

---

## 👥 Squad Multi-Agentes Envolvido (6 Agentes Oficiais)

* **`checkup_dev` (Sistemas & Backend):** `core/ExecutarRotina.ps1`, `core/RotinasLimpeza.ps1`, EcoQoS RAM Trimming, persistência dupla e blindagem de `%TEMP%`.
* **`checkup_ui_ux` (Design System & Frontend):** Layout Stitch, Dark Glassmorphism, Master Card e grid das 16 opções individuais.
* **`checkup_qa` (Testes & Resiliência):** Watchdogs de diagnóstico (35s) e DISM (180s), testes de borda e `npm run validate`.
* **`checkup_reviewer` (Arquitetura & Segurança):** Auditoria contra `memory.md`, validação de P/Invoke e sanitização Base64 UTF-16LE.
* **`checkup_doc` (Obsidian & Documentação):** Modularização sob a Regra das 200 Linhas (`Catálogo de Rotinas.md`, `Histórico de Sprints.md`), `README.md` e `RELEASE_NOTES.md`.
* **`checkup_rea` (Engenharia Reversa REA):** Dissecação técnica de algoritmos de limpeza (CCleaner/Winapp2), GPU Shader Cache, duplicados e registro órfão.

---

**Full Changelog:** [`v1.2.0...v1.3.0`](https://github.com/murilo-lameira/projeto-checkup-windows/compare/v1.2.0...v1.3.0)
