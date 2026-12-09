⬅️ **Parte Anterior:** [[RELEASE_NOTES]]

# 🚀 CheckUP Windows v1.3.0 - Obsidian Telemetry, 16 Granular Routines & REA Engine

> **Release Date:** 21 de Setembro de 2026 (Fases 6 e 7 incorporadas em 13 de Outubro de 2026)  
> **Target OS:** Windows 10 e Windows 11 (64-bit)  
> **Build Target:** Portable (.exe autocontido) & Instalador  
> **Branch:** `feature/stitch-obsidian-telemetry`

---

## 🌟 Destaques da Versão 1.3.0

A versão **1.3.0** consolida a reformulação visual **Obsidian Telemetry** (adaptada do **Google Stitch**), expande a **Central de Otimização para 16 Rotinas Granulares Independentes** através do despachante `core/ExecutarRotina.ps1` e introduz o submódulo avançado **`core/RotinasLimpeza.ps1`** (projetado via Engenharia Reversa REA pelo agente `checkup_rea`). Esta versão também adiciona diagnóstico de bateria, perfis inteligentes de serviços, ponto de restauração One-Click, limpeza de **GPU Shader Cache**, **Delivery Optimization**, **Working Set RAM Trimming** no Modo Eficiência (EcoQoS) e blindagem portátil contra auto-deleção em `%TEMP%`.

---

## ✨ Novas Funcionalidades & Melhorias

### 1. 🧩 16 Opções Individuais de Melhoria, Submódulo REA & Master Card 6 em 1
* **Master Card Hero Panorâmico:** acionamento em 1 clique da rotina mestre ("Checkup & Manutenção Geral 6 em 1") no topo da aba Otimização, com modal animado, cronômetro e checklist.
* **Grid de 16 funções granulares** (`core/ExecutarRotina.ps1` + `core/RotinasLimpeza.ps1`):
  1. **Rede & DNS (`dns`):** flush DNS e reset de Winsock/TCP via `netsh`.
  2. **Temporários (`temp`):** `%TEMP%` (com `-Exclude "*checkup*"`), `C:\Windows\Temp`, Delivery Optimization e GPU Shader Cache.
  3. **TRIM / Defrag (`trim`):** `Optimize-Volume -ReTrim` (SSD) ou `defrag C: /O` (HDD).
  4. **Integridade (`sfc`):** `sfc /scannow`.
  5. **Reparo de Imagem (`dism`):** `DISM /RestoreHealth` com watchdog de 180 s.
  6. **Winget (`winget`):** `winget upgrade --all`.
  7. **Windows Update (`wupdate`):** limpeza de `SoftwareDistribution` e reinício de `wuauserv`, `cryptSvc` e `bits`.
  8. **WinSxS (`winsxs`):** `DISM /StartComponentCleanup` (sem `/ResetBase`, para manter a desinstalação de atualizações) e logs WER/CBS.
  9. **Navegadores (`browserclean`):** caches HTTP, Code Cache e GPU Shader Cache de Edge, Chrome, Brave, Opera e Firefox.
  10. **Explorer (`explorerclean`):** `Recent`, Jump Lists e `RunMRU`.
  11. **Miniaturas (`thumbclean`):** renovação de `thumbcache_*.db` e `iconcache_*.db`.
  12. **Registro órfão (`regclean`):** auditoria com `Test-Path` e remoção de `SharedDLLs`, `App Paths`, `MuiCache` e `Uninstall`.
  13. **Duplicados (`duplicates`):** pipeline em 3 estágios (tamanho, pre-hash de 8 KB, SHA-256).
  14. **Nuvem (`cloudclean`):** logs `.odl` e caches de OneDrive, Google Drive e Dropbox.
  15. **Drivers (`driveraudit`):** falhas PnP e catálogo WHQL via `Microsoft.Update.Session`.
  16. **EcoQoS (`processfreeze`):** `PriorityClass = Idle`, Working Set RAM Trimming (`psapi!EmptyWorkingSet`) e suspensão via `ntdll!NtSuspendProcess`.
* **Subsistemas adicionais:** saúde da bateria (`Win32_Battery` + `powercfg /batteryreport`), perfis de serviços (*Gamer*, *Equilibrado*, *Economia*) com backup JSON e ponto de restauração (`Checkpoint-Computer` + `rstrui.exe`).

### 2. 🎨 Design System Obsidian Telemetry (Google Stitch)
* Gradiente escuro com *Stitch Ambient Glow* e tipografia tríade (Space Grotesk, Geist e JetBrains Mono).
* Gauge circular de saúde (`#healthScoreCircle`), Live Load Sensors (1 s) e botão "Copiar Specs" (`#btnCopySpecs`).

### 3. 🛡️ Correções Críticas & Resiliência

| Problema | Causa raiz | Solução |
| :--- | :--- | :--- |
| Ambiguidade de telemetria na UI | `#healthPillText` exibia "Índice de Telemetria Crítico" ao detectar erros do EventLog. | Padronizado para "SISTEMA ESTÁVEL" / "Integridade do Sistema: Estável / Atenção / Crítico". |
| Crash ICU na versão portátil | `Remove-Item "$env:TEMP\*"` apagava a pasta `%TEMP%\checkup-windows` em execução. | Filtro obrigatório `-Exclude "*checkup*"` em todas as rotinas. |
| Travamento em diagnóstico / DISM | Testes de rede longos travavam a execução. | Timeout de 3,5 s no teste de rede, watchdog de 35 s no diagnóstico e de 180 s no DISM. |
| Perda de histórico em limpezas | Relatórios salvos só em `%TEMP%` eram removidos. | Persistência dupla em `%USERPROFILE%\checkup_relatorios` e no diretório raiz. |

---

## 📦 Como Executar / Instalar (1.3.0)

```bash
git clone https://github.com/murilo-lameira/projeto-checkup-windows.git
cd projeto-checkup-windows
npm install && npm run validate
npm start        # Desenvolvimento
npm run build    # Gera o instalador e o portátil em dist/
```

---

## 👥 Squad Multi-Agentes Envolvido (6 Agentes Oficiais)

* **`checkup_dev`:** `core/ExecutarRotina.ps1`, `core/RotinasLimpeza.ps1`, EcoQoS, persistência dupla e blindagem de `%TEMP%`.
* **`checkup_ui_ux`:** layout Stitch, Dark Glassmorphism, Master Card e grid das 16 opções.
* **`checkup_qa`:** watchdogs de diagnóstico (35 s) e DISM (180 s), testes de borda e `npm run validate`.
* **`checkup_reviewer`:** auditoria contra `memory.md`, validação de P/Invoke e sanitização Base64 UTF-16LE.
* **`checkup_doc`:** modularização sob a Regra das 200 Linhas, `README.md` e `RELEASE_NOTES.md`.
* **`checkup_rea`:** dissecação técnica de algoritmos de limpeza (CCleaner/Winapp2), GPU Shader Cache, duplicados e registro órfão.

---

**Full Changelog:** [`v1.2.0...v1.3.0`](https://github.com/murilo-lameira/projeto-checkup-windows/compare/v1.2.0...v1.3.0)

---
**Navegação:** ⬅️ **Parte Anterior:** [[RELEASE_NOTES]]
