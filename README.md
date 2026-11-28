# ⚡ CheckUP Windows - Dashboard de Diagnóstico & Otimização

[![Squad Multi-Agentes](https://img.shields.io/badge/Squad-6%20Agentes%20IA-cf663f?style=for-the-badge&logo=anthropic&logoColor=white)](Check%20Up/Squad%20Multi-Agentes.md)
[![Pixel Agents](https://img.shields.io/badge/Pixel%20Agents-Integrado-F59E0B?style=for-the-badge)](scripts/pixel_agents_bridge.js)
[![Versão](https://img.shields.io/badge/Versão-1.3.0-blue?style=for-the-badge)](package.json)
[![Electron](https://img.shields.io/badge/Electron-44.11.6-47848F?style=for-the-badge&logo=electron&logoColor=white)](https://electronjs.org/)
[![PowerShell Nativo](https://img.shields.io/badge/PowerShell-Zero%20Third--Party%20.exe-5391FE?style=for-the-badge&logo=powershell&logoColor=white)](core/checkup.ps1)
[![Obsidian](https://img.shields.io/badge/Obsidian-Documentado-7C3AED?style=for-the-badge&logo=obsidian&logoColor=white)](Check%20Up/Home.md)
[![Download CheckUP](https://img.shields.io/badge/Download-Executável%20Portable-22c55e?style=for-the-badge&logo=windows)](https://github.com/murilo-lameira/projeto-checkup-windows/releases/latest)

Aplicativo desktop profissional de diagnóstico, monitoramento contínuo e manutenção profunda para **Windows 10 e 11**. Integra quatro ambientes em uma interface responsiva: **Dashboard**, **Histórico de Performance**, **Gestor de Programas** e **Central de Otimização**.

Construído sob a estética **Obsidian Telemetry** (Dark Glassmorphism adaptado do **Google Stitch**) com acentos em Cobre metálico (`#cf663f`) e tipografia tríade (**Space Grotesk**, **Geist** e **JetBrains Mono**), é **100% Offline-First**, consome **~0% de CPU em segundo plano** e segue a premissa inviolável de **Zero Executáveis de Terceiros**. Na versão **1.3.0**, traz **16 rotinas de melhoria modulares**, **submódulo avançado REA (`core/RotinasLimpeza.ps1`)**, **despachante PowerShell com telemetria JSON** e **blindagem portátil contra auto-deleção**.

---

## 📸 Telas do Aplicativo

<img width="2557" height="1389" alt="Dashboard CheckUP" src="https://github.com/user-attachments/assets/0da5dfa9-039d-4a19-bb35-48b759e1536c" />

<img width="2551" height="1387" alt="Histórico de Performance" src="https://github.com/user-attachments/assets/013670fc-d3d2-44ea-81e0-1cbc22d98aa3" />

---

## 👥 Desenvolvimento por Squad Multi-Agentes (6 Especialistas)

O projeto é mantido por um **Squad de 6 Agentes Autônomos de IA**, governado por [`AGENTS.md`](AGENTS.md) e documentado no cofre Obsidian em [`Check Up/Squad Multi-Agentes.md`](Check%20Up/Squad%20Multi-Agentes.md):

| Agente | ID de Sessão | Especialidade Principal | Foco Primário |
| :--- | :--- | :--- | :--- |
| **Dev** | `checkup_dev` | Backend & Sistemas | Node.js, Electron, PowerShell nativo (`.ps1`), WMI/CIM e Registro do Windows |
| **UI/UX** | `checkup_ui_ux` | Design System & Frontend | Dark Glassmorphism, ApexCharts, paleta Cobre (`#cf663f`), Grid 6 colunas |
| **QA** | `checkup_qa` | Testes & Resiliência | Validação funcional, casos de borda do Windows, UAC e `npm run validate` |
| **Revisor** | `checkup_reviewer` | Arquitetura & Segurança | Auditoria contra `memory.md`, segurança contra injeção e integridade |
| **Documentador** | `checkup_doc` | Obsidian & Conhecimento | Gestão contínua do cofre (`Check Up/`), wikilinks, Regra das 200 Linhas e `backlog.md` |
| **Eng. Reversa** | `checkup_rea` | Engenharia Reversa (REA) | Dissecação técnica (CCleaner/Winapp2), mapeamento forense e reconstrução nativa |

- **Pixel Agents & Antigravity Skill:** Acompanhe o squad no escritório virtual (`npm run agents:pixel` / `npm run agents:pixel:clear`) e no painel *Subagents* do Antigravity IDE.

---

## ✨ Funcionalidades Principais

### 1. 🖥️ Dashboard Integrada (Layout Stitch de 6 Colunas)
* **Widget Saúde Hero com Gauge Circular:** Score 0–100 em `Space Grotesk`, anel SVG dinâmico, selo `#healthPillText` (`SISTEMA ESTÁVEL`) e ação rápida "Reavaliar".
* **Widget Sensores em Tempo Real (Live Load):** Amostragem de 1s (~0% CPU), gráfico radial triplo ApexCharts e mini-cards de CPU (com temperatura), RAM e SSD.
* **Recomendações, Hardware ("Copiar Specs") & Bateria:** Atalhos heurísticos de otimização, exportação One-Click para área de transferência e diagnóstico energético (`Win32_Battery` + `powercfg /batteryreport` com detecção de Desktops).
* **Fallback Nativo (Zero Broken State):** Preenchimento imediato via Node.js (`os.cpus()`, `os.totalmem()`, `fs.statfsSync`) antes da primeira varredura profunda.

### 2. 📊 Histórico de Performance & 3. 🗑️ Gestor de Softwares
* **Histórico Rotativo (50 Diagnósticos):** Gráficos de correlação CPU vs RAM e linha do tempo de incidentes do Event Viewer.
* **Desinstalador Silencioso (`RunAs`):** Inventário completo HKLM/HKCU e Winget com busca instantânea e remoção assíncrona.

### 4. 🚀 Central de Otimização & 16 Rotinas Granulares (`core/ExecutarRotina.ps1`)
Além do **Master Card "Checkup & Manutenção Geral 6 em 1"** com stepper animado, oferece **16 rotinas independentes** (detalhadas em [`Check Up/Catálogo de Rotinas.md`](Check%20Up/Catálogo%20de%20Rotinas.md)):
1. **Otimização de Rede & DNS (`dns`):** `ipconfig /flushdns` + `netsh winsock/int ip reset`.
2. **Limpeza de Temporários (`temp`):** `%TEMP%` (protegendo `*checkup*`), `C:\Windows\Temp`, **Delivery Optimization** e **GPU Shader Cache** (DirectX/NVIDIA/AMD).
3. **Otimização TRIM / Defrag (`trim`):** `Optimize-Volume -ReTrim` (SSD/NVMe) ou `defrag C: /O` (HDD).
4. **Integridade de Arquivos (`sfc`):** Reparo de arquivos protegidos com `sfc /scannow`.
5. **Reparo de Imagem (`dism`):** `DISM /Online /Cleanup-Image /RestoreHealth` com watchdog de 180s.
6. **Atualização de Aplicativos (`winget`):** Upgrade silencioso via `winget upgrade --all`.
7. **Reparador do Windows Update (`wupdate`):** Limpeza de `SoftwareDistribution` e reinício de serviços.
8. **Limpeza de Componentes WinSxS (`winsxs`):** `DISM /StartComponentCleanup /ResetBase` e limpeza de logs WER/CBS.
9. **Caches de Navegadores (`browserclean`):** Cache HTTP, Code Cache e **GPU Shader Cache** de Edge, Chrome, Brave, Opera e Firefox.
10. **Histórico do Explorer & MRU (`explorerclean`):** Limpeza de `Recent`, Jump Lists e `RunMRU`.
11. **Cache de Miniaturas & Ícones (`thumbclean`):** Renovação segura de bancos `thumbcache_*.db` e `iconcache_*.db`.
12. **Limpador de Registro Órfão (`regclean`):** Auditoria com `Test-Path` em `SharedDLLs`, `App Paths`, `MuiCache` e `Uninstall`.
13. **Localizador de Duplicados (`duplicates`):** Pipeline em 3 estágios (tamanho exato, pre-hash de 8 KB e SHA-256).
14. **Limpador de Caches em Nuvem (`cloudclean`):** Logs e caches locais de OneDrive, Google Drive e Dropbox.
15. **Auditoria de Drivers WHQL (`driveraudit`):** Diagnóstico PnP (`Get-PnpDevice`) e catálogo `Microsoft.Update.Session`.
16. **Modo Eficiência EcoQoS & RAM Trimming (`processfreeze`):** Prioridade `Idle`, **Working Set RAM Trimming** (`psapi!EmptyWorkingSet`) e suspensão via `ntdll.dll`.
* **Recursos Adicionais da Aba:** Perfis Inteligentes de Serviços (*Gamer*, *Equilibrado*, *Economia*) com backup JSON, Ponto de Restauração One-Click (`Checkpoint-Computer` + `rstrui.exe`), Gestor de Inicialização Copper, Benchmark Nativo de Disco `.NET` e Escudo de Segurança WMI.

### 5. 📑 Exportação de Relatório (HTML/PDF) & Modais Glassmorphism
* Geração de auditoria HTML autocontida com impressão nativa em PDF (`window.print()`) e diálogos assíncronos (`showConfirm`, `showAlert`).

---

## 📂 Estrutura do Repositório

```text
Projeto CheckUP/
├── .agents/                   # Perfis dos 6 agentes (checkup_dev, ui_ux, qa, reviewer, doc, rea) e regras RTK
├── Check Up/                  # Cofre Obsidian (Home, Arquitetura, Design System, Funcionalidades,
│                              # Manutenção e Scripts, Catálogo de Rotinas, Histórico de Sprints, Releases, etc.)
├── core/                      # Motor PowerShell 100% nativo (sem DLLs de terceiros)
│   ├── checkup.ps1            # Diagnóstico mestre WMI/CIM (Zero Get-WmiObject)
│   ├── ExecutarRotina.ps1     # Despachante paramétrico das rotinas com telemetria JSON
│   ├── RotinasLimpeza.ps1     # Submódulo avançado REA (Navegadores, Registro, Duplicados, EcoQoS)
│   ├── PastaStatusElevada.ps1 # Pasta de status protegida para processos elevados (Onda 1)
│   └── *.bat / Instalar_*.ps1 # Launchers antigos desativados; o agendamento usa ProgramData
├── scripts/                   # Utilitários de ícone, validação (validate-qa.js) e bridge Pixel Agents
├── src/                       # Frontend Electron (index.html, renderer.js, preload.js, style.css, apexcharts offline)
├── main.js                    # Main Process (Single Instance Lock, navegação restrita, logs e fallback)
├── backlog.md                 # Backlog ativo (Onda 1 concluída, pendências e checklist UAC)
├── RELEASE_NOTES.md           # Notas de lançamento (1.4.0 em preparação e 1.3.0)
└── README.md                  # Documentação principal do repositório
```

---

## 💻 Como Usar & Desenvolvimento Local

- **Usuário Final (Executável Portátil):** Baixe `CheckUP Windows 1.3.0.exe` em [Releases](https://github.com/murilo-lameira/projeto-checkup-windows/releases/latest), clique com o botão direito e escolha **"Executar como Administrador"**.
- **Desenvolvedor (Código-Fonte):** Requer Windows 10/11 (64-bit), Node.js 20+ e PowerShell 5.1+.

```bash
npm install        # 1. Instalar dependências
npm run validate   # 2. Executar validação sintática estática
npm start          # 3. Iniciar em modo de desenvolvimento
npm run build      # 4. Gerar executável portátil em dist/
```

---

## 🛡️ Regras Invioláveis & Licença

1. **Zero Executáveis de Terceiros:** Uso exclusivo de APIs e binários nativos do Microsoft Windows.
2. **Segurança Base64 UTF-16LE:** Execução PowerShell via `-EncodedCommand` imune a injeção no `cmd.exe`.
3. **Obsidian Sincronizado & Regra das 200 Linhas:** Cofre `Check Up/*.md` interligado via `[[wikilinks]]` com limite estrito de `<= 200` linhas por nota.

Distribuído sob a licença **MIT**.
