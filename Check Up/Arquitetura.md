# 🏗️ Arquitetura Técnica do Sistema & Engenharia

O **Projeto CheckUP Windows** é uma aplicação desktop desenvolvida sobre o framework [Electron](https://www.electronjs.org/), integrando uma interface reativa em JavaScript/CSS com motores nativos PowerShell, WMI/CIM, COM e P/Invoke Win32 do Microsoft Windows.

---

## 🏛️ Camadas da Aplicação

```text
┌────────────────────────────────────────────────────────────────┐
│                  INTERFACE VISUAL (RENDERER)                   │
│  HTML5 + Obsidian Telemetry (Stitch) + ApexCharts (Offline)    │
│  src/index.html | src/renderer.js | src/style.css             │
└──────────────────────────────┬─────────────────────────────────┘
                               │ IPC & APIs Síncronas do Node.js
┌──────────────────────────────▼─────────────────────────────────┐
│                     MAIN PROCESS (ELECTRON)                    │
│  Ciclo de vida blindado, Single Instance Lock, shell.openPath  │
│  main.js | package.json (extraResources & build portable)      │
└──────────────────────────────┬─────────────────────────────────┘
                               │ child_process (Base64 UTF-16LE)
┌──────────────────────────────▼─────────────────────────────────┐
│               CAMADA DE SISTEMA, POWERSHELL & REA              │
│  CIM Puro (Get-CimInstance), COM, P/Invoke (psapi / ntdll)     │
│  Benchmark (.NET FileStream), 16 Rotinas Granulares, SFC, DISM │
│  core/checkup.ps1 | core/ExecutarRotina.ps1 | RotinasLimpeza   │
└────────────────────────────────────────────────────────────────┘
```

---

## ⚡ Modelo de Telemetria Híbrida (~0% CPU)

1. **Telemetria Contínua em Tempo Real (0ms de latência de processo):**
   - **Cálculo de CPU:** Delta de ticks entre amostras de `os.cpus()` (*user*, *system* e *idle*).
   - **Memória RAM:** Lida diretamente via `os.totalmem()` e `os.freemem()`.
   - **Tráfego de Rede:** Coletado em ~30ms usando `netstat -e`, eliminando a criação contínua de subprocessos PowerShell em segundo plano.
2. **Diagnóstico Profundo & Despachante de 16 Rotinas Sob Demanda:**
   - Leitura térmica via WMI/CIM (sem DLL de terceiros), S.M.A.R.T., bateria (`Win32_Battery`) e as **16 rotinas de manutenção** (detalhadas em [[Catálogo de Rotinas]]) são acionadas sob demanda via `core/ExecutarRotina.ps1` e `core/RotinasLimpeza.ps1`.
   - Inclui limpeza de **GPU Shader Cache**, **Delivery Optimization** e **Working Set RAM Trimming** (`psapi!EmptyWorkingSet`) no Modo Eficiência (EcoQoS).

---

## 🔄 Resiliência de Telemetria & Fallback Nativo (v1.2.0 – v1.3.0)

1. **Resolução Multi-Caminho (`resolveDadosAtuaisJsonPath`):**
   - Varre de forma ordenada: `relatorios/`, `core/relatorios/`, `process.cwd()/relatorios`, diretório do executável portátil, `%USERPROFILE%\checkup_relatorios` e `%TEMP%\checkup_relatorios`, garantindo persistência dupla mesmo após limpezas profundas.
2. **Fallback Nativo Instantâneo (`populateBasicHardwareFallback`):**
   - Garante *Zero Broken State* na primeira execução: mapeia CPU (`os.cpus()`), RAM total (`os.totalmem()`), edição Windows 10/11 (`os.release()`), licença digital e varredura rápida de volumes A–Z via `fs.statfsSync()` com gráficos radiais [[Design System|ApexCharts]].
3. **Blindagem Portátil Contra Auto-Deleção (`%TEMP%`):**
   - O executável portátil roda descompactado em `%TEMP%\checkup-windows`. Todas as rotinas de limpeza aplicam obrigatoriamente `-Exclude "*checkup*"` para preservar binários e DLLs em uso.

---

## 🚀 Blindagem de Inicialização & Ciclo de Vida (`main.js`)

1. **Isolamento de `ELECTRON_RUN_AS_NODE`:** Reinicia transparentemente uma instância desacoplada caso terminais ou IDEs injetem a flag.
2. **Single Instance Lock:** `app.requestSingleInstanceLock()` impede múltiplas cópias concorrentes e foca a janela ativa.
3. **Log Diagnóstico Persistente:** Registra eventos de ciclo de vida e exceções em `%USERPROFILE%\checkup_app.log`.
4. **Exibição Garantida da Janela:** Ativação no evento `ready-to-show` com fallback de segurança em `1500ms`.

---

## 🛡️ Elevação Administrativa (UAC), Segurança & Offline-First

- **Princípio da Onda 1:** processo elevado não lê nem grava em pasta controlada pelo usuário. Limpeza de perfil roda sem elevação e recusa rodar elevada (exit 6).
- **Contrato de status:** o renderer sorteia `checkup-<32 hex>` e passa só o nome e o SID do usuário. O processo elevado cria `%SystemRoot%\Temp\<nome>` com ACL (SYSTEM e Administradores: total; usuário: leitura) via `core/PastaStatusElevada.ps1`, e a apaga no fim. Recusa com exit 41 se a pasta já existir ou for reparse point.
- **Códigos de saída:** 5 = falta de admin; 6 = rotina de perfil com app elevado; 41 = pasta de status recusada; 2 = parâmetros ou itens recusados.
- **Elevação:** o app é relançado como Administrador só quando uma rotina elevada é pedida (`relaunch-as-admin`). O status volta por essa pasta protegida, não por `%TEMP%` do usuário.
- **Imunidade a Injeção de Comandos:** Argumentos dinâmicos utilizam `-EncodedCommand` em Base64 UTF-16LE e sanitização estrita.
- **100% Offline-First:** `src/assets/vendor/apexcharts.min.js` local e exportação de relatórios HTML autocontidos com impressão PDF.

---

## 👥 Governança pelos 6 Agentes Oficiais
A arquitetura é mantida pelo [[Squad Multi-Agentes]] (`checkup_dev`, `checkup_ui_ux`, `checkup_qa`, `checkup_reviewer`, `checkup_doc` e `checkup_rea`), combinando engenharia reversa nativa, auditoria contra `memory.md` e validação sintática (`npm run validate`).

---
**Navegação:** Voltar para a [[Home]] | Ver [[Catálogo de Rotinas]] | Ver [[Funcionalidades]] | Ver [[Design System]] | Ver [[Manutenção e Scripts]]
