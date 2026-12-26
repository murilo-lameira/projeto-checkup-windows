⬅️ Voltar: [[Manutenção e Scripts]] | [[Home]] | [[Funcionalidades]]

# 🧰 Catálogo de Rotinas Nativas & Limpeza Avançada (REA)

Este documento detalha as **16 rotinas granulares**, as rotinas auxiliares, o modo **lote** e os códigos de saída. Tudo é despachado por [[Manutenção e Scripts|core/ExecutarRotina.ps1]], sob a regra de **zero executáveis de terceiros**.

> **Princípio da Onda 1:** processo elevado não toca pasta do usuário. Rotinas de perfil recusam rodar com o app como Administrador (exit 6). Veja [[Arquitetura]], seção de elevação.

---

## ⚡ As 16 Rotinas do Painel de Otimização

**Elevada?** indica se a rotina exige Administrador. **Risco** é o selo da UI (Seguro, Atenção ou Irreversível).

| # | ID (`-Rotina`) | Botão na UI | Elevada? | Risco | Mecanismo nativo | Escopo |
| :- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `dns` | `#btnSingleDns` | `-Modo flush`: não; reset (padrão): sim | Atenção | `Clear-DnsClientCache` (alternativa: `ipconfig /flushdns`); reset: `netsh winsock reset` + `netsh int ip reset` | Flush só limpa o cache. O reset redefine a pilha TCP/IP e exige reinício. |
| 2 | `temp` | `#btnSingleTemp` | `-Modo user`: não; `-Modo system`: sim | Atenção | `Remove-Item` em `%TEMP%` e `C:\Windows\Temp`, Delivery Optimization e GPU Shader Cache | Sem passar pela Lixeira; protege `*checkup*`. |
| 3 | `trim` | `#btnSingleTrim` | Sim | Seguro | `Optimize-Volume -ReTrim` (SSD) / `defrag C: /O` (HDD) | Só o volume do sistema. |
| 4 | `sfc` | `#btnSingleSfc` | Sim | Seguro | `sfc /scannow` | Restaura arquivos protegidos. |
| 5 | `dism` | `#btnSingleDism` | Sim | Seguro | `DISM /Online /Cleanup-Image /RestoreHealth` | Watchdog de 180 s. Não remove dados seus. |
| 6 | `winget` | `#btnSingleWinget` | Não | Seguro | `winget upgrade --all --silent` | Atualiza programas instalados. |
| 7 | `wupdate` | `#btnSingleWUpdate` | Sim | Seguro | Para `wuauserv`, `cryptSvc`, `bits` e limpa `SoftwareDistribution` | O cache é baixado de novo quando preciso. |
| 8 | `winsxs` | `#btnSingleWinSxS` | Sim | Irreversível | `DISM /StartComponentCleanup /ResetBase` | Remove versões antigas de componentes. Não há desfazer. |
| 9 | `browserclean` | `#btnSingleBrowserClean` | Não | Atenção | `Invoke-CheckupBrowserCleanup` | Só caches. Cookies, senhas e histórico ficam. |
| 10 | `explorerclean` | `#btnSingleExplorerClean` | Não | Atenção | `Invoke-CheckupExplorerMRUCleanup` | Histórico de uso (`Recent`, Jump Lists, `RunMRU`). Arquivos não são tocados. |
| 11 | `thumbclean` | `#btnSingleThumbClean` | Não | Atenção | `Invoke-CheckupThumbcacheCleanup` | Reinicia `explorer.exe` com segurança e recria `thumbcache_*.db` e `iconcache_*.db`. |
| 12 | `regclean` | `#btnSingleRegClean` | Scan e `applyuser`: não; `apply`: sim | Atenção | `Invoke-CheckupRegistryCleaner` | Scan por padrão. Prévia na UI. Aplica só os itens aprovados, com backup `.reg` antes. Ver tabela de modos abaixo. |
| 13 | `duplicates` | `#btnSingleDupFinder` | Não | Atenção | `Find-CheckupDuplicateFiles` | Varre só `%USERPROFILE%\Downloads`. Mostra grupos; manda à Lixeira só o aprovado. |
| 14 | `cloudclean` | `#btnSingleCloudClean` | Não | Atenção | `Invoke-CheckupCloudDriveCleaner` | Logs `.odl` e caches de OneDrive, Google Drive e Dropbox. Não apaga `content_cache` nem `OfficeFileCache`. |
| 15 | `driveraudit` | `#btnSingleDriverAudit` | Não | Seguro | `Invoke-CheckupDriverAudit` | Só leitura: falhas PnP e catálogo WHQL via COM. |
| 16 | `processfreeze` | `#btnSingleEcoQoS` | Não | Atenção | `Set-CheckupProcessSleepState` | Prioridade `Idle` (EcoQoS), Working Set RAM Trimming e `SetProcessInformation`. |

### Modos do `regclean` e `restorereg`

| Rotina | `-Modo` | Hive | Elevação | Backup |
| :--- | :--- | :--- | :--- | :--- |
| `regclean` | scan (padrão) | — | Não | — |
| `regclean` | `apply` | HKLM | Sim | `%ProgramData%\CheckUP\Backups\Registry` |
| `regclean` | `applyuser` | HKCU | Não (exit 6 se elevado) | `%LOCALAPPDATA%\CheckUP\Backups\RegistryUser` |
| `restorereg` | (padrão) | HKLM | Sim | Lê só `%ProgramData%\CheckUP\Backups\Registry` |
| `restorereg` | `user` | HKCU | Não (exit 6 se elevado) | Lê só `%LOCALAPPDATA%\CheckUP\Backups\RegistryUser` |

