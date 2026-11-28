# 📂 Estrutura de Pastas & Arquivos

Visão detalhada e atualizada da organização de diretórios e arquivos do **Projeto CheckUP Windows (1.3.0 publicada; 1.4.0 em preparação)**.

```text
Projeto CheckUP/
├── .agents/                        # Perfis e regras do Squad de 6 Agentes Autônomos
│   ├── rules/
│   │   └── antigravity-rtk-rules.md# Regra local do proxy Rust Token Killer (RTK)
│   ├── checkup_dev.md              # Agente 1: Engenheiro de Backend & PowerShell
│   ├── checkup_ui_ux.md            # Agente 2: Designer UI/UX (Obsidian Telemetry)
│   ├── checkup_qa.md               # Agente 3: Qualidade, Resiliência & Casos de Borda
│   ├── checkup_reviewer.md         # Agente 4: Revisor Arquitetural & Segurança
│   ├── checkup_doc.md              # Agente 5: Documentalista & Guardião do Obsidian
│   └── checkup_rea.md              # Agente 6: Engenharia Reversa (REA) & Algoritmos Nativos
├── Check Up/                       # Cofre oficial do Obsidian (Regra <= 200 linhas por nota)
│   ├── Home.md                     # Hub central de navegação do cofre
│   ├── Arquitetura.md              # Telemetria híbrida 0% CPU, IPC, fallback e segurança
│   ├── Catálogo de Rotinas.md      # Detalhamento das 16 rotinas, Shader Cache e EcoQoS RAM
│   ├── Design System.md            # Obsidian Telemetry (Stitch), paleta Cobre e Grid 6 col
│   ├── Estrutura de Pastas.md      # Este documento de mapeamento
│   ├── Funcionalidades.md          # Guia completo das 4 abas e módulos da interface
│   ├── Histórico de Sprints.md     # Memória arquivada das Fases 1 a 5 do backlog
│   ├── Manutenção e Scripts.md     # Arquitetura PowerShell, UAC assíncrono e Benchmark .NET
│   ├── Pixel Agents.md             # Integração com o escritório virtual em Pixel Art
│   ├── Releases.md                 # Histórico de versões (v1.0.0 a v1.3.0)
│   ├── RTK Token Killer.md         # Otimizador CLI de tokens para o Antigravity IDE
│   └── Squad Multi-Agentes.md      # Governança e pipeline dos 6 agentes oficiais
├── core/                           # Motor nativo do Windows (sem DLLs de terceiros; .ps1 em UTF-8 com BOM e CRLF)
│   ├── checkup.ps1                 # Script mestre de diagnóstico WMI/CIM (Zero Get-WmiObject)
│   ├── ExecutarRotina.ps1          # Despachante paramétrico das 16 rotinas com JSON status
│   ├── RotinasLimpeza.ps1          # Submódulo avançado REA (Navegadores, Registro, Duplicados, EcoQoS)
│   ├── PastaStatusElevada.ps1      # Pasta de status protegida para processos elevados (Onda 1)
│   ├── Ferramenta_Reparo.bat       # DESATIVADO (Onda 1)
│   ├── CriarTarefa.bat             # DESATIVADO (Onda 1)
│   ├── ExecutarCheckup.bat         # DESATIVADO (Onda 1)
│   └── Instalar_Rotina.ps1         # DESATIVADO (Onda 1); agendamento em %ProgramData%\CheckUP
├── dist/                           # Executáveis portáteis (CheckUP Windows 1.3.0.exe)
├── historico/                      # Janela rotativa dos últimos 50 diagnósticos (JSON)
├── relatorios/                     # Snapshots (dados_atuais.json) e relatórios HTML/PDF
├── scripts/                        # Automações de desenvolvimento e build
│   ├── convert-icon.js             # Conversor de ícones (.ico)
│   └── pixel_agents_bridge.js      # Bridge WebSocket para o escritório Pixel Agents
├── src/                            # Frontend da aplicação desktop (Electron Renderer)
│   ├── assets/
│   │   ├── icons/                  # Ícones vetoriais SVG (PDF, hardware, status)
│   │   └── vendor/                 # Biblioteca offline (apexcharts.min.js)
│   ├── index.html                  # Estrutura DOM das 4 abas, 16 cards e modais
│   ├── renderer.js                 # Telemetria 0% CPU, despacho de rotinas e gráficos
│   └── style.css                   # Design System Obsidian Telemetry responsivo
├── AGENTS.md                       # Governança e regras invioláveis dos 6 agentes
├── backlog.md                      # Rastreamento ativo de demandas (Fases 6, 7 e 8)
├── main.js                         # Processo principal (Main Process) do Electron
├── memory.md                       # Fonte da verdade arquitetural (v1.3.0)
├── package.json                    # Configurações Node.js, scripts e electron-builder
├── RELEASE_NOTES.md                # Notas oficiais de lançamento v1.3.0
└── README.md                       # Apresentação principal do repositório
```

---

## 🔎 Papel dos Diretórios Principais

1. **`Check Up/` (Cofre Obsidian Modular):** Base de conhecimento interconectada por `[[wikilinks]]` a partir da [[Home]], respeitando estritamente o limite de `<= 200` linhas por arquivo `.md`.
2. **`core/` (Motor Nativo PowerShell & REA):** Contém o script mestre `checkup.ps1`, o despachante `ExecutarRotina.ps1` e o submódulo `RotinasLimpeza.ps1` documentados em [[Manutenção e Scripts]] e [[Catálogo de Rotinas]].
3. **`src/` (Electron Renderer):** Implementa o [[Design System]] e todas as [[Funcionalidades]] das 4 abas.
4. **`historico/`:** Janela rotativa de diagnósticos. `relatorios/` não entra mais no pacote instalado (Onda 1). A cópia de segurança fica em `%USERPROFILE%\checkup_relatorios`.
5. **Dados protegidos:** backups de registro em `%ProgramData%\CheckUP\Backups\Registry`; tarefa agendada em `%ProgramData%\CheckUP`.

---
**Navegação:** Voltar para a [[Home]] | Ver [[Arquitetura]] | Ver [[Catálogo de Rotinas]] | Ver [[Funcionalidades]] | Ver [[Squad Multi-Agentes]]
