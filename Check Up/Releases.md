# 📦 Histórico de Lançamentos & Releases

Este documento consolida a evolução das versões do **Projeto CheckUP Windows**, com detalhes de engenharia, melhorias de interface e notas de lançamento.

---

## 🏷️ Versão 1.3.0 (Versão Atual) - *Obsidian Telemetry, 16 Granular Routines & REA Engine*

**Data de Lançamento:** 21 de Setembro de 2026  
**Status:** ✅ Produção / Estável  
**Target:** Windows 10 / Windows 11 (64-bit)  
**Branch:** `feature/stitch-obsidian-telemetry`

### Principais Inovações
1. **[[Catálogo de Rotinas|16 Opções Individuais de Melhoria & Submódulo REA]]:**
   - Expansão da aba [[Funcionalidades#central-avançada-de-otimização-aba-otimização|Otimização]] para **16 funções granulares independentes**: `dns`, `temp` (com **Delivery Optimization** e **GPU Shader Cache**), `trim`, `sfc`, `dism`, `winget`, `wupdate`, `winsxs`, `browserclean` (com **GPU Shader Cache** de navegadores), `explorerclean`, `thumbclean`, `regclean`, `duplicates` (pipeline 3 estágios SHA-256), `cloudclean`, `driveraudit` (WHQL COM) e `processfreeze` (**Modo Eficiência EcoQoS** + **Working Set RAM Trimming** via `psapi!EmptyWorkingSet`).
   - Acionamento via despachante nativo [[Manutenção e Scripts|core/ExecutarRotina.ps1]] e submódulo `core/RotinasLimpeza.ps1` com telemetria JSON assíncrona.
   - Inclusão de **Saúde da Bateria** (`Win32_Battery` + `powercfg /batteryreport`), **Perfis Inteligentes de Serviços** (*Gamer*, *Equilibrado*, *Economia*) e **Ponto de Restauração One-Click** (`Checkpoint-Computer` + `rstrui.exe`).
   - Master Card panorâmico 6 em 1 no topo e feedback não-bloqueante com spinners e toasts Dark Glassmorphism.

2. **[[Design System|Obsidian Telemetry (Google Stitch)]]:**
   - Tipografia tríade de precisão: `Space Grotesk`, `Geist` e `JetBrains Mono`.
   - Widget Saúde Hero com Gauge Circular SVG (`#healthScoreCircle`), selo `#healthPillText` (`SISTEMA ESTÁVEL`) e botão "Reavaliar" (`#btnRetest`).
   - Live Load Sensors com amostragem de 1s (~0% CPU) e botão One-Click **"Copiar Specs"** (`#btnCopySpecs`).

3. **[[Manutenção e Scripts#blindagem-de-temporários-temp-e-prevenção-de-auto-deleção-portátil|Blindagem & Resiliência Operacional]]:**
   - Proteção de diretórios temporários (`-Exclude "*checkup*"`) evitando auto-deleção do executável portátil.
   - Watchdog de 35s no diagnóstico geral (teste de rede otimizado para ~12s) e timeout de 180s no DISM.
   - Governança pelo [[Squad Multi-Agentes]] com **6 agentes oficiais** (incluindo `checkup_rea`) e modularização do cofre sob a **Regra das 200 Linhas** (veja [[Histórico de Sprints]]).

---

## 🏷️ Versão 1.2.0 - *Resiliência de Dashboard & Fallback Nativo*

**Data de Lançamento:** 16 de Setembro de 2026 | **Status:** ✅ Arquivado  
- **Fallback Nativo de Hardware (`populateBasicHardwareFallback`):** Leitura instantânea via Node.js (`os.cpus()`, `os.totalmem()`, `fs.statfsSync`) garantindo *Zero Broken State*.
- **Resolução Multi-Caminho & Persistência Dupla:** Suporte a 6 caminhos para `dados_atuais.json` e backup em `%USERPROFILE%\checkup_relatorios`.
- **Modernização CIM & Single Instance Lock:** Substituição integral de `Get-WmiObject` por `Get-CimInstance` e trava de instância única no [[Arquitetura|main.js]].

---

## 🏷️ Versão 1.1.0 - *Benchmark Nativo & Gestor de Softwares*

**Data de Lançamento:** 04 de Setembro de 2026 | **Status:** ✅ Arquivado  
- **Benchmark Sequencial de Disco (.NET):** Medição de leitura/gravação (100 MB em MB/s) via `System.IO.FileStream` sem binários externos.
- **Gestor de Aplicativos & Relatórios HTML/PDF:** Desinstalação silenciosa elevada (`RunAs`) e relatórios autocontidos com impressão em PDF.

---

## 🏷️ Versão 1.0.0 - *Lançamento Inicial*

**Data de Lançamento:** 01 de Setembro de 2026 | **Status:** ✅ Arquivado  
- Dashboard inicial, auditoria `core/checkup.ps1` e rotina automatizada de Manutenção em 6 etapas.

---
**Navegação:** Voltar para a [[Home]] | Ver [[Catálogo de Rotinas]] | Ver [[Histórico de Sprints]] | Ver [[Funcionalidades]] | Ver [[Arquitetura]]
