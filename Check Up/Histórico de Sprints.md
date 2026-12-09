⬅️ Voltar: [[Home]] | [[Releases]] | [[Funcionalidades]]

# 📜 Histórico de Sprints & Evolução Arquitetural

Este documento preserva a memória histórica das **Fases 1 a 12** do [[Home|Projeto CheckUP Windows]], mantendo o arquivo `backlog.md` da raiz enxuto e dentro da **Regra das 200 Linhas**.

---

## 🟢 Marcos Iniciais (Sprints Base 1 a 5)

1. **Gestor de Inicialização (Smart Startup Manager):**
   - Leitura e manipulação binária das chaves `StartupApproved\Run` e `StartupApproved\StartupFolder` (`0x02` Ativo, `0x03` Desativado) com switches deslizantes `.copper-switch`.
2. **Otimização de SSD (S.M.A.R.T. + TRIM):**
   - Consulta nativa via `Get-PhysicalDisk` para integridade física, barramento (NVMe/SSD/HDD) e badges dinâmicos `.smart-badge`.
3. **Limpeza Profunda Expandida (Deep Clean):**
   - Segregação visual entre `%TEMP%` e `C:\Windows\Temp` com gráfico Donut [[Design System|ApexCharts]] e `ipconfig /flushdns`.
4. **Escudo de Segurança Híbrido (Defender & Terceiros):**
   - Consulta ao namespace WMI `root/SecurityCenter2` (`AntiVirusProduct`), eliminando falsos alertas quando antivírus de terceiros assumem a proteção.
5. **Reestruturação em 4 Abas & One-Click System Repair:**
   - Implantação do Grid de 6 colunas no Dashboard, criação da aba Otimização e integração inicial de reparo SFC/DISM.

---

## 🔒 Fase 1: Segurança, Offline-First e Inicialização Suave

- **Desacoplamento de Credenciais:** Remoção de webhooks hardcoded do `core/checkup.ps1`, migrando para a variável de ambiente `$env:CHECKUP_DISCORD_WEBHOOK`.
- **Arquitetura 100% Offline-First:** Empacotamento local de `src/assets/vendor/apexcharts.min.js`, eliminando dependências de CDNs externos.
- **Inicialização Não-Bloqueante:** Remoção do disparo automático de UAC na abertura do app e redirecionamento de arquivos transitórios para `os.tmpdir()`.

---

## ⚡ Fase 2: Performance de Backend (0% CPU) & Blindagem

- **Telemetria Contínua Síncrona:** Substituição de polling PowerShell a cada 2s por APIs nativas do Node.js (`os.cpus()`, `os.totalmem()`, `os.freemem()`) e `netstat -e` (~30ms), reduzindo o uso de CPU em repouso para **~0%**.
- **Aceleração de `core/checkup.ps1`:** Redução de pings `Test-Connection`, otimização do teste de velocidade e migração de `Get-WmiObject` para `Get-CimInstance`.
- **Blindagem contra Injeção de Comandos:** Codificação Base64 UTF-16LE (`runPowerShellEncoded`) e sanitização estrita de PIDs em `killProcess`.

---

## 🎨 Fase 3: Benchmark Nativo, Relatórios HTML/PDF & Modais

- **Benchmark Sequencial de Disco (.NET):** Medição de leitura/gravação de 100 MB via `System.IO.FileStream` (`FileOptions.WriteThrough`) e `Stopwatch`, sem binários externos.
- **Exportação de Relatórios Técnicos:** Geração de relatório HTML autocontido com botão de impressão direta em PDF (`window.print()`).
- **Modais Dark Glassmorphism:** Substituição de `alert()` e `confirm()` bloqueantes por diálogos assíncronos baseados em Promises (`showConfirm`, `showAlert`).

---

## 🛡️ Fase 4 (v1.2.0): Resiliência, Fallback Nativo & Google Stitch

- **Resolução Multi-Caminho (`resolveDadosAtuaisJsonPath`):** Busca unificada de `dados_atuais.json` em 6 diretórios, com persistência dupla em `%USERPROFILE%\checkup_relatorios`.
- **Fallback Nativo (`populateBasicHardwareFallback`):** *Zero Broken State* com varredura imediata de volumes A–Z via `fs.statfsSync()` e dados de CPU/RAM/SO sem subprocessos.
- **Blindagem de `main.js`:** Proteção contra `ELECTRON_RUN_AS_NODE=1`, trava de instância única (`app.requestSingleInstanceLock()`), log em `~/checkup_app.log` e timeout de 1.5s para exibição da janela.
- **Convergência Visual Google Stitch (Obsidian Telemetry):**
  - Paleta atmosférica âmbar/cobre (`--bg-obsidian`, `--copper-primary: #cf663f`), tipografia tríade (`Space Grotesk`, `Geist`, `JetBrains Mono`), Gauge Circular SVG de Saúde (`#healthScoreCircle`), Live Load de 1s e botão One-Click **"Copiar Specs"** (`#btnCopySpecs`).
