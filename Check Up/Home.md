# ⚡ Projeto CheckUP Windows - Hub Central de Documentação

Bem-vindo ao cofre oficial de documentação do **Projeto CheckUP Windows** (versão **1.4.0**).

O CheckUP é um app desktop em [[Arquitetura|Electron]] e [[Manutenção e Scripts|PowerShell nativo]], feito para auditoria de hardware, monitoramento em tempo real com **~0% de CPU**, desinstalação de programas e otimização do Windows 10 e 11. A 1.4.0 traz elevação mínima (só as rotinas de sistema pedem UAC), lote de rotinas com cancelamento, cadeia de confiança do core e a estética **Obsidian Telemetry**.

---

## 🧭 Mapa de Navegação do Cofre

| Tópico | Documento | Descrição |
| :--- | :--- | :--- |
| **👥 Squad (6 agentes)** | [[Squad Multi-Agentes]] | Agentes `dev`, `ui_ux`, `qa`, `reviewer`, `doc` e `rea`, com governança e pipeline. |
| **🏢 Escritório Virtual** | [[Pixel Agents]] | Simulação visual do squad em pixel art. |
| **✨ Funcionalidades** | [[Funcionalidades]] | Guia das 5 abas, lote, relatórios e agendamento. |
| **🧰 Catálogo de Rotinas** | [[Catálogo de Rotinas]] | As 16 rotinas, modos de registro, lote, códigos de saída e REA. |
| **🛠️ Scripts & Testes** | [[Manutenção e Scripts]] | Core PowerShell, cadeia de confiança, testes, build e UAC. |
| **🏗️ Arquitetura & Segurança** | [[Arquitetura]] | Janela isolada, processo principal, telemetria, elevação e fontes locais. |
| **🎨 Design System** | [[Design System]] | Dark Glassmorphism, tokens, grid de 6 colunas e acessibilidade. |
| **📂 Diretórios & Código** | [[Estrutura de Pastas]] | Organização do repositório e dos módulos `src/main` e `src/renderer`. |
| **📦 Releases** | [[Releases]] | Histórico de versões, com a 1.4.0 como atual. |
| **📜 Histórico de Sprints** | [[Histórico de Sprints]] | Memória das Fases 1 a 12 do `backlog.md`. |
| **🚀 Otimização de Tokens** | [[RTK Token Killer]] | Proxy CLI que reduz a saída de terminal para os agentes. |

---

## 💻 As Quatro Dimensões do Aplicativo

1. **[[Funcionalidades#1-hub-de-navegação-superior|Dashboard em Tempo Real]]:** CPU, RAM, rede, licença, bateria e discos, com fallback nativo e sem processos pesados em segundo plano.
2. **[[Funcionalidades#histórico-de-performance-apexcharts|Histórico de Performance]]:** janela rotativa dos 50 últimos diagnósticos e linha do tempo de incidentes.
3. **[[Funcionalidades#gestor--desinstalador-de-aplicativos-programas|Gestor de Programas]]:** inventário e desinstalação, com bloqueio de HKCU quando o app está elevado.
4. **[[Funcionalidades#central-avançada-de-otimização-aba-otimização|Central de Otimização]]:** 16 rotinas ([[Catálogo de Rotinas]]), modo lote com um só UAC, benchmark, TRIM, perfis de serviços e escudo de segurança.

---

## 🛡️ Pilares Invioláveis do Projeto
- **Zero executáveis de terceiros:** só ferramentas e APIs da Microsoft. Única exceção: o ClamAV, opcional.
- **100% offline-first:** ApexCharts e fontes empacotados localmente. Sem CDN.
- **Elevação mínima:** processo elevado não toca a pasta do usuário. Limpeza de perfil roda sem UAC.
- **Resiliência:** dashboard com fallback imediato e blindagem portátil contra auto-deleção (`-Exclude "*checkup*"`).
- **Segurança e governança:** comandos via Base64 UTF-16LE, core com cadeia de confiança e cofre sob a **Regra das 200 Linhas**.

---
**Pendências e checklist:** ver `backlog.md` (seções de pendências residuais e checklist UAC).
