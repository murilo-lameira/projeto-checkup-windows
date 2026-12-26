# 🏗️ Arquitetura Técnica do Sistema & Engenharia

O **Projeto CheckUP Windows** é uma aplicação desktop sobre o [Electron](https://www.electronjs.org/). A interface roda isolada, e toda operação de sistema passa por um processo principal que conversa com o PowerShell nativo, WMI/CIM, COM e P/Invoke Win32 do Windows.

> **Versão documentada:** 1.4.0. Regras travadas em `memory.md` (seções 2 e 7).

---

## 🏛️ Camadas da Aplicação

```text
┌────────────────────────────────────────────────────────────────┐
│                 RENDERER (sandbox, sem Node)                   │
│  src/index.html | src/style.css | src/renderer/*.js            │
│  Só fala com window.checkupAPI (src/preload.js)                │
└──────────────────────────────┬─────────────────────────────────┘
                               │ IPC: canais fixos (invoke) + push
┌──────────────────────────────▼─────────────────────────────────┐
│                  PROCESSO PRINCIPAL (Electron)                 │
│  main.js: janela, navegação, ciclo de vida                     │
│  src/main/: ipc.js, routines.js, operations.js, elevatedOps.js,│
│  programs.js, snapshot.js, telemetry.js, audit.js, coreTrust.js│
└──────────────────────────────┬─────────────────────────────────┘
                               │ powershell.exe (caminho absoluto, -EncodedCommand)
┌──────────────────────────────▼─────────────────────────────────┐
│                  CAMADA NATIVA (PowerShell 5.1)                │
│  core/checkup.ps1 | core/ExecutarRotina.ps1 | RotinasLimpeza   │
│  CIM (Get-CimInstance), P/Invoke (psapi, ntdll, kernel32), COM │
└────────────────────────────────────────────────────────────────┘
```

---

## 🪟 Janela e Isolamento do Renderer (`main.js`)

- **Preferências:** `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true`, `webviewTag: false`.
- **Tamanho:** 1100 x 700 inicial; mínimo **760 x 560**.
- **Navegação:** só a URL exata de `index.html` é aceita. `will-navigate` e `will-redirect` bloqueiam o resto, e `setWindowOpenHandler` nega popups.
- **Preload:** `src/preload.js` expõe **somente** `window.checkupAPI`, objeto congelado com 34 funções (33 canais `invoke` fixos e `onTelemetry`). Não existe mais `checkupBridge`.
- **Política de conteúdo (CSP):** sem domínios externos e sem `file:`.

---

## 🧭 Processo Principal (`src/main/`)

| Módulo | Responsabilidade |
| :--- | :--- |
| `ipc.js` | Checagem do remetente, validação estrita de argumentos e reserva síncrona do `jobId` antes de qualquer `await`. |
| `routines.js` | Jobs de rotinas, modo lote, progresso e cancelamento (sentinela `cancel\cancel.flag`). |
| `operations.js` / `elevatedOps.js` | Operações do perfil (sem elevação) e operações que exigem Administrador. |
| `ps.js` | Única porta de entrada para `powershell.exe`, sempre por caminho absoluto. |
| `snapshot.js` | Um PowerShell de prefetch para identidade, segurança, disco, bateria, processos, inicialização e desperdício, com cache por TTL. |
| `telemetry.js` | PowerShell persistente de telemetria, pausado com a janela oculta ou minimizada. |
| `audit.js` | Auditoria em JSONL: `%LOCALAPPDATA%\CheckUP\auditoria.jsonl`. |
| `coreTrust.js` | Cadeia de confiança do core (ver abaixo). |
| `programs.js` | Inventário e desinstalação de programas. |

---

## 🖼️ Renderer (`src/renderer/`)

Um módulo por área: `antivirus` (aba Antivírus), `boot` (inicialização), `core` (utilitários compartilhados), `acessibilidade` (foco, teclado e modais), `dashboard-dados` e `dashboard-telemetria`, `dialogos`, `historico`, `manutencao`, `perfis-bateria-agendamento`, `processos-otimizacao`, `programas-relatorio` e `rotinas`. O antigo `src/renderer.js` foi removido.

---

## ⚡ Modelo de Telemetria (~0% CPU)

1. **Contínua:** CPU por delta de `os.cpus()` e RAM por `os.totalmem()` e `os.freemem()`. Não há processo PowerShell a cada amostra. A abertura não chama mais `netstat` (Onda 2).
2. **Sob demanda:** diagnóstico (`core/checkup.ps1`), bateria, sensores e rotinas. Um PowerShell de prefetch atende a abertura, em vez de vários.
3. **Pausa:** a telemetria para com a janela minimizada ou oculta. Com a janela minimizada, nenhum processo fica ativo.

---

## 🔄 Resiliência & Fallback

- **Fallback nativo (`populateBasicHardwareFallback`):** CPU, RAM, SO e volumes A–Z (`fs.statfsSync`) aparecem antes da primeira varredura. Zero Broken State.
- **Persistência do relatório:** salvo em `%USERPROFILE%\checkup_relatorios` quando o app não está elevado. Com o app elevado, a exportação para o perfil é recusada.
- **Blindagem portátil:** o `.exe` portátil roda extraído em `%TEMP%\checkup-windows`. Toda limpeza de temporários usa `-Exclude "*checkup*"`.

---

## 🛡️ Elevação, Segurança e Cadeia de Confiança

- **Princípio:** processo elevado não lê nem grava em pasta controlada pelo usuário. Rotinas de perfil recusam rodar elevadas (exit 6).
- **Contrato de status:** o renderer sorteia `checkup-<32 hex>` e passa só o nome e o SID. O processo elevado cria `%SystemRoot%\Temp\<nome>` com ACL própria (`core/PastaStatusElevada.ps1`) e a apaga no fim. Recusa com exit 41.
- **Cadeia de confiança do core:** `npm run manifest:core` grava o SHA-256 dos `.ps1` em `src/main/core-manifest.json`. Antes de uma rotina elevada, o main confere o core em disco e leva os hashes no `-EncodedCommand` aprovado no UAC. O bootstrap elevado copia o core para `%ProgramData%\CheckUP\core` e confere antes do dot-source (exit 42 se adulterado; exit 43 se a pasta for recusada).
- **Relançamento:** `relaunch-as-admin` é recusado no portátil. No instalador, o relançamento funciona e o status volta pela pasta protegida.
- **Imunidade a injeção:** argumentos dinâmicos vão por `-EncodedCommand` (Base64 UTF-16LE), com validação estrita.
- **Códigos de saída:** 0, 1, 2, 5, 6, 8, 41, 42, 43 e 1223. Lista completa em `memory.md`, seção 7.

---

## 🔒 Offline-First & Fontes Locais

- **ApexCharts:** `src/assets/vendor/apexcharts.min.js`, empacotado localmente.
- **Fontes:** Space Grotesk, Geist e JetBrains Mono via `@fontsource`, em `src/assets/fonts/`. Não há requisição a Google Fonts.
- **Ícones:** Material Symbols em subset de ~18 KB (`npm run icons:subset`).

---

## 👥 Governança pelos 6 Agentes

A arquitetura é mantida pelo [[Squad Multi-Agentes]] (`checkup_dev`, `checkup_ui_ux`, `checkup_qa`, `checkup_reviewer`, `checkup_doc` e `checkup_rea`). O processo combina engenharia reversa nativa, auditoria contra `memory.md` e testes automatizados.

---
**Navegação:** Voltar para a [[Home]] | Ver [[Catálogo de Rotinas]] | Ver [[Funcionalidades]] | Ver [[Design System]] | Ver [[Manutenção e Scripts]]