- **Governança Multi-Agentes & RTK:** Integração do [[Squad Multi-Agentes]], [[Pixel Agents]] e [[RTK Token Killer]].

---

## 🚀 Fase 5 (v1.3.0 Base): Modularização, Proteção Portátil & Expansão

- **Master Card 6 em 1 & Despachante `core/ExecutarRotina.ps1`:** Criação da execução granular não-bloqueante com feedback via Toasts e spinners individuais.
- **Blindagem contra Auto-Deleção Portátil:** Filtro obrigatório `-Exclude "*checkup*"` em limpezas de `%TEMP%` para proteger o runtime extraído em `%TEMP%\checkup-windows`.
- **Correção Semântica do Selo de Saúde:** Ajuste de `#healthPillText` para refletir `SISTEMA ESTÁVEL` / `Integridade do Sistema`, evitando confusão com falhas de telemetria.
- **Novos Subsistemas Nativos:** Limpeza de componentes `WinSxS` via DISM, módulo de Saúde da Bateria (`Win32_Battery` + `powercfg /batteryreport`), Perfis Inteligentes de Serviços (*Gamer*, *Equilibrado*, *Economia*) e Ponto de Restauração One-Click (`Checkpoint-Computer` + `rstrui.exe`).

---

## 🛡️ Fase 11 - Sprint Onda 1: Segurança de Elevação (concluída na 1.4.0)

- **Princípio:** processo elevado não lê nem grava em pasta controlada pelo usuário. Rotinas de perfil recusam rodar elevadas (exit 6).
- **Status protegido:** rotinas elevadas gravam em `%SystemRoot%\Temp\checkup-<32hex>`, criada pelo próprio processo (`core/PastaStatusElevada.ps1`).
- **Registro:** scan por padrão; apply só dos itens aprovados (SHA-256); backup em `%ProgramData%\CheckUP\Backups\Registry`.
- **Agendamento:** tarefa `CheckUP_Windows_Mensal` em `%ProgramData%\CheckUP`; `.bat` e `Instalar_Rotina.ps1` desativados.
- **Pacote:** `core/lib/` (28 DLLs) removida; Electron 44.11.6; CSP e navegação restrita.
- **Encoding:** `core/*.ps1` em UTF-8 com BOM e CRLF (PowerShell 5.1).
- **Revisão:** a Onda 1 levou **4 rodadas de revisão** e foi **fechada pelo revisor** (`checkup_reviewer`). Os itens de baixo risco (h) a (k) foram fechados na 1.4.0.

---

## 🚀 Fase 12 - Versão 1.4.0: Lote 1, Ondas 2 e 3 e correções da revisão

Esta release fecha o backlog de desenvolvimento.

- **Lote 1 (core):** remoção por handle contra corrida; `regclean -Modo applyuser` e `restorereg -Modo user` (HKCU, sem UAC, backup em `%LOCALAPPDATA%`); `-StatusReaderSid` restrito a perfil local; limpeza da pasta de status no `catch`; suíte de testes (`test:core`, `test:main`, coerência estática, smoke do Electron).
- **Cadeia de confiança:** manifesto SHA-256 do core no build; bootstrap elevado copia e confere o core em `%ProgramData%\CheckUP\core` (exit 42 e 43).
- **Onda 2 (status e desempenho):** status `done`, `partial` ou `error`; antivírus e Core Isolation reais; saúde "Sem diagnóstico" no lugar do 92 fixo; lote com um UAC e progresso real; cancelamento (exit 8); duplicados com prévia e Lixeira; economia medida; `dns -Modo flush` sem admin; TRIM no volume do sistema; benchmark sem cache. Desempenho: 6 para 3 processos PowerShell na abertura, 0 processos por clique na Otimização, sem `netstat`.
- **Onda 3 (design e acessibilidade):** foco visível, abas e perfis por teclado, modais com foco preso, `prefers-reduced-motion`, fonte mínima de 11 px, contraste do cinza (`#8f8e96`, 5,0:1), tokens em `:root`, blur da Otimização de 67 para 2, gráficos com `updateSeries`, sidebar em trilho abaixo de 1080 px.
- **Correções da revisão:** com app elevado, nada é gravado ou aberto no perfil; desinstalação HKCU bloqueada; "Relançar como Administrador" desativado no portátil; encerramento de processo confere nome, hora e PPL pelo mesmo handle; relatório salvo em `%USERPROFILE%\checkup_relatorios`.
- **Bug antigo corrigido:** `$preview` no lugar de `-Preview` nos duplicados.
- **Pendências residuais:** ver `backlog.md`, seção "Pendências residuais". O checklist manual com UAC também está em `backlog.md`.

---
**Navegação:** ⬅️ Voltar: [[Home]] | Ver [[Releases]] | Ver [[Catálogo de Rotinas]] | Ver [[Funcionalidades]]
