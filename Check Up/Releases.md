# 📦 Histórico de Lançamentos & Releases

Este documento consolida a evolução das versões do **Projeto CheckUP Windows**. As notas completas ficam em `RELEASE_NOTES.md` (1.4.0) e `RELEASE_NOTES - Parte 2.md` (1.3.0 e anteriores).

---

## 🚧 Versão 1.5.0 (em desenvolvimento) - *Aba Antivírus*

**Status:** código e testes com Defender simulado prontos. Falta o teste em Windows real (checklist em `backlog.md`). O `package.json` continua em 1.4.0.

- Nova aba **Antivírus** ([[Funcionalidades]]) que comanda o Microsoft Defender: proteção, verificação rápida, completa e offline, definições e ameaças.
- Pontos de atenção: ameaças permitidas, proteção desligada, verificação completa nunca feita e exclusões do Defender.
- Análise do CheckUP: detecção própria de sinais suspeitos, sem depender do antivírus.
- Segundo antivírus opcional: ClamAV, instalado pelo Winget a pedido do usuário. É a única exceção à regra de zero executáveis de terceiros.
- Nova rotina `antivirus` ([[Catálogo de Rotinas]]), sempre com UAC, e rotinas `analise` e `clamav`, sem UAC.

---

## 🏷️ Versão 1.4.0 (Versão Atual) - *Segurança de Elevação, Lote de Rotinas & Design Acessível*

**Versão:** 1.4.0 (`package.json`)  
**Status:** ✅ Concluída. Pendente de distribuição até o checklist UAC de `backlog.md` ser executado.  
**Target:** Windows 10 e Windows 11 (64-bit)  
**Build:** instalador NSIS per-machine (`CheckUP Windows Setup 1.4.0.exe`) e portátil (`CheckUP Windows 1.4.0.exe`)

### Principais Entregas
1. **🔐 Segurança e elevação ([[Arquitetura]]):**
   - Limpeza de perfil roda sem UAC. Com o app elevado, essas rotinas são recusadas (exit 6).
   - Pasta de status protegida criada pelo próprio processo elevado.
   - Cadeia de confiança do core: SHA-256 dos `.ps1` conferido antes de rotina elevada (exit 42 se adulterado).
   - Renderer isolado (`contextIsolation`, `sandbox`, sem `nodeIntegration`) com `window.checkupAPI` e canais fixos.
   - Com o app elevado, relatórios, desinstalação de programas do HKCU e rotinas de perfil ficam bloqueados, com mensagens explicativas.
2. **🧹 Limpeza e registro ([[Catálogo de Rotinas]]):**
   - Registro: scan, prévia e aplicação só dos itens aprovados. HKLM com UAC e HKCU sem UAC, cada um com backup.
   - Duplicados: só em Downloads, prévia obrigatória e envio à Lixeira.
   - Limpeza que não segue junctions e preserva caches do OneDrive e do Office.
3. **⚡ Lote e status ([[Funcionalidades]]):**
   - Várias rotinas com um só UAC, progresso real e cancelamento (exit 8).
   - Status `done`, `partial` ou `error`. Antivírus e Core Isolation lidos de verdade.
   - Economia medida pelo espaço livre antes e depois. `dns` com flush sem admin (`Clear-DnsClientCache`).
   - Modal da manutenção com resultado, motivo e tempo por etapa, e sinal de vida do processo.
   - Corrigido o exit 43 que derrubava toda rotina elevada no primeiro build da 1.4.0.
   - Abertura com 3 processos PowerShell, no lugar de 6. Otimização sem processos por clique.
4. **🎨 Design e acessibilidade ([[Design System]]):**
   - Navegação por teclado, foco visível, modais com foco preso e `prefers-reduced-motion`.
   - Fonte mínima de 11 px; cinza secundário com contraste 5,0:1.
   - Tokens únicos de cor (rgba soltos de 359 para 23), fontes e ícones locais, sidebar em trilho abaixo de 1080 px.

### ⚠️ Atenção ao atualizar
- Remova a tarefa antiga `ProjetoCheckUP_Automatico`. A nova é `CheckUP_Windows_Mensal`.
- **Não redistribua** os `.exe` 1.2.x e 1.3.0: eles empacotavam dados pessoais (histórico com nome do PC), o cofre, `.agents/` e `.vscode/`.
- O portátil não tem "Relançar como Administrador". Para rotinas de sistema, use o instalador.

---

## 🏷️ Versão 1.3.0 - *Obsidian Telemetry, 16 Granular Routines & REA Engine*

**Data de Lançamento:** 21 de Setembro de 2026  
**Status:** ✅ Arquivada  
- Expansão da aba Otimização para **16 rotinas granulares**, com o submódulo REA `core/RotinasLimpeza.ps1`.
- Saúde da bateria, perfis de serviços, ponto de restauração One-Click e limpeza de GPU Shader Cache e Delivery Optimization.
- Design Obsidian Telemetry (Google Stitch): gauge de saúde, Live Load e "Copiar Specs".
- Blindagem portátil com `-Exclude "*checkup*"`. Watchdogs de 35 s (diagnóstico) e 180 s (DISM).
- Squad de 6 agentes, com `checkup_rea`.

---

## 🏷️ Versão 1.2.0 - *Resiliência de Dashboard & Fallback Nativo*

**Data de Lançamento:** 16 de Setembro de 2026 | **Status:** ✅ Arquivada  
- Fallback nativo de hardware (`populateBasicHardwareFallback`), sem subprocessos.
- Resolução multi-caminho para `dados_atuais.json` e persistência dupla.
- Migração de `Get-WmiObject` para `Get-CimInstance` e trava de instância única.

---

## 🏷️ Versão 1.1.0 - *Benchmark Nativo & Gestor de Softwares*

**Data de Lançamento:** 04 de Setembro de 2026 | **Status:** ✅ Arquivada  
- Benchmark sequencial de disco (.NET, 100 MB).
- Gestor de aplicativos com desinstalação elevada (`RunAs`) e relatórios HTML/PDF.

---

## 🏷️ Versão 1.0.0 - *Lançamento Inicial*

**Data de Lançamento:** 01 de Setembro de 2026 | **Status:** ✅ Arquivada  
- Dashboard inicial, auditoria `core/checkup.ps1` e manutenção automatizada em 6 etapas.

---
**Navegação:** Voltar para a [[Home]] | Ver [[Catálogo de Rotinas]] | Ver [[Histórico de Sprints]] | Ver [[Funcionalidades]] | Ver [[Arquitetura]]