Backups têm manifesto v3 com SHA-256. Só entram itens da whitelist, com cabeçalhos conferidos.

### Rotinas auxiliares

| ID | Elevada? | Risco na UI | Observação |
| :--- | :--- | :--- | :--- |
| `recyclebin` | Não | Irreversível | Esvazia a Lixeira do próprio usuário. |
| `battery` | Não | Seguro | Relatório `powercfg /batteryreport` gravado no perfil (sem o app elevado). |
| `restore` | Sim (`criar`); `abrir` não | Seguro | `abrir` chama `rstrui.exe`, que pede o próprio UAC. |
| `profile` | Sim | Atenção | Perfis de serviços (Gamer, Equilibrado, Economia). Altera serviços e o plano de energia. |
| `shield` | Sim | Seguro | Reativa a proteção em tempo real e de nuvem do Defender. |
| `antivirus` | Sim (todos os modos) | `remover` e `offline` pedem confirmação | Aba Antivírus, via Microsoft Defender. Em desenvolvimento para a 1.5.0. |
| `analise` | Não (exit 6 se elevada) | Só leitura | Procura sinais suspeitos (`core/AnaliseAmeacas.ps1`). Limite de 30.000 arquivos ou 120 s na busca em arquivos. |
| `clamav` | Não (exit 6 se elevada); o instalador pede o próprio UAC | Só leitura | ClamAV (`core/VerificacaoClamAv.ps1`): `instalar`, `atualizar`, `rapida`, `completa`. Arquivos acima de 400 MB não são lidos por inteiro. |

**Modos de `antivirus`:**

| Modo | Tempo limite | O que faz |
| :--- | :--- | :--- |
| `rapida` | 60 min | Verificação rápida (`MpCmdRun -Scan -ScanType 1`). Cancelável. |
| `completa` | 240 min | Verificação completa (`-ScanType 2`). Cancelável. |
| `offline` | 5 min | `Start-MpWDOScan`: reinicia o PC na hora. Não entra em lote com outras rotinas. Recusada com BitLocker ativo, WinRE desligado, ARM ou Defender passivo. |
| `atualizar` | 15 min | `Update-MpSignature`. |
| `remover` | 5 min | `Remove-MpThreat`, e confere de novo o que ficou ativo. |
| `ameacas` | 5 min | Só leitura: detecções registradas, ameaças ativas e exclusões do Defender. |

---

## 🧺 Modo Lote (`-Rotina lote`)

- Executa várias rotinas em **um único processo**, com **um só UAC** para as partes elevadas.
- Formato: `-Rotina lote` com a lista `rotina[:modo],rotina[:modo]`, por exemplo `temp:system,sfc,dism,trim`. A manutenção geral e a tarefa mensal usam este lote.
- **Progresso real:** campo `percent` por rotina, com um `item_i.json` na pasta de status.
- **Cancelamento:** o processo pai confere `cancel\cancel.flag` a cada 500 ms. A rotina em curso termina antes de o lote parar. A UI envia só o `jobId`.
- **Resultado:** `done`, `partial`, `error` ou `cancelled` por rotina. Com UAC negado, o lote termina `partial`.

---

## 🔢 Códigos de Saída

| Código | Significado |
| :--- | :--- |
| 0 | Concluído (ou parcial, no lote) |
| 1 | Erro |
| 2 | Parâmetros ou itens recusados (hash `ItemsSha256` divergente, pasta de cancelamento recusada) |
| 5 | Falta de privilégio de Administrador |
| 6 | Rotina de perfil com o app elevado |
| 8 | Cancelado pelo usuário |
| 41 | Pasta de status protegida recusada |
| 42 | Core divergente do hash aprovado (adulterado) |
| 43 | Pasta protegida do core recusada |
| 1223 | UAC cancelado pelo usuário |

---

## 🔬 Engenharia Reversa (REA) em `core/RotinasLimpeza.ps1`

Mapeado pelo agente `checkup_rea` (veja [[Squad Multi-Agentes]]). O submódulo implementa algoritmos nativos equivalentes às ferramentas comerciais de mercado.

### 1. EcoQoS Win11 & Working Set RAM Trimming (`Set-CheckupProcessSleepState`)
- **Power Throttling nativo:** `kernel32.dll!SetProcessInformation` com `PROCESS_POWER_THROTTLING_STATE`.
- **Working Set trimming:** `psapi.dll!EmptyWorkingSet`, com `$p.Dispose()` no bloco `finally`.
- **Shader cache:** `D3DSCache`, `NVIDIA\DXCache`, `NVIDIA\GLCache`, `AMD\DxCache` e caches Chromium e Gecko.

### 2. Rollback do Registro (`restorereg` & `Invoke-CheckupRegistryCleaner`)
- Antes de qualquer remoção, o `reg export` grava o backup na pasta do hive (HKLM ou HKCU), com manifesto v3 e SHA-256.
- A restauração só lê essas pastas, com whitelist e cabeçalhos conferidos. Backups antigos fora delas não são restaurados.

---
**Navegação:** ⬅️ Voltar: [[Manutenção e Scripts]] | Ver [[Home]] | Ver [[Funcionalidades]] | Ver [[Arquitetura]]
