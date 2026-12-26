# 🛠️ Manutenção do Sistema & Scripts Nativos

O **Projeto CheckUP Windows** aciona as ferramentas oficiais do Windows de forma assíncrona e segura, cumprindo a regra inviolável de **zero executáveis de terceiros** (única exceção: o ClamAV, opcional).

> 📌 **Detalhe de cada rotina:** [[Catálogo de Rotinas]] (tabela das 16 rotinas, modos de registro, lote e códigos de saída).

---

## 📜 Scripts do Diretório `core/`

1. **`checkup.ps1`:** script mestre de auditoria com `Get-CimInstance` (zero `Get-WmiObject`). Coleta hardware, discos, vídeo, sensores via WMI/CIM, bateria (`Win32_Battery`), licença e processos pesados. Usa exit 41 se a pasta de status for recusada.
2. **`ExecutarRotina.ps1`:** despachante paramétrico das rotinas.
   - `-Rotina <dns|temp|trim|sfc|dism|winget|wupdate|shield|winsxs|battery|profile|restore|restorereg|browserclean|explorerclean|thumbclean|regclean|recyclebin|duplicates|cloudclean|driveraudit|processfreeze|lote>`
   - `-Modo` (por rotina): `flush` (dns), `user` ou `system` (temp), `apply`, `applyuser` (regclean), `user` (restorereg), `criar` ou `abrir` (restore) etc.
   - `-StatusFile` e `-StatusDirName`: telemetria JSON em tempo real, com `percent`, e pasta de status protegida.
   - `-ItemsB64` ou `-ItemsFile` + `-ItemsSha256`: itens aprovados na prévia. Hash divergente = exit 2.
   - `-Rotina lote`: várias rotinas em um processo, com um único UAC e cancelamento (exit 8).
3. **`RotinasLimpeza.ps1`:** submódulo de higienização e performance inspirado na dissecação REA do CCleaner e do Winapp2.ini. Reúne os cmdlets especializados (navegadores, Explorer, miniaturas, registro, duplicados, nuvem, drivers, EcoQoS).
4. **`PastaStatusElevada.ps1`:** cria a pasta de status protegida `%SystemRoot%\Temp\checkup-<32hex>` usada pelos processos elevados. Recusa pasta já existente, reparse point ou dono inesperado.
5. **Agendamento:** a tarefa `CheckUP_Windows_Mensal` aponta para um script em `%ProgramData%\CheckUP`, criado com `New-CheckupSecureDirectory`, com caminhos absolutos. Desativados: `Ferramenta_Reparo.bat`, `ExecutarCheckup.bat`, `CriarTarefa.bat` e `Instalar_Rotina.ps1`. A tarefa antiga `ProjetoCheckUP_Automatico` deve ser removida.

---

## 🧱 Cadeia de Confiança do Core

- `npm run manifest:core` (`scripts/gen-core-manifest.js`, roda no build) grava o SHA-256 de cada `.ps1` em `src/main/core-manifest.json`. O arquivo é gitignored e vai dentro do asar.
- Antes de uma rotina elevada, `coreTrust.js` confere o core em disco e leva os hashes no `-EncodedCommand` aprovado no UAC.
- O bootstrap elevado copia o core para `%ProgramData%\CheckUP\core`, confere de novo e só então faz o dot-source. Divergência = exit 42; pasta recusada = exit 43.

---

## 🧪 Validação, Testes & Pacote

