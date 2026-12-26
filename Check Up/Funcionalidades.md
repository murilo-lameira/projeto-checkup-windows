# ✨ Funcionalidades do Sistema

O **Projeto CheckUP Windows** tem um **hub superior com 5 abas** e painéis modulares para monitorar, diagnosticar e manter o Windows 10 e 11. A interface segue o padrão [[Design System|Obsidian Telemetry]] (Dark Glassmorphism adaptado do Google Stitch).

> **Versão documentada:** 1.4.0. Detalhes de cada rotina em [[Catálogo de Rotinas]]; regras de elevação em [[Arquitetura]].

---

## 1. Hub de Navegação Superior
A interface tem quatro visões (`page-view`), navegáveis também por teclado (abas em `radiogroup`, com foco visível). A sidebar vira um trilho de 76 px abaixo de 1080 px de largura.

### 🖥️ Dashboard Integrada (Layout Stitch de 6 Colunas)
Visão executiva em tempo real, em um [[Design System#grid-system-de-6-colunas-aprimorado-layout-stitch|grid de 6 colunas fracionárias]]:

1. **🎯 Saúde Hero:** score de 0 a 100 em `Space Grotesk` (`#healthScoreNumber`), anel SVG (`#healthScoreCircle`), selo de estado (`#healthBadgeStatus`) e botão "Reavaliar" (`#btnRetest`). Sem diagnóstico, o painel mostra "Sem diagnóstico", e não um valor fixo.
2. **⚡ Sensores em Tempo Real:** amostragem de 1 s, gráfico radial ApexCharts e cards de CPU (com temperatura), RAM e SSD (S.M.A.R.T.).
3. **🌐 Rede & Conexão:** tipo de conexão, largura de banda nominal, sparkline e seletor de ping.
4. **🧹 Limpeza Profunda:** segregação entre `%TEMP%` e `C:\Windows\Temp`, gráfico Donut e botão `#btnDeepClean`.
5. **💡 Recomendações:** cartões heurísticos que levam à aba Otimização: programas no boot (`#btnRecStartup`), plano de energia (`#btnRecEnergy`) e defesa e HVCI (`#btnRecShield`).
6. **📋 Hardware & "Copiar Specs":** CPU, RAM, GPU, placa-mãe, SO e licença, com cópia para a área de transferência (`#btnCopySpecs`).
7. **🌡️ Sensores Térmicos & Uptime:** medidores via WMI/CIM e contador de tempo ligado.
8. **🔋 Bateria & Energia:** `Win32_Battery` (capacidade de projeto x carga total, desgaste e ciclos). Desktops mostram "Alimentação AC / Desktop". O relatório `powercfg /batteryreport` é gerado sob demanda.
9. **🔍 Drilldown:** processos que mais consomem RAM (com encerramento seguro) e partições de disco com status S.M.A.R.T.

---

### 📊 Histórico de Performance (ApexCharts)
- **Janela rotativa de 50 registros:** persistida em JSON local, com gráfico de CPU x RAM e linha do tempo de incidentes (causa raiz do Event Viewer).
- Com o app elevado, o histórico não é lido nem gravado no perfil (pendência registrada no backlog).

---

### 📦 Gestor & Desinstalador de Aplicativos (Programas)
- **Inventário e busca:** chaves `HKLM` (64 e 32 bits), `HKCU` e Winget, com filtro instantâneo por nome, editor ou versão.
- **Desinstalação:** disparada por `QuietUninstallString`, MSI `/quiet /norestart` ou `winget uninstall --silent`, com overlay de carregamento.
- **Regras da versão 1.4.0:**
  - Com o app elevado, a desinstalação de entradas HKCU é **bloqueada**, com a mensagem "Desinstalação Bloqueada".
  - A desinstalação de entradas HKLM segue com UAC.

---

### 🚀 Central Avançada de Otimização (Aba Otimização)

#### 👑 Master Card: Checkup & Manutenção Geral
Card panorâmico (`#btnTriggerFullMaint`) que roda a sequência de manutenção em um só lote: Rede/DNS, temporários, SFC, DISM, TRIM e Winget. As partes elevadas pedem UAC uma vez.
- **Modal de progresso:** cada etapa mostra o estado (na fila, em curso, concluída, parcial, falhou, pulada ou cancelada), o próprio tempo e o motivo do resultado, aplicados assim que a etapa termina, inclusive quando o trecho elevado nem começa (UAC recusado).
- **Painel "Agora":** última mensagem da rotina e sinal de vida. O main reenvia o status a cada ~4 s com o PID conferido; sem mensagem nova por 1 min, o painel explica que SFC, DISM e Winget ficam parados assim enquanto trabalham.
- **Eventos do lote (`runBatch`):** `segment-start`, `progress`, `heartbeat` e `segment-end`, com `finished[]` por item.

#### 🧩 Painel das 16 Rotinas Individuais
Cada rotina tem um botão próprio e um selo de risco (Seguro, Atenção ou Irreversível). As destrutivas pedem confirmação. Resumo:

1. **Rede & DNS (`#btnSingleDns`):** limpa o cache DNS sem admin; o reset de Winsock e TCP/IP pede admin e reinício.
2. **Temporários (`#btnSingleTemp`):** `%TEMP%` sem UAC; `C:\Windows\Temp` com UAC. Protege `*checkup*`.
3. **TRIM / Defrag (`#btnSingleTrim`):** volume do sistema (`Optimize-Volume -ReTrim` ou `defrag`).
4. **Integridade (`#btnSingleSfc`):** `sfc /scannow`.
5. **Imagem (`#btnSingleDism`):** `DISM /RestoreHealth`, com watchdog de 180 s.
6. **Programas (`#btnSingleWinget`):** `winget upgrade --all`.
7. **Windows Update (`#btnSingleWUpdate`):** reinicia serviços e limpa `SoftwareDistribution`.
8. **WinSxS (`#btnSingleWinSxS`):** `DISM /StartComponentCleanup /ResetBase`. Irreversível.
9. **Navegadores (`#btnSingleBrowserClean`):** só caches (HTTP, código, GPU). Cookies e senhas ficam.
10. **Explorer (`#btnSingleExplorerClean`):** histórico de uso (Recent, Jump Lists, RunMRU). Arquivos não são tocados.
11. **Miniaturas (`#btnSingleThumbClean`):** recria `thumbcache_*.db` e `iconcache_*.db`.
12. **Registro órfão (`#btnSingleRegClean`):** scan só leitura; a prévia permite aprovar itens; a aplicação grava backup antes. HKLM com UAC; HKCU sem UAC.
13. **Duplicados (`#btnSingleDupFinder`):** varre `Downloads`; mostra grupos; manda à Lixeira só o que você aprovar. Cópia mantida não pode ser aprovada.
14. **Nuvem (`#btnSingleCloudClean`):** logs e caches de OneDrive, Google Drive e Dropbox.
15. **Drivers (`#btnSingleDriverAudit`):** somente leitura: falhas PnP e catálogo WHQL.
16. **EcoQoS & RAM (`#btnSingleEcoQoS`):** prioridade Idle, Working Set trimming e suspensão nativa de processos pesados em segundo plano.

#### 🧺 Lote de Rotinas
- Selecione várias rotinas e rode em sequência, com **um só UAC** e progresso real por rotina.
- **Cancelar:** para na próxima rotina. A que já está rodando termina antes de o lote parar. Cancelar duas vezes não gera erro.
- **Resultado:** `done`, `partial` ou `error` por rotina. Lote parcial é o caso de UAC negado para parte das rotinas.

#### ⚙️ Perfis, Restauração, Debloat, Inicialização & Benchmark
- **Perfis de serviços (`.opt-services-panel`):** *Equilibrado*, *Gamer* e *Economia*, com backup reversível. A rotina `profile` exige admin (UAC).
- **Ponto de restauração (`.opt-restore-panel`):** cria o ponto (`Checkpoint-Computer`, `#btnCreateRestorePoint`). O `rstrui.exe` abre com o próprio UAC.
- **Debloat & privacidade:** switches para telemetria, Cortana, Xbox GameDVR e apps em segundo plano.
- **Inicialização:** liga e desliga itens de `StartupApproved` por switches.
- **Benchmark de disco:** leitura e escrita de 100 MB sem cache (`NO_BUFFERING` e `WRITE_THROUGH`), em `%LOCALAPPDATA%\CheckUP\bench`.
- **Escudo de segurança:** status do Defender e de antivírus de terceiros, lido via `SecurityCenter2` e Core Isolation.

---

### Aba Antivírus (Microsoft Defender)
> Em desenvolvimento para a 1.5.0. Ainda não testada em Windows real.

- **Proteção do PC:** antivírus em uso, tempo real, nuvem, data das definições e das últimas verificações. Leitura sem UAC. Se a leitura falhar, a aba avisa e não afirma que o PC está limpo.
- **Verificação rápida (`#btnAvQuick`) e completa (`#btnAvFull`):** com UAC, tempo decorrido e cancelamento. O Defender não informa percentual.
- **Verificação offline (`#btnAvOffline`):** reinicia o PC na hora e verifica fora do Windows (cerca de 15 min). Pede confirmação e é recusada com BitLocker ativo, ambiente de recuperação (WinRE) desligado, processador ARM ou Defender passivo.
- **Atualizar definições (`#btnAvUpdate`):** baixa a lista de vírus mais recente.
- **Ameaças:** lista com gravidade, situação, data e local. `#btnAvThreats` confere como Administrador; `#btnAvRemove` só aparece com ameaça ativa e pede confirmação.
- **Pontos de atenção:** avisa sobre ameaças marcadas como "Permitir" (o topo muda para "Proteção com ressalvas"), vezes em que o tempo real foi desligado nos últimos 180 dias e falta de verificação completa. Só avisa, não muda nada.
- **Exclusões do Defender:** o que ele não verifica. Aparecem depois de Conferir como Administrador.
- **Análise do CheckUP (`#btnAvAnalyze`):** segunda opinião própria, sem UAC e sem usar o antivírus. Aponta programas disfarçados, nomes falsos do Windows, comandos suspeitos que abrem sozinhos, programas sem assinatura em pastas comuns e desvios de rede. Só lê; sinal suspeito não é prova de vírus.
- **Segundo antivírus, ClamAV:** opcional e separado do Defender. Instalar (`#btnClamInstall`), verificação rápida (`#btnClamQuick`: Downloads, Área de Trabalho, Documentos, AppData Roaming, Temp e Inicializar), completa (`#btnClamFull`: discos internos) e atualizar lista (`#btnClamUpdate`). Usa cerca de 1,5 GB de memória só durante a verificação. Avisa e não apaga; o OneDrive fica de fora.
- **Outro antivírus ativo:** a aba mostra qual é e desativa os botões do Defender.

---

## 2. Relatórios, Fallback & Agendamento
- **Relatório HTML/PDF:** documento autocontido, impresso como PDF pelo sistema. Salvo em `%USERPROFILE%\checkup_relatorios`. Com o app elevado, a exportação para o perfil é **recusada** com a mensagem "Exportação Indisponível" e a orientação de abrir o app sem administrador.
- **Agendamento mensal:** tarefa `CheckUP_Windows_Mensal`, em `%ProgramData%\CheckUP`. Usa o lote `temp:system,sfc,dism,trim`. A tarefa antiga `ProjetoCheckUP_Automatico` deve ser removida pelo usuário, seguindo o aviso da UI.
- **Fallback nativo:** CPU, RAM e volumes aparecem imediatamente, antes da primeira varredura.

---
**Navegação:** Voltar para a [[Home]] | Ver [[Catálogo de Rotinas]] | Ver [[Arquitetura]] | Ver [[Design System]] | Ver [[Manutenção e Scripts]]
