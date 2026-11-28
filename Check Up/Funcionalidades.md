# ✨ Funcionalidades do Sistema

O aplicativo **Projeto CheckUP Windows** divide-se em um **Hub Superior com 4 abas integradas** e painéis modulares projetados para monitorar, diagnosticar e manter o Windows 10 e 11 em sua máxima performance, potencializado pelo design **Obsidian Telemetry** adaptado do **Google Stitch**.

---

## 1. Hub de Navegação Superior
A interface principal adota o padrão [[Design System|Obsidian Telemetry (Dark Glassmorphism)]] e é segmentada em quatro visões (`page-view`):

### 🖥️ Dashboard Integrada (Layout Stitch de 6 Colunas)
Visão executiva em tempo real com telemetria contínua da máquina, estruturada em um [[Design System#grid-system-de-6-colunas-aprimorado-layout-stitch|Grid de 6 colunas fracionárias]]:

1. **🎯 Widget Saúde Hero com Gauge Circular:**
   - **Score Dinâmico de 0 a 100:** Índice central em [[Design System#tipografia-tríade-de-alta-precisão|Space Grotesk]] (`#healthScoreNumber`), contextualizado por `/100` em `JetBrains Mono` e anel SVG (`#healthScoreCircle`) com `stroke-dasharray: 264`.
   - **Selo de Estabilidade e Ação "Reavaliar":** Badge (`#healthBadgeStatus`: `● Excelente`, `● Atenção`, `● Crítico`), rodapé `#healthPillText` (`SISTEMA ESTÁVEL` / `Integridade do Sistema: Estável / Atenção / Crítico`) e botão microinterativo `#btnRetest`.
2. **⚡ Widget Sensores em Tempo Real (Live Load):**
   - Amostragem de 1s (~0% CPU), gráfico multi-anel radial ApexCharts e 3 mini-cards com sensor dots: **CPU** (`.dot-cpu` + badge de temperatura `#valCpuTempBadge`), **RAM** (`.dot-ram`) e **SSD** (`.dot-disk` + S.M.A.R.T.).
3. **🌐 Widget Rede & Conexão:**
   - Identificação Ethernet/Wi-Fi, largura de banda nominal, sparkline de tráfego [[Design System|ApexCharts]], seletor de ping (`8.8.8.8`, `1.1.1.1`, `127.0.0.1`) e reparo de rede One-Click.
4. **🧹 Widget Limpeza Profunda & Cache:**
   - Segregação entre **Cache de Apps (`%TEMP%`)** e **Windows Temp (`C:\Windows\Temp`)**, gráfico Donut e botão `#btnDeepClean`.
5. **💡 Widget Recomendações e Otimizações Sugeridas:**
   - 3 cartões heurísticos com atalhos diretos para a aba Otimização: **Programas Pesados no Boot** (`#btnRecStartup`, `+1.4s no Boot`), **Plano de Energia e Latência** (`#btnRecEnergy`) e **Defesa & Integridade HVCI** (`#btnRecShield`).
6. **📋 Widget Hardware Detectado com "Copiar Specs":**
   - Mapeamento de CPU, RAM, GPU, Placa-Mãe, SO e Licença Digital com botão One-Click **"Copiar Specs"** (`#btnCopySpecs`) integrado à Clipboard API e feedback esmeralda ("Copiado!").
7. **🌡️ Widget Sensores Térmicos, Fans & Uptime:**
   - Medidores semicirculares alimentados por leitura térmica via WMI/CIM (sem DLL de terceiros) e contador de ciclo de atividade (Uptime).
8. **🔋 Widget Saúde da Bateria & Gestão de Energia:**
   - Telemetria via `Win32_Battery` e `root/wmi/BatteryStaticData` (capacidade de projeto vs carga total, desgaste percentual e ciclos), detecção elegante de Desktops (`"Alimentação AC / Desktop"`) e geração do relatório oficial `powercfg /batteryreport`.
9. **🔍 Drilldown de Recursos (Processos de RAM & Discos):**
   - Tabela dos processos mais pesados com botão de encerramento (`taskkill`) e partições de disco com status S.M.A.R.T.

---

### 📊 Histórico de Performance (ApexCharts)
- **Janela Rotativa (50 registros):** Persistência incremental em JSON local com gráficos de **Desempenho Bruto (CPU vs RAM)** e **Linha do Tempo de Alertas e Incidentes** (tooltips de causa raiz do Event Viewer).

---

### 📦 Gestor & Desinstalador de Aplicativos (Programas)
- **Inventário & Busca Instantânea:** Varredura nas chaves `HKLM` (64/32-bit `Wow6432Node`), `HKCU` e Winget com filtragem em tempo real por nome, editor ou versão.
- **Desinstalação Silenciosa Elevada (`RunAs`):** Disparo assíncrono via `QuietUninstallString`, MSI `/quiet /norestart` ou `winget uninstall --silent` com proteção de interface (`loadingOverlay`).

---

### 🚀 Central Avançada de Otimização (Aba Otimização)

#### 👑 Master Card: Checkup & Manutenção Geral 6 em 1
- Card Hero panorâmico (`.opt-master-panel`, `#btnTriggerFullMaint`) que executa a sequência completa em 6 fases (Rede/DNS, Temporários, SFC, DISM, TRIM/Defrag e Winget) com modal Dark Glassmorphism, cronômetro e checklist animado.

#### 🧩 Painel das 16 Opções Individuais de Melhoria (`.opt-individual-panel`)
Aciona isoladamente cada intervenção via [[Manutenção e Scripts|core/ExecutarRotina.ps1]] e `core/RotinasLimpeza.ps1` (veja a tabela técnica completa em **[[Catálogo de Rotinas]]**):
1. **Otimização de Rede & DNS (`#btnSingleDns` - `dns`):** Flush DNS (`ipconfig /flushdns`) e reset Winsock/TCP (`netsh`).
2. **Limpeza de Temporários (`#btnSingleTemp` - `temp`):** Limpa `%TEMP%` (com filtro `-Exclude "*checkup*"`), `C:\Windows\Temp`, cache de **Delivery Optimization** e **GPU Shader Cache** (DirectX/NVIDIA/AMD).
3. **Otimização TRIM / Defrag (`#btnSingleTrim` - `trim`):** `Optimize-Volume -ReTrim` (SSD/NVMe) ou `defrag C: /O` (HDD).
4. **Integridade de Arquivos (`#btnSingleSfc` - `sfc`):** Executa `sfc /scannow` com elevação UAC.
5. **Reparo de Imagem (`#btnSingleDism` - `dism`):** Executa `DISM /Online /Cleanup-Image /RestoreHealth` com watchdog de 180s.
6. **Atualização de Programas (`#btnSingleWinget` - `winget`):** Atualiza pacotes via `winget upgrade --all`.
7. **Reparador do Windows Update (`#btnSingleWUpdate` - `wupdate`):** Redefine serviços de update e limpa `SoftwareDistribution`.
8. **Limpeza de Componentes WinSxS (`#btnSingleWinSxS` - `winsxs`):** Executa `DISM /StartComponentCleanup /ResetBase` e limpa logs WER/CBS.
9. **Caches de Navegadores Web (`#btnSingleBrowserClean` - `browserclean`):** Purga caches HTTP, Code Cache e **GPU Shader Cache** (`GPUCache`, `GrShaderCache`, `DawnCache`) de Edge, Chrome, Brave, Opera e Firefox sem apagar senhas.
10. **Histórico do Explorer & MRU (`#btnSingleExplorerClean` - `explorerclean`):** Limpa Jump Lists, documentos recentes e `RunMRU`.
11. **Cache de Miniaturas & Ícones (`#btnSingleThumbClean` - `thumbclean`):** Recria bancos `thumbcache_*.db` e `iconcache_*.db`.
12. **Registro Órfão - Limpeza Segura (`#btnSingleRegClean` - `regclean`):** Remove referências órfãs (`SharedDLLs`, `App Paths`, `MuiCache`, `Uninstall`) auditadas via `Test-Path`.
13. **Localizador de Duplicados (`#btnSingleDupFinder` - `duplicates`):** Varredura em 3 estágios (tamanho exato, pre-hash de 8 KB e SHA-256) na pasta Downloads.
14. **Limpador de Caches de Nuvem (`#btnSingleCloudClean` - `cloudclean`):** Limpa caches e logs `.odl` de OneDrive, Google Drive e Dropbox.
15. **Auditoria de Drivers WHQL (`#btnSingleDriverAudit` - `driveraudit`):** Inspeciona falhas PnP (`Get-PnpDevice`) e catálogo oficial WHQL (`Microsoft.Update.Session`).
16. **Otimizador de Processos EcoQoS (`#btnSingleEcoQoS` - `processfreeze`):** Aplica Modo Eficiência (`PriorityClass = Idle`), **Working Set RAM Trimming** (`psapi!EmptyWorkingSet`) e suspensão nativa em processos pesados em segundo plano.

#### ⚙️ Perfis de Serviços, Ponto de Restauração, Debloat, Startup & Benchmark
- **Perfis Inteligentes de Serviços (`.opt-services-panel`):** Modos *Equilibrado*, *Gaming* e *Economia* com backup reversível em `$env:TEMP\checkup_services_backup.json`.
- **Ponto de Restauração One-Click (`.opt-restore-panel`):** Criação de snapshot via `Checkpoint-Computer` (`#btnCreateRestorePoint`) e atalho para `rstrui.exe`.
- **Painel Debloat & Privacidade:** Switches Copper para Telemetria, Cortana, Xbox GameDVR e Apps em Segundo Plano.
- **Smart Startup, Benchmark `.NET` & Escudo de Segurança:** Controle de inicialização (`StartupApproved`), medição sequencial de 100 MB em MB/s (`FileStream`) e detecção de antivírus via WMI `SecurityCenter2`.

---

## 2. Exportação de Relatórios, Fallback & Agendamento
- **Resiliência & Fallback Nativo (`populateBasicHardwareFallback`):** *Zero Broken State* com leitura síncrona instantânea de CPU, RAM e volumes A–Z (`fs.statfsSync`).
- **Exportação HTML / PDF & Agendamento Mensal:** Compilação de relatório autocontido em `relatorios/` com impressão nativa em PDF (`window.print()`) e agendamento automático via `checkup_agendamento.json`.

---
**Navegação:** Voltar para a [[Home]] | Ver [[Catálogo de Rotinas]] | Ver [[Arquitetura]] | Ver [[Design System]] | Ver [[Manutenção e Scripts]]
