⬅️ Voltar: [[Manutenção e Scripts]] | [[Home]] | [[Funcionalidades]]

# 🧰 Catálogo de Rotinas Nativas & Limpeza Avançada (REA)

Este documento detalha as **16 rotinas granulares** e as rotinas auxiliares, despachadas via [[Manutenção e Scripts|core/ExecutarRotina.ps1]] sob a diretriz inviolável de **Zero Executáveis de Terceiros**.

> **Princípio da Onda 1:** processo elevado não toca pasta do usuário. Rotinas de perfil recusam rodar com o app como Administrador (exit 6). Veja [[Arquitetura]], seção de elevação.

---

## ⚡ As 16 Rotinas do Painel de Otimização

**Elevada?** indica se a rotina exige Administrador. **Risco** é o selo mostrado na UI (Seguro / Atenção / Irreversível).

| # | ID (`-Rotina`) | Botão na UI | Elevada? | Risco | Mecanismo nativo | Escopo |
| :- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `dns` | `#btnSingleDns` | Sim | Atenção | `ipconfig /flushdns` + `netsh winsock reset` + `netsh int ip reset` | Cache DNS e pilha TCP/IP (exige reinício). |
| 2 | `temp` | `#btnSingleTemp` | Modo user: não / Modo system: sim | Atenção | `Remove-Item` em `%TEMP%` e `C:\Windows\Temp` + Delivery Optimization + GPU Shader Cache | Temporários sem passar pela Lixeira; protege `*checkup*`. Fase do usuário sem UAC. |
| 3 | `trim` | `#btnSingleTrim` | Sim | Seguro | `Optimize-Volume -ReTrim` (SSD) / `defrag C: /O` (HDD) | Otimização nativa do volume C:. |
| 4 | `sfc` | `#btnSingleSfc` | Sim | Seguro | `sfc /scannow` | Restaura arquivos protegidos a partir das cópias oficiais. |
| 5 | `dism` | `#btnSingleDism` | Sim | Seguro | `DISM /Online /Cleanup-Image /RestoreHealth` | Repara a imagem do Windows; não remove dados seus. |
| 6 | `winget` | `#btnSingleWinget` | Não | Seguro | `winget upgrade --all --silent` | Atualiza programas instalados. |
| 7 | `wupdate` | `#btnSingleWUpdate` | Sim | Seguro | `Stop-Service wuauserv,cryptSvc,bits` + `SoftwareDistribution` | Cache de download baixado de novo quando preciso. |
| 8 | `winsxs` | `#btnSingleWinSxS` | Sim | Irreversível | `DISM /StartComponentCleanup /ResetBase` | Remove versões antigas de componentes; não há desfazer. |
| 9 | `browserclean` | `#btnSingleBrowserClean` | Não | Atenção | `Invoke-CheckupBrowserCleanup` | Só caches; cookies, senhas e histórico ficam. |
| 10 | `explorerclean` | `#btnSingleExplorerClean` | Não | Atenção | `Invoke-CheckupExplorerMRUCleanup` | Histórico de uso (`Recent`, Jump Lists, `RunMRU`). Arquivos não são tocados. |
| 11 | `thumbclean` | `#btnSingleThumbClean` | Não | Atenção | `Invoke-CheckupThumbcacheCleanup` | Reinicia `explorer.exe` com segurança e recria `thumbcache_*.db` e `iconcache_*.db`. |
| 12 | `regclean` | `#btnSingleRegClean` | Scan: não / Apply: sim (HKLM) | Atenção | `Invoke-CheckupRegistryCleaner` | Scan por padrão; prévia na UI; apply só dos itens aprovados, com backup `.reg` em `%ProgramData%\CheckUP\Backups\Registry`. |
| 13 | `duplicates` | `#btnSingleDupFinder` | Não | Seguro | `Find-CheckupDuplicateFiles` | Só lista duplicados em Downloads; não apaga nada. |
| 14 | `cloudclean` | `#btnSingleCloudClean` | Não | Atenção | `Invoke-CheckupCloudDriveCleaner` | Logs `.odl` e caches locais de OneDrive, Google Drive e Dropbox. Não apaga `content_cache` nem `OfficeFileCache`. |
| 15 | `driveraudit` | `#btnSingleDriverAudit` | Não | Seguro | `Invoke-CheckupDriverAudit` | Somente leitura: falhas PnP e catálogo WHQL via COM. |
| 16 | `processfreeze` | `#btnSingleEcoQoS` | Não | Atenção | `Set-CheckupProcessSleepState` | Prioridade `Idle` (EcoQoS), Working Set RAM Trimming e `SetProcessInformation`. |

### Rotinas auxiliares

| ID | Elevada? | Risco na UI | Observação |
| :--- | :--- | :--- | :--- |
| `recyclebin` | Não | Irreversível | Esvazia a Lixeira do próprio usuário. |
| `battery` | Não | Seguro | Relatório `powercfg /batteryreport` gravado no perfil. |
| `restorereg` | Sim | Atenção | Restaura só a partir de `%ProgramData%\CheckUP\Backups\Registry`. |
| `restore` | Sim (`criar`); `abrir` não | Sem selo na tabela | `abrir` chama `rstrui.exe`, que pede o próprio UAC. |
| `profile` | Sim | Sem selo na tabela | Perfis de serviços (Gamer, Equilibrado, Economia). |
| `shield` | Sim | Sem selo na tabela | Ver backlog, item (g): nível de risco ainda não definido. |

---

## 🔬 Engenharia Reversa (REA) em `core/RotinasLimpeza.ps1`

Mapeado pelo agente `checkup_rea` (veja [[Squad Multi-Agentes]]), o submódulo implementa algoritmos nativos equivalentes às ferramentas comerciais de mercado:

### 1. EcoQoS Win11 & Working Set RAM Trimming (`Set-CheckupProcessSleepState`)
- **Power Throttling Nativo:** `kernel32.dll!SetProcessInformation` com `PROCESS_POWER_THROTTLING_STATE`.
- **Working Set RAM Trimming:** `psapi.dll!EmptyWorkingSet` com `$p.Dispose()` no bloco `finally`.
- **Shader Cache Global:** `D3DSCache`, `NVIDIA\DXCache`, `NVIDIA\GLCache`, `AMD\DxCache` e caches Chromium/Gecko.

### 2. Rollback do Registro (`restorereg` & `Invoke-CheckupRegistryCleaner`)
- Antes de qualquer remoção, o `reg export` grava o backup em `%ProgramData%\CheckUP\Backups\Registry` com manifesto v3 (SHA-256). A restauração só lê essa pasta, com whitelist e cabeçalhos conferidos.

---
**Navegação:** ⬅️ Voltar: [[Manutenção e Scripts]] | Ver [[Home]] | Ver [[Funcionalidades]] | Ver [[Arquitetura]]
