# 📂 Estrutura de Pastas & Arquivos

Mapeamento da organização do **Projeto CheckUP Windows (versão 1.4.0)**.

```text
Projeto CheckUP/
├── .agents/                        # Perfis e regras do Squad de agentes
│   ├── checkup_dev.md ... checkup_rea.md
│   └── rules/antigravity-rtk-rules.md
├── Check Up/                       # Cofre Obsidian (Regra <= 200 linhas por nota)
│   ├── Home.md                     # Hub central de navegação
│   ├── Arquitetura.md              # Janela isolada, processo principal, telemetria e elevação
│   ├── Catálogo de Rotinas.md      # 16 rotinas, modos de registro, lote e códigos de saída
│   ├── Design System.md            # Obsidian Telemetry, tokens, grid e acessibilidade
│   ├── Estrutura de Pastas.md      # Este documento
│   ├── Funcionalidades.md          # Guia das 5 abas e dos módulos
│   ├── Histórico de Sprints.md     # Memória das Fases 1 a 12
│   ├── Manutenção e Scripts.md     # Core PowerShell, testes, build e UAC
│   ├── Pixel Agents.md             # Escritório virtual do squad
│   ├── Releases.md                 # Histórico de versões (1.0.0 a 1.4.0)
│   ├── RTK Token Killer.md         # Proxy CLI de tokens
│   └── Squad Multi-Agentes.md      # Governança e pipeline dos agentes
├── core/                           # Motor nativo do Windows (sem DLLs de terceiros; .ps1 em UTF-8 com BOM e CRLF)
│   ├── checkup.ps1                 # Diagnóstico mestre WMI/CIM
│   ├── ExecutarRotina.ps1          # Despachante das rotinas, modo lote e cancelamento
│   ├── RotinasLimpeza.ps1          # Submódulo REA (navegadores, registro, duplicados, EcoQoS)
│   ├── AnaliseAmeacas.ps1          # Análise própria de sinais suspeitos (rotina analise)
│   ├── VerificacaoClamAv.ps1       # Segundo antivírus, ClamAV (rotina clamav)
│   ├── PastaStatusElevada.ps1      # Pasta de status protegida para processos elevados
│   ├── Ferramenta_Reparo.bat       # DESATIVADO
│   ├── CriarTarefa.bat             # DESATIVADO
│   ├── ExecutarCheckup.bat         # DESATIVADO
│   └── Instalar_Rotina.ps1         # DESATIVADO (agendamento em %ProgramData%\CheckUP)
├── dist/                           # Saída do build (instalador e portátil 1.4.0)
├── historico/                      # Janela rotativa dos últimos 50 diagnósticos (JSON)
├── relatorios/                     # Snapshots de desenvolvimento (fora do pacote instalado)
├── scripts/                        # Build, validação, testes e ponte Pixel Agents
│   ├── validate-qa.js              # npm run validate (seções 1 a 4)
│   ├── gen-core-manifest.js        # SHA-256 do core (npm run manifest:core)
│   ├── convert-icon.js             # Conversor de ícone (.ico)
│   ├── verify-package.js           # Confere o asar (npm run verify:package)
│   ├── test-core-contracts.ps1     # Contratos do core (npm run test:core)
│   ├── test-analise.ps1            # Regras da análise própria (npm run test:analise)
│   ├── test-clamav.ps1             # Rotina clamav com motor simulado (npm run test:clamav)
│   ├── test-antivirus.ps1          # Rotina antivirus com Defender simulado (npm run test:antivirus)
│   ├── test-main-contracts.js      # Contratos do processo principal (npm run test:main)
│   ├── test-static-coherence.js    # Coerência estática do projeto
│   ├── smoke-electron.js           # Sobe o Electron invisível, com timeout
│   ├── smoke-hidden-launcher.js    # Teste do lançador oculto
│   ├── icons/                      # Subset de Material Symbols (subset-icons.py)
│   └── pixel_agents_bridge.js      # Ponte WebSocket para o escritório Pixel Agents
├── src/                            # Frontend e processo principal do Electron
│   ├── main/                       # Processo principal: ps.js, routines.js, operations.js,
│   │   │                           # elevatedOps.js, programs.js, snapshot.js, telemetry.js,
│   │   │                           # audit.js, ipc.js, coreTrust.js
│   │   └── core-manifest.json      # SHA-256 do core (gerado no build; gitignored)
│   ├── renderer/                   # Interface, um módulo por área: antivirus, boot, core, acessibilidade,
│   │                               # dashboard-dados, dashboard-telemetria, dialogos, historico,
│   │                               # manutencao, perfis-bateria-agendamento, processos-otimizacao,
│   │                               # programas-relatorio, rotinas
│   ├── assets/
│   │   ├── fonts/                  # Space Grotesk, Geist e JetBrains Mono (@fontsource)
│   │   ├── icons/                  # Ícones e Material Symbols em subset
│   │   └── vendor/                 # apexcharts.min.js (offline)
│   ├── index.html                  # Estrutura DOM das 5 abas, cards e modais
│   ├── preload.js                  # window.checkupAPI (34 funções, canais fixos)
│   └── style.css                   # Design System Obsidian Telemetry
├── AGENTS.md                       # Governança e regras invioláveis (Orquestrador)
├── backlog.md                      # Backlog: pendências residuais e checklist UAC
├── CLAUDE.md                       # Instruções do projeto (Orquestrador)
├── main.js                         # Janela, navegação e ciclo de vida do Electron
├── memory.md                       # Fonte da verdade arquitetural (v1.4.0)
├── package.json                    # Scripts npm e configuração do electron-builder
├── RELEASE_NOTES.md                # Notas da 1.4.0
├── RELEASE_NOTES - Parte 2.md      # Notas da 1.3.0 e anteriores
└── README.md                       # Apresentação principal do repositório
```

---

## 🔎 Papel dos Diretórios Principais

1. **`Check Up/` (cofre Obsidian):** base de conhecimento ligada por `[[wikilinks]]` a partir da [[Home]]. Cada nota tem no máximo 200 linhas (meta 175).
2. **`core/` (motor PowerShell):** scripts que o processo principal chama. Ver [[Manutenção e Scripts]] e [[Catálogo de Rotinas]].
3. **`src/main/` (processo principal):** toda a lógica de sistema, elevação, IPC e telemetria. O renderer não acessa nada disso diretamente.
4. **`src/renderer/` (interface):** cada área da tela tem seu módulo. A aparência fica em `src/style.css` ([[Design System]]).
5. **`historico/` e `relatorios/`:** dados de desenvolvimento. Não entram no pacote instalado. Os relatórios do usuário ficam em `%USERPROFILE%\checkup_relatorios`.
6. **Dados protegidos:** backups de registro em `%ProgramData%\CheckUP\Backups\Registry` (HKLM) e `%LOCALAPPDATA%\CheckUP\Backups\RegistryUser` (HKCU); core seguro e tarefa agendada em `%ProgramData%\CheckUP`.

---
**Navegação:** Voltar para a [[Home]] | Ver [[Arquitetura]] | Ver [[Catálogo de Rotinas]] | Ver [[Funcionalidades]] | Ver [[Squad Multi-Agentes]]