| Comando | O que faz |
| :--- | :--- |
| `npm run validate` | `scripts/validate-qa.js`: seções 1 a 4 (sintaxe, contratos, invariantes da Onda 1 e coerência). |
| `npm run test:core` | `scripts/test-core-contracts.ps1`: contratos do core (exit 41 com pasta de status recusada, exit 2 com `-ItemsSha256` divergente e outros). |
| `npm run test:main` | `scripts/test-main-contracts.js`: contratos do processo principal. |
| `npm run test:analise` | `scripts/test-analise.ps1`: regras da análise própria com processos, tarefas e arquivos de mentira. |
| `npm run test:clamav` | `scripts/test-clamav.ps1`: rotina `clamav` com motor, assinatura e Winget simulados. Com `-RealClamScan <caminho>`, testa também o `clamscan` verdadeiro. |
| `npm run test:antivirus` | `scripts/test-antivirus.ps1`: rotina `antivirus` com o Defender simulado (limpo, ameaça, cancelamento, falha, outro antivírus, bloqueios da offline). Não verifica o PC. |
| `scripts/test-static-coherence.js` | Verificação estática de coerência do projeto. |
| `scripts/smoke-electron.js` | Sobe o Electron invisível, com `-TimeoutSec`. |
| `npm run build` | Ícone, manifesto do core e `electron-builder --win` (NSIS e portátil). |
| `npm run verify:package` | Reprova o asar com dados pessoais, arquivos internos ou fuses fora do padrão. |
| `npm run icons:subset` | Gera o subset de Material Symbols (`scripts/icons/subset-icons.py`). |

**Fuses do Electron:** `runAsNode` off, `enableNodeCliInspectArguments` off, `enableNodeOptionsEnvironmentVariable` off, integridade do asar e `onlyLoadAppFromAsar` on.

---

## ⚡ Resumo das 16 Rotinas (`core/ExecutarRotina.ps1`)

- **Rede, temporários e armazenamento:** `dns` (flush sem admin; reset com admin), `temp` (`%TEMP%`, `C:\Windows\Temp`, Delivery Optimization, GPU Shader Cache) e `trim`.
- **Integridade, imagem, pacotes e update:** `sfc`, `dism` (watchdog de 180 s), `winget`, `wupdate` e `winsxs`.
- **Higienização REA:** `browserclean`, `explorerclean`, `thumbclean` e `regclean` (scan, prévia e aplicação com backup, HKLM ou HKCU).
- **Módulos avançados:** `duplicates` (prévia e Lixeira), `cloudclean`, `driveraudit` (só leitura) e `processfreeze` (EcoQoS e RAM trimming).

---

## 🛡️ Blindagem de Temporários (`%TEMP%`) e Prevenção de Auto-Deleção Portátil

Em builds portáteis (`target: portable`), o Electron extrai o runtime em `%TEMP%\checkup-windows`.
- **Regra inviolável:** toda rotina de temporários aplica `-Exclude "*checkup*"`, para evitar erros de ICU (`Invalid file descriptor to ICU data received`).
- **Remoção item a item:** scripts gerados não usam `Remove-Item -Recurse`, porque o PS 5.1 segue junctions. Cada item é checado com a cadeia de ancestrais. `npm run validate` bloqueia o padrão proibido.

---

## ⚡ Benchmark Nativo de Armazenamento

Medição sequencial em PowerShell e .NET (`System.IO.FileStream`, `Stopwatch`), **sem cache**:
1. Cria um arquivo de 100 MB em `%LOCALAPPDATA%\CheckUP\bench`, com `try/finally` garantindo o `Dispose`.
2. Grava e lê blocos de 1 MB com `NO_BUFFERING` e `WRITE_THROUGH`, para contornar o cache do Windows.
3. Calcula MB/s e remove o arquivo ao fim.

---

## 🔐 Elevação Assíncrona (UAC) & Base64 UTF-16LE

1. **Elevação isolada:** o app abre sem UAC. Quando uma rotina elevada é pedida, o processo elevado é iniciado com `Start-Process -Verb RunAs`, sem `cmd /c`. O status volta pela pasta protegida `checkup-<32hex>` (ver [[Arquitetura]]), e não por `%TEMP%`.
2. **Sanitização:** chamadas diretas usam `runPowerShellEncoded`, que serializa o script em UTF-16LE Base64 (`-EncodedCommand`). Assim o `cmd.exe` não interpola nada.
3. **Proibições:** `icacls /T`, `.bat` previsível em `%TEMP%` seguido de RunAs e DLLs em `core/` (validadas por `npm run validate`).

---
**Navegação:** Voltar para a [[Home]] | Ver [[Catálogo de Rotinas]] | Ver [[Arquitetura]] | Ver [[Funcionalidades]] | Ver [[Squad Multi-Agentes]]
