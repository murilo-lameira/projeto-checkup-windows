# ⚡ Projeto CheckUP Windows - Hub Central de Documentação

Bem-vindo ao cofre oficial de documentação do **Projeto CheckUP Windows** (Versão 1.3.0)!

O CheckUP é um ecossistema desktop profissional em [[Arquitetura|Electron]] e [[Manutenção e Scripts|PowerShell nativo]], projetado para auditoria completa de hardware, monitoramento em tempo real com **~0% de CPU**, desinstalação silenciosa de softwares e otimização profunda do Windows 10 e 11. Na versão **1.3.0**, o sistema conta com a estética **Obsidian Telemetry (Google Stitch)**, **16 rotinas individuais de melhoria modulares** (incluindo o submódulo REA `core/RotinasLimpeza.ps1`), **despachante nativo com telemetria JSON**, **toasts flutuantes**, **resiliência total de inicialização** e **blindagem portátil contra auto-deleção**.

---

## 🧭 Mapa de Navegação do Cofre

| Tópico | Documento | Descrição do Conteúdo |
| :--- | :--- | :--- |
| **👥 Squad Autônomo (6 Agentes)** | [[Squad Multi-Agentes]] | Equipe de 6 agentes de IA (`dev`, `ui_ux`, `qa`, `reviewer`, `doc`, `rea`), governança e pipeline. |
| **🏢 Escritório Virtual** | [[Pixel Agents]] | Simulação visual em tempo real do squad no escritório em pixel art. |
| **✨ Funcionalidades** | [[Funcionalidades]] | Guia das 4 abas (Dashboard, Histórico, Programas e Otimização), fallback nativo, benchmark e relatórios. |
| **🧰 Catálogo de 16 Rotinas** | [[Catálogo de Rotinas]] | Detalhamento técnico das 16 rotinas, GPU Shader Cache, Delivery Optimization, EcoQoS RAM Trimming e REA. |
| **🛠️ Scripts & Privilégios** | [[Manutenção e Scripts]] | Rotinas PowerShell (CIM puro), comunicação via `%TEMP%`, elevação UAC (`RunAs`) e benchmark nativo. |
| **🏗️ Engenharia & IPC** | [[Arquitetura]] | Modelo de telemetria híbrida, fallback nativo de hardware, resiliência de inicialização v1.3.0 e offline-first. |
| **🎨 Estética & UX** | [[Design System]] | Dark Glassmorphism, paleta Cobre (`#cf663f`), Grid adaptativo de 6 colunas e modais assíncronos. |
| **📂 Diretórios & Código** | [[Estrutura de Pastas]] | Organização do repositório, mapeamento de scripts `core/` (sem DLLs de terceiros), ícones vetoriais e build portátil (1.4.0 em preparação). |
| **📦 Releases & Versões** | [[Releases]] | Histórico de lançamentos, notas da versão 1.3.0 (Obsidian Telemetry & 16 Rotinas) e changelog. |
| **📜 Histórico de Sprints** | [[Histórico de Sprints]] | Arquivo de memória das Fases 1 a 5 do `backlog.md`, preservando a Regra das 200 Linhas. |
| **🚀 Otimização de Tokens** | [[RTK Token Killer]] | Proxy CLI em Rust para compactação de saídas de terminal e economia de 80%+ de tokens no Antigravity. |

---

## 💻 As Quatro Dimensões do Aplicativo

1. **[[Funcionalidades#1-hub-de-navegação-superior|Dashboard em Tempo Real]]:** Telemetria instantânea de CPU, RAM, rede, licença digital, saúde da bateria (notebooks/desktops) e discos com fallback nativo e sensores térmicos sem processos pesados em background.
2. **[[Funcionalidades#histórico-de-performance-apexcharts|Histórico de Performance]]:** Janela rotativa dos 50 últimos diagnósticos e linha do tempo de incidentes para diagnóstico preditivo.
3. **[[Funcionalidades#gestor--desinstalador-de-aplicativos-programas|Gestor de Programas]]:** Inventário completo de aplicativos do Windows e desinstalação silenciosa sem travar a interface.
4. **[[Funcionalidades#central-avançada-de-otimização-aba-otimização|Central de Otimização]]:** 16 rotinas modulares ([[Catálogo de Rotinas]]), inicialização ágil, benchmark de disco sequencial (.NET nativo), ReTrim/Defrag, perfis de serviços, ponto de restauração one-click, limpeza WinSxS e Escudo de Segurança.

---

## 🛡️ Pilares Invioláveis do Projeto
- **Zero Executáveis de Terceiros:** Automação estritamente apoiada em utilitários e APIs legítimos da Microsoft.
- **100% Offline-First:** ApexCharts empacotado localmente, sem requisições a CDNs públicos externos.
- **Resiliência e Fallback Ativo:** Dashboard tolerante a falhas com fallback nativo imediato e proteção contra auto-deleção portátil (`-Exclude "*checkup*"`).
- **Segurança & Governança Obsidian:** Sanitização via Base64 UTF-16LE e cofre Obsidian modularizado sob a **Regra das 200 Linhas**.
