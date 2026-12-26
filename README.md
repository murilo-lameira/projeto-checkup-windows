# ⚡ CheckUP Windows - Dashboard de Diagnóstico & Otimização

[![Squad Multi-Agentes](https://img.shields.io/badge/Squad-6%20Agentes%20IA-cf663f?style=for-the-badge&logo=anthropic&logoColor=white)](Check%20Up/Squad%20Multi-Agentes.md)
[![Pixel Agents](https://img.shields.io/badge/Pixel%20Agents-Integrado-F59E0B?style=for-the-badge)](scripts/pixel_agents_bridge.js)
[![Versão](https://img.shields.io/badge/Versão-1.4.0-blue?style=for-the-badge)](package.json)
[![Electron](https://img.shields.io/badge/Electron-44.11.6-47848F?style=for-the-badge&logo=electron&logoColor=white)](https://electronjs.org/)
[![PowerShell Nativo](https://img.shields.io/badge/PowerShell-Zero%20Third--Party%20.exe-5391FE?style=for-the-badge&logo=powershell&logoColor=white)](core/checkup.ps1)
[![Obsidian](https://img.shields.io/badge/Obsidian-Documentado-7C3AED?style=for-the-badge&logo=obsidian&logoColor=white)](Check%20Up/Home.md)
[![Download CheckUP](https://img.shields.io/badge/Download-Executável%20Portable-22c55e?style=for-the-badge&logo=windows)](https://github.com/murilo-lameira/projeto-checkup-windows/releases/latest)

Aplicativo desktop de diagnóstico, monitoramento contínuo e manutenção para **Windows 10 e 11**. Reúne quatro áreas: **Dashboard**, **Histórico de Performance**, **Gestor de Programas** e **Central de Otimização**.

Construído sobre a estética **Obsidian Telemetry** (Dark Glassmorphism adaptado do **Google Stitch**), com acentos em cobre (`#cf663f`) e tipografia tríade (**Space Grotesk**, **Geist** e **JetBrains Mono**). É **100% offline-first**: fontes e ícones vêm empacotados, sem CDN. Consome **~0% de CPU em segundo plano** e segue a regra de **zero executáveis de terceiros**: só ferramentas que já vêm com o Windows.

Na versão **1.4.0**, o app roda com isolamento de contexto (`contextIsolation` e `sandbox`), elevação UAC restrita às rotinas que precisam dela, lote de rotinas com um único UAC e cancelamento, e cadeia de confiança que confere o core PowerShell antes de qualquer execução elevada.

---

## 📸 Telas do Aplicativo

<img width="2557" height="1389" alt="Dashboard CheckUP" src="https://github.com/user-attachments/assets/0da5dfa9-039d-4a19-bb35-48b759e1536c" />

<img width="2551" height="1387" alt="Histórico de Performance" src="https://github.com/user-attachments/assets/013670fc-d3d2-44ea-81e0-1cbc22d98aa3" />

---

## 👥 Desenvolvimento por Squad Multi-Agentes (6 Especialistas)

O projeto é mantido por um **Squad de 6 Agentes de IA**, governado por [`AGENTS.md`](AGENTS.md) e documentado no cofre Obsidian em [`Check Up/Squad Multi-Agentes.md`](Check%20Up/Squad%20Multi-Agentes.md):

| Agente | ID de Sessão | Especialidade Principal | Foco Primário |
| :--- | :--- | :--- | :--- |
| **Dev** | `checkup_dev` | Backend & Sistemas | Electron, PowerShell nativo (`.ps1`), WMI/CIM e Registro do Windows |
| **UI/UX** | `checkup_ui_ux` | Design System & Frontend | Dark Glassmorphism, ApexCharts, paleta cobre e grid de 6 colunas |
| **QA** | `checkup_qa` | Testes & Resiliência | Validação funcional, casos de borda do Windows, UAC e `npm run validate` |
| **Revisor** | `checkup_reviewer` | Arquitetura & Segurança | Auditoria contra `memory.md`, segurança e integridade |
| **Documentador** | `checkup_doc` | Obsidian & Conhecimento | Cofre (`Check Up/`), wikilinks, Regra das 200 Linhas e `backlog.md` |
| **Eng. Reversa** | `checkup_rea` | Engenharia Reversa (REA) | Dissecação técnica (CCleaner/Winapp2) e reconstrução nativa |

- **Pixel Agents:** acompanhe o squad no escritório virtual com `npm run agents:pixel` (e `npm run agents:pixel:clear` para limpar).

---

## ✨ Funcionalidades Principais

### 1. 🖥️ Dashboard Integrada (Layout de 6 Colunas)
* **Saúde do sistema:** score de 0 a 100 com anel SVG, selo de estado e ação "Reavaliar".
* **Sensores em tempo real (Live Load):** amostragem de 1 s, gráfico radial ApexCharts e cards de CPU (com temperatura), RAM e SSD.
* **Rede, recomendações, hardware e bateria:** atalhos de otimização, botão "Copiar Specs" e diagnóstico energético (`Win32_Battery` e `powercfg /batteryreport`).
* **Fallback nativo:** dados básicos de CPU, RAM e discos aparecem na hora, antes da primeira varredura profunda.

### 2. 📊 Histórico de Performance & 3. 🗑️ Gestor de Programas
* **Histórico rotativo de 50 diagnósticos:** correlação CPU x RAM e linha do tempo de incidentes do Event Viewer.
* **Desinstalador:** inventário HKLM e HKCU mais Winget, com busca instantânea. A desinstalação HKCU fica bloqueada quando o app está como Administrador.

### 4. 🚀 Central de Otimização (16 rotinas + lote)
Além do **Master Card "Checkup & Manutenção Geral"**, a aba oferece 16 rotinas independentes, detalhadas em [`Check Up/Catálogo de Rotinas.md`](Check%20Up/Catálogo%20de%20Rotinas.md):
1. **Rede & DNS (`dns`):** flush DNS (sem admin); reset de Winsock e TCP/IP (com admin).
2. **Temporários (`temp`):** `%TEMP%` (protegendo `*checkup*`), `C:\Windows\Temp`, Delivery Optimization e GPU Shader Cache.
3. **TRIM / Defrag (`trim`):** `Optimize-Volume -ReTrim` (SSD) ou `defrag` (HDD) no volume do sistema.
4. **Integridade (`sfc`)** e 5. **Imagem (`dism`):** `sfc /scannow` e `DISM /RestoreHealth`.
6. **Programas (`winget`)** e 7. **Windows Update (`wupdate`).**
8. **WinSxS (`winsxs`):** `DISM /StartComponentCleanup /ResetBase`.
9. **Navegadores (`browserclean`)**, 10. **Explorer (`explorerclean`)** e 11. **Miniaturas (`thumbclean`).**
12. **Registro órfão (`regclean`):** scan, prévia e aplicação só dos itens aprovados, com backup; HKLM com UAC e HKCU sem UAC.
13. **Duplicados (`duplicates`):** prévia em Downloads; aprovados vão para a Lixeira.
14. **Nuvem (`cloudclean`)**, 15. **Drivers (`driveraudit`)** e 16. **EcoQoS e RAM (`processfreeze`).**
* **Lote:** execute várias rotinas em sequência com um único UAC, progresso real e botão de cancelar.
* **Também na aba:** perfis de serviços (*Gamer*, *Equilibrado*, *Economia*), ponto de restauração, debloat, gestor de inicialização, benchmark de disco e escudo de segurança.

### 5. 🛡️ Antivírus (em desenvolvimento para a 1.5.0)
* **Comanda o Microsoft Defender:** estado da proteção, verificação rápida e completa (com cancelar), atualização das definições, lista e remoção de ameaças com confirmação.
* **Pontos de atenção:** ameaças permitidas, proteção desligada nos últimos meses, falta de verificação completa e exclusões do Defender.
* **Análise do CheckUP:** procura sinais suspeitos por conta própria, sem depender do antivírus e sem alterar nada.
* **ClamAV (opcional):** segundo antivírus, instalado pela aba com o Winget. Verificação rápida e completa com lista de vírus própria; avisa e não apaga.
* **Verificação offline:** reinicia o PC na hora. É recusada com BitLocker ativo ou ambiente de recuperação desligado.

### 6. 📑 Relatórios HTML/PDF
* Relatório autocontido, com impressão em PDF pelo sistema. Com o app como Administrador, a exportação para o perfil é recusada; o arquivo é salvo em `%USERPROFILE%\checkup_relatorios` quando permitido.

---

## 📂 Estrutura do Repositório

```text
Projeto CheckUP/
├── .agents/                   # Perfis dos agentes do squad e regras RTK
├── Check Up/                  # Cofre Obsidian (Home, Arquitetura, Funcionalidades, Catálogo, etc.)
├── core/                      # Motor PowerShell nativo (sem DLLs de terceiros)
│   ├── checkup.ps1            # Diagnóstico mestre WMI/CIM
│   ├── ExecutarRotina.ps1     # Despachante das rotinas, modo lote e cancelamento
│   ├── RotinasLimpeza.ps1     # Submódulo REA (navegadores, registro, duplicados, EcoQoS)
│   ├── AnaliseAmeacas.ps1     # Análise própria de sinais suspeitos
│   ├── VerificacaoClamAv.ps1  # Segundo antivírus (ClamAV)
│   ├── PastaStatusElevada.ps1 # Pasta de status protegida para processos elevados
│   └── *.bat / Instalar_*.ps1 # Launchers antigos, desativados
├── scripts/                   # Validação (validate-qa.js), testes, manifesto do core e build
├── src/
│   ├── main/                  # Processo principal: PowerShell, rotinas, IPC, telemetria, auditoria
│   ├── renderer/              # Interface: um módulo por área (dashboard, otimização, rotinas, etc.)
│   ├── assets/                # Fontes locais (@fontsource), ícones e apexcharts offline
│   ├── index.html             # Estrutura das 5 abas e modais
│   ├── preload.js             # window.checkupAPI (canais fixos)
│   └── style.css              # Design System Obsidian Telemetry
├── main.js                    # Processo principal do Electron (janela, navegação, ciclo de vida)
├── backlog.md                 # Backlog (pendências residuais e checklist UAC)
├── memory.md                  # Fonte da verdade de arquitetura e regras
├── RELEASE_NOTES.md           # Notas da 1.4.0 (versões anteriores na Parte 2)
└── README.md                  # Este documento
```

---

## 💻 Como Usar & Desenvolvimento Local

- **Instalador (recomendado):** `CheckUP Windows Setup 1.4.0.exe`, instalado em Program Files com UAC.
- **Portátil:** `CheckUP Windows 1.4.0.exe`, disponível em [Releases](https://github.com/murilo-lameira/projeto-checkup-windows/releases/latest). O botão "Relançar como Administrador" fica desativado nele; para as rotinas de sistema, o instalador é o caminho recomendado.
- **Desenvolvedor:** Windows 10 ou 11 (64-bit), Node.js 20+ e PowerShell 5.1+.

```bash
npm install              # 1. Instalar dependências
npm run validate         # 2. Validação estática (seções 1 a 4)
npm run test:core        # 3. Testes do core PowerShell
npm run test:main        # 4. Testes do processo principal
npm run test:analise     # 5. Testes da análise própria
npm run test:antivirus   # 6. Testes da rotina antivirus (Defender simulado)
npm run test:clamav      #    Testes da rotina clamav (motor simulado)
npm start                # 7. Iniciar em modo de desenvolvimento
npm run build            # 8. Gerar instalador e portátil em dist/ (com manifesto do core)
npm run verify:package   # 9. Conferir o asar gerado (dados pessoais e fuses)
```

---

## 🛡️ Regras Invioláveis & Licença

1. **Zero executáveis de terceiros:** só APIs e binários nativos do Windows. Única exceção: o ClamAV, instalado pelo Winget só se você pedir.
2. **Comandos seguros:** PowerShell via `-EncodedCommand` (Base64 UTF-16LE), imune a injeção pelo `cmd.exe`.
3. **Elevação mínima:** processo elevado não lê nem grava na pasta do usuário; limpeza de perfil roda sem UAC.
4. **Cofre sincronizado:** `Check Up/*.md` interligado por `[[wikilinks]]`, com no máximo 200 linhas por nota.

Distribuído sob a licença **MIT**.
