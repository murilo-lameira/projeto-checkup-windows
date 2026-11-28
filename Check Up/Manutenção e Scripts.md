# 🛠️ Manutenção do Sistema & Scripts Nativos

Grande parte do poder e confiabilidade do **Projeto CheckUP Windows** reside em sua capacidade de acionar as ferramentas oficiais que acompanham o Windows de forma automatizada, assíncrona e segura, cumprindo a regra inviolável de **Zero Executáveis de Terceiros**.

> 📌 **Documentação Detalhada de Cada Rotina:** Consulte a nota modular **[[Catálogo de Rotinas]]** para a tabela técnica das 16 rotinas, funções de engenharia reversa (`core/RotinasLimpeza.ps1`), limpeza de GPU Shader Cache, Delivery Optimization e Working Set RAM Trimming (EcoQoS).

---

## 📜 Scripts do Diretório `core/`

1. **`checkup.ps1`:** Script mestre de auditoria 100% modernizado com `Get-CimInstance` (zero `Get-WmiObject`), garantindo compatibilidade estrita com Windows 10/11. Coleta hardware, discos lógicos, controladora de vídeo, sensores térmicos via WMI/CIM, saúde de bateria (`Win32_Battery`), licença digital e processos pesados.
2. **`ExecutarRotina.ps1`:** Despachante nativo paramétrico de rotinas granulares:
   - `-Rotina <dns|temp|trim|sfc|dism|winget|wupdate|shield|winsxs|battery|profile|restore|browserclean|explorerclean|thumbclean|regclean|recyclebin|duplicates|cloudclean|driveraudit|processfreeze>`
   - `-Modo <Equilibrado|Gamer|Economia|criar|abrir>` e `-StatusFile <caminho>`, emitindo telemetria JSON em tempo real.
3. **`RotinasLimpeza.ps1`:** Submódulo avançado de higienização e performance inspirado na dissecação técnica (REA) do CCleaner e Winapp2.ini, contendo 9 cmdlets especializados 100% nativos (veja detalhes em [[Catálogo de Rotinas]]).
4. **`PastaStatusElevada.ps1`:** Cria a pasta de status protegida (`%SystemRoot%\Temp\checkup-<32hex>`) usada pelos processos elevados. Usado por `ExecutarRotina.ps1`, `checkup.ps1` e pela manutenção elevada.
5. **Agendamento:** a tarefa `CheckUP_Windows_Mensal` aponta para um script em `%ProgramData%\CheckUP` criado com `New-CheckupSecureDirectory`, com caminhos absolutos. **Desativados na Onda 1:** `Ferramenta_Reparo.bat`, `ExecutarCheckup.bat`, `CriarTarefa.bat` e `Instalar_Rotina.ps1`. Tarefas antigas devem ser removidas.

---

## ⚡ Resumo das 16 Rotinas Granulares (`core/ExecutarRotina.ps1`)

O painel de **Opções Individuais de Melhoria** na aba [[Funcionalidades#central-avançada-de-otimização-aba-otimização|Otimização]] aciona isoladamente qualquer uma das 16 rotinas principais documentadas em [[Catálogo de Rotinas]]:

- **Rede, Temporários & Armazenamento (Cards 1 a 3):**
  - `dns` (`ipconfig /flushdns` + `netsh winsock/int ip reset`), `temp` (`%TEMP%`, `C:\Windows\Temp`, **Delivery Optimization** e **GPU Shader Cache** DirectX/NVIDIA/AMD com filtro `-Exclude "*checkup*"`) e `trim` (`Optimize-Volume -ReTrim` para SSD/NVMe ou `defrag C: /O` para HDD).
- **Integridade, Imagem, Pacotes & Update (Cards 4 a 8):**
  - `sfc` (`sfc /scannow`), `dism` (`DISM /RestoreHealth` com watchdog de 180s), `winget` (`winget upgrade --all`), `wupdate` (reinício de `wuauserv`/`cryptSvc`/`bits` e limpeza de `SoftwareDistribution`) e `winsxs` (`DISM /StartComponentCleanup /ResetBase` + limpeza WER/CBS).
- **Higienização Profunda REA (Cards 9 a 12):**
  - `browserclean` (caches e **GPU Shader Cache** Chromium/Gecko), `explorerclean` (MRU, `Recent` e Jump Lists), `thumbclean` (renovação segura de `thumbcache_*.db` e `iconcache_*.db`) e `regclean` (remoção segura de chaves órfãs `SharedDLLs`, `App Paths`, `MuiCache`, `Uninstall` validadas com `Test-Path`).
- **Módulos Avançados de Sistema & Performance (Cards 13 a 16):**
  - `duplicates` (scanner em 3 estágios: tamanho -> pre-hash 8KB -> SHA-256), `cloudclean` (caches OneDrive, Google Drive e Dropbox), `driveraudit` (falhas PnP + catálogo WHQL via COM `Microsoft.Update.Session`) e `processfreeze` (**Modo Eficiência EcoQoS**, **Working Set RAM Trimming** via `psapi!EmptyWorkingSet` e suspensão `ntdll!NtSuspendProcess`).

---

## 🛡️ Blindagem de Temporários (`%TEMP%`) e Prevenção de Auto-Deleção Portátil

Em builds portáteis (`target: portable`), o Electron descompacta o runtime em `$env:LOCALAPPDATA\Temp\checkup-windows`.
- **Regra Inviolável de Proteção:** toda rotina de limpeza de temporários aplica o filtro `-Exclude "*checkup*"` para impedir erros de ICU (`Invalid file descriptor to ICU data received`).
- **Remoção:** scripts gerados não usam `Remove-Item -Recurse` (no PS 5.1 ele segue junctions). A remoção é item a item, com checagem da cadeia de ancestrais. A validação `npm run validate` bloqueia o padrão.

---

## ⚡ Benchmark Nativo de Armazenamento (SSD & HDD)

Implementa medição sequencial de I/O de alta precisão diretamente em PowerShell e .NET nativo (`System.IO.FileStream` e `System.Diagnostics.Stopwatch`):
1. Cria um arquivo temporário de 100 MB em `$env:TEMP\checkup_bench.tmp` com bloco `try/finally` garantindo `fs.Dispose()`.
2. Grava e lê um buffer contínuo de 1 MB por 100 iterações com `FileOptions.WriteThrough` ativado (contornando cache em RAM).
3. Calcula as taxas reais em MB/s (`100 / tempoDecorridoEmSegundos`) e remove o arquivo temporário imediatamente.

---

## 🔐 Elevação Administrativa Assíncrona (UAC) & Base64 UTF-16LE

1. **Elevação Isolada (`RunAs`):** A [[Arquitetura]] inicia o Electron sem exigir UAC imediato. Quando uma rotina administrativa é solicitada, o app dispara `Start-Process -Verb RunAs`. O status é lido da pasta protegida `checkup-<32hex>` (ver [[Arquitetura]]), e não mais de `%TEMP%`. Não se usa `cmd /c` com RunAs nem `icacls /T`.
2. **Sanitização com Base64 UTF-16LE:** Chamadas diretas utilizam `runPowerShellEncoded(script, callback)`, serializando o script em `utf16le` Base64 (`-EncodedCommand`) para blindagem total contra interpolação do `cmd.exe`.

---
**Navegação:** Voltar para a [[Home]] | Ver [[Catálogo de Rotinas]] | Ver [[Arquitetura]] | Ver [[Funcionalidades]] | Ver [[Squad Multi-Agentes]]
