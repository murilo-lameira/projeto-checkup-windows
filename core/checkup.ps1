# Execução ELEVADA (pelo app): -StatusDirName "checkup-<32 hex>" + -StatusReaderSid <SID do usuário>.
# O processo elevado NÃO lê nem grava no perfil nem na pasta do app: grava dados_atuais.json,
# historico_registro.json (só o registro novo) e, por último, concluido.json na pasta
# protegida %SystemRoot%\Temp\<nome> (PastaStatusElevada.ps1). O renderer (não elevado) copia
# para %USERPROFILE%\checkup_relatorios e mescla o histórico. A pasta é apagada ~3 s depois.
# Exit 41 = pasta de status recusada (nada foi coletado nem gravado).
# Sem -StatusDirName: comportamento legado (grava em relatorios\, historico\ e no perfil).
param(
    [string]$StatusDirName = "",
    [string]$StatusReaderSid = ""
)

$OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$script:ElevatedOutDir = $null
if (-not [string]::IsNullOrWhiteSpace($StatusDirName)) {
    try {
        $isAdminDiag = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
        if (-not $isAdminDiag) { throw "-StatusDirName só vale para processo elevado" }
        $statusLib = Join-Path $PSScriptRoot "PastaStatusElevada.ps1"
        if (-not [IO.File]::Exists($statusLib)) { throw "PastaStatusElevada.ps1 não encontrado" }
        . $statusLib
        $script:ElevatedOutDir = New-CheckupElevatedStatusDir -Name $StatusDirName -ReaderSid $StatusReaderSid
    } catch {
        [Console]::Out.WriteLine(([PSCustomObject]@{ status = "error"; exitCode = 41; msg = "Pasta de status protegida recusada: $($_.Exception.Message)" } | ConvertTo-Json -Compress))
        exit 41
    }
}

# Daqui até o fim: o finally apaga a pasta protegida (modo elevado) em qualquer saída.
try {

$reportsDir = "$PSScriptRoot\..\relatorios"
if (-not $script:ElevatedOutDir) {
    try { if (-not (Test-Path $reportsDir)) { New-Item -ItemType Directory -Path $reportsDir -Force -ErrorAction SilentlyContinue | Out-Null } } catch {}
}

$os = Get-CimInstance Win32_OperatingSystem
$cs = Get-CimInstance Win32_ComputerSystem
$cpus = @(Get-CimInstance Win32_Processor)
$cpu = $cpus | Select-Object -First 1
$board = Get-CimInstance Win32_BaseBoard | Select-Object -First 1

$computerName = $env:COMPUTERNAME
$lastBoot = $os.LastBootUpTime
$uptimeSpan = (Get-Date) - $lastBoot
$uptimeStr = "{0} dias, {1} horas, {2} minutos" -f $uptimeSpan.Days, $uptimeSpan.Hours, $uptimeSpan.Minutes

$bootTimeStr = "N/A"
try {
    $bootEvent = Get-WinEvent -FilterHashtable @{LogName='Microsoft-Windows-Diagnostics-Performance'; Id=100} -MaxEvents 1 -ErrorAction SilentlyContinue
    if ($bootEvent) {
        $xml = [xml]$bootEvent.ToXml()
        $bootDurationMs = $xml.Event.EventData.Data | Where-Object { $_.Name -eq 'BootTime' } | Select-Object -ExpandProperty '#text'
        if ($bootDurationMs) { $bootTimeStr = "$([math]::Round([int]$bootDurationMs / 1000, 1)) segundos" }
    }
} catch {}

$cpuName = $cpu.Name
$cpuCores = $cpu.NumberOfCores
$cpuLogical = $cpu.NumberOfLogicalProcessors
$motherboardInfo = "$($board.Manufacturer) $($board.Product)"

$batteryInfo = "Não aplicável (Desktop)"
try {
    $battStatic = Get-CimInstance -Namespace root\wmi -ClassName BatteryStaticData -ErrorAction SilentlyContinue | Select-Object -First 1
    $battFull = Get-CimInstance -Namespace root\wmi -ClassName BatteryFullChargedCapacity -ErrorAction SilentlyContinue | Select-Object -First 1
    
    if ($battStatic -and $battFull -and $battStatic.DesignedCapacity -gt 0) {
        $design = $battStatic.DesignedCapacity
        $full = $battFull.FullChargedCapacity
        $healthPct = [math]::Round(($full / $design) * 100, 1)
        $batteryInfo = "$healthPct% de Vida Útil ($full mWh / $design mWh)"
    } elseif (Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue) {
        $batteryInfo = "Bateria detectada (leitura de desgaste não suportada pelo modelo)"
    }
} catch {}

$licenseInfo = "Desconhecida"
try {
    $winLicense = Get-CimInstance SoftwareLicensingProduct -Filter "PartialProductKey IS NOT NULL" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($winLicense) {
        $channel = "Desconhecido"
        if ($winLicense.Description -match "OEM") { $channel = "OEM (Fábrica)" }
        elseif ($winLicense.Description -match "RETAIL") { $channel = "Digital (Comprada/Vinculada)" }
        elseif ($winLicense.Description -match "VOLUME") { $channel = "Volume / KMS (Empresarial ou Ativador)" }
        
        $status = if ($winLicense.LicenseStatus -eq 1) { "Ativado ✅" } else { "Não Ativado/Expirado ❌" }
        $licenseInfo = "$status - Tipo: $channel"
    }
} catch {}

$remoteApps = @("AnyDesk", "TeamViewer", "RustDesk", "tv_w32", "tvnserver")
$activeRemote = @()
foreach ($app in $remoteApps) {
    if (Get-Process -Name $app -ErrorAction SilentlyContinue) {
        $activeRemote += $app
    }
}

$totalRamGB = [math]::Round($cs.TotalPhysicalMemory / 1GB, 0)
$freeRamGB = [math]::Round($os.FreePhysicalMemory / 1MB, 2)
$usedRamGB = [math]::Round($totalRamGB - $freeRamGB, 2)
$ramUsagePercent = [math]::Round(($usedRamGB / $totalRamGB) * 100, 1)

$ramModules = Get-CimInstance Win32_PhysicalMemory
$rawManufacturer = ($ramModules | Select-Object -ExpandProperty Manufacturer -ErrorAction SilentlyContinue | Select-Object -Unique)
$rawPartNumber = ($ramModules | Select-Object -ExpandProperty PartNumber -ErrorAction SilentlyContinue | Select-Object -Unique)

$ramManufacturer = "Desconhecido"
if ($rawManufacturer -and $rawManufacturer -ne "Undefined" -and $rawManufacturer -ne "Unknown" -and $rawManufacturer -ne "0000" -and $rawManufacturer.Trim() -ne "") {
    $ramManufacturer = $rawManufacturer -join " / "
} elseif ($rawParts = ($rawPartNumber | Where-Object { $_ -and $_.Trim() -ne "" })) {
    $ramManufacturer = ($rawParts -join " / ").Trim()
}

$speeds = $ramModules | Select-Object -ExpandProperty ConfiguredClockSpeed -ErrorAction SilentlyContinue
if (-not $speeds) { $speeds = $ramModules | Select-Object -ExpandProperty Speed -ErrorAction SilentlyContinue }
$ramSpeed = ($speeds | Sort-Object -Unique) -join " / "
if (-not $ramSpeed) { $ramSpeed = "Desconhecida" }

$cpuLoad = ($cpus | Measure-Object -Property LoadPercentage -Average).Average
if ($null -eq $cpuLoad) { $cpuLoad = 0 }

# =========================================================
# === CAPTURA DE TEMPERATURA 100% NATIVA (WMI/CIM) ========
# === Regra Inviolável #1: Zero Binários/DLLs de Terceiros =
# =========================================================
$cpuTemp = "N/A"
$diskTempStr = "N/A"
$script:gpuTempStr = "N/A"

# 1. Coleta nativa WMI/CIM para CPU (MSAcpi e Zonas Térmicas)
try {
    $thermal = Get-CimInstance -Namespace root\wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($thermal -and $thermal.CurrentTemperature) {
        $tempCelsius = [math]::Round(($thermal.CurrentTemperature / 10) - 273.15, 1)
        if ($tempCelsius -gt 0 -and $tempCelsius -lt 120) { $cpuTemp = "$tempCelsius °C" }
    }
} catch {}

if ($cpuTemp -eq "N/A") {
    try {
        $thermalZones = Get-CimInstance -ClassName Win32_PerfFormattedData_Counters_ThermalZoneInformation -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($thermalZones) {
            $rawT = if ($thermalZones.HighPrecisionTemperature) { $thermalZones.HighPrecisionTemperature / 10.0 } elseif ($thermalZones.Temperature) { $thermalZones.Temperature / 10.0 } else { $null }
            if ($rawT) {
                $tempCelsius = [math]::Round($rawT - 273.15, 1)
                if ($tempCelsius -gt 0 -and $tempCelsius -lt 120) { $cpuTemp = "$tempCelsius °C" }
            }
        }
    } catch {}
}

# 2. Coleta nativa para Armazenamento (PhysicalDisk e StorageReliabilityCounter)
try {
    $physDisksForTemp = Get-PhysicalDisk -ErrorAction SilentlyContinue
    if ($physDisksForTemp) {
        foreach ($pd in $physDisksForTemp) {
            try {
                $rel = $pd | Get-StorageReliabilityCounter -ErrorAction SilentlyContinue
                if ($rel -and $rel.Temperature -and $rel.Temperature -gt 0 -and $rel.Temperature -lt 125) {
                    $diskTempStr = "$($rel.Temperature) °C"
                    break
                }
            } catch {}
        }
    }
} catch {}

if ($diskTempStr -eq "N/A") {
    try {
        $tempVal = (Get-StorageReliabilityCounter -ErrorAction SilentlyContinue | `
            Where-Object { $_.Temperature -and $_.Temperature -gt 0 -and $_.Temperature -lt 125 } | Select-Object -ExpandProperty Temperature -First 1)
        if ($tempVal) { $diskTempStr = "$tempVal °C" }
    } catch {}
}

# 3. Telemetria nativa WMI/CIM de GPU (com fallback limpo "N/A")
try {
    # Consulta a instâncias de contadores WMI nativos sem dependência de executáveis de terceiros
    $gpuEngine = Get-CimInstance -ClassName Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -ErrorAction SilentlyContinue | Select-Object -First 1
    # Mantém fallback limpo caso sensores proprietários não estejam expostos via CIM padrão
} catch {}

$rawLogicalDisks = @(Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3")
$logicalDisks = $rawLogicalDisks | ForEach-Object {
    $totalGB = [math]::Round($_.Size / 1GB, 2)
    $freeGB = [math]::Round($_.FreeSpace / 1GB, 2)
    $usedGB = [math]::Round($totalGB - $freeGB, 2)
    $usedPercent = if ($totalGB -gt 0) { [math]::Round(($usedGB / $totalGB) * 100, 1) } else { 0 }
    [PSCustomObject]@{ DeviceID = $_.DeviceID; TotalGB = $totalGB; FreeGB = $freeGB; UsedPercent = $usedPercent }
}

$physicalDisks = try { Get-PhysicalDisk -ErrorAction SilentlyContinue } catch { @() }

$rawGpus = @(Get-CimInstance Win32_VideoController)
$gpus = $rawGpus | ForEach-Object {
    $vramGB = "N/A"
    if ($_.AdapterRAM -and $_.AdapterRAM -gt 0) { $vramGB = [math]::Round($_.AdapterRAM / 1GB, 0) }
    if ($_.Name -like "*6650*" -or $_.Name -like "*6700*" -or $_.Name -like "*6800*") { $vramGB = 8 }
    [PSCustomObject]@{ Name = $_.Name; VRAM = "$vramGB"; Resolution = "$($_.CurrentHorizontalResolution) x $($_.CurrentVerticalResolution)" }
}

$internetStatus = Test-Connection -ComputerName "8.8.8.8" -Count 2 -Quiet -ErrorAction SilentlyContinue
$netStatusText = if ($internetStatus) { "Online" } else { "Offline" }
$speedText = "N/A"
$avgLatency = 0
$loss = 0
$dnsInfo = "N/A"
$gw = "N/A"

try {
    $netCfg = Get-CimInstance Win32_NetworkAdapterConfiguration -Filter "IPEnabled = True" -ErrorAction SilentlyContinue | Where-Object { $_.DefaultIPGateway } | Select-Object -First 1
    if ($netCfg) {
        if ($netCfg.DefaultIPGateway) { $gw = [string]$netCfg.DefaultIPGateway[0] }
        if ($netCfg.DNSServerSearchOrder) { $dnsInfo = ($netCfg.DNSServerSearchOrder | Select-Object -First 2) -join ", " }
    }
} catch {}

if ($internetStatus) {
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $req = [System.Net.HttpWebRequest]::Create("https://speed.cloudflare.com/__down?bytes=500000")
        $req.Timeout = 3500
        $req.ReadWriteTimeout = 3500
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        $resp = $req.GetResponse()
        $stream = $resp.GetResponseStream()
        $buffer = New-Object byte[] 65536
        $totalRead = 0
        while (($read = $stream.Read($buffer, 0, $buffer.Length)) -gt 0) {
            $totalRead += $read
        }
        $sw.Stop()
        $resp.Close()
        if ($sw.Elapsed.TotalSeconds -gt 0 -and $totalRead -gt 0) {
            $mbps = [math]::Round((($totalRead * 8) / 1000000) / $sw.Elapsed.TotalSeconds, 1)
            $speedText = "$mbps Mbps"
        }
    } catch { $speedText = "Falha no teste" }

    $pingTest = Test-Connection -ComputerName "8.8.8.8" -Count 2 -ErrorAction SilentlyContinue
    if ($pingTest) {
        $received = ($pingTest | Where-Object { $_.Status -eq 'Success' -or $_.ReplySize -gt 0 -or $_.ResponseTime -ge 0 }).Count
        $loss = ((2 - $received) / 2) * 100
        $avgLatency = [math]::Round(($pingTest | Measure-Object -Property ResponseTime -Average -ErrorAction SilentlyContinue).Average, 0)
    }
}

$antivirus = try {
    $avQuery = (Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntivirusProduct -ErrorAction SilentlyContinue).displayName
    if ($avQuery -is [array]) {
        $thirdParty = $avQuery | Where-Object { $_ -and $_ -notlike '*Windows Defender*' } | Select-Object -First 1
        if ($thirdParty) { $thirdParty } else { $avQuery[0] }
    } elseif ($avQuery) {
        $avQuery
    } else {
        "Windows Defender"
    }
} catch { "Windows Defender" }
if (-not $antivirus) { $antivirus = "Windows Defender" }
$firewall = if ((Get-NetFirewallProfile -ErrorAction SilentlyContinue | Where-Object Enabled -eq $true)) { "Ativo" } else { "Inativo" }

$recentErrors = try {
    Get-WinEvent -FilterHashtable @{LogName='System'; Level=1,2; StartTime=(Get-Date).AddDays(-1)} -MaxEvents 10 -ErrorAction SilentlyContinue | 
    Where-Object { $_.ProviderName -ne "Microsoft-Windows-DistributedCOM" -and $_.Id -ne 10016 } | Select-Object -First 6
} catch { @() }

$errorRecords = @()
if ($recentErrors) {
    foreach ($err in $recentErrors) {
        $msg = if ($err.Message) { $err.Message } else { "Sem descrição adicional" }
        $errorRecords += [PSCustomObject]@{
            DataHora = $err.TimeCreated.ToString("dd/MM/yyyy HH:mm:ss")
            Fonte = $err.ProviderName
            Id = $err.Id
            Mensagem = $msg
        }
    }
}

$healthIssues = @()
$healthWarnings = @()

try {
    $latestHotFix = Get-CimInstance -ClassName Win32_QuickFixEngineering -ErrorAction SilentlyContinue | Where-Object InstalledOn | Sort-Object InstalledOn -Descending | Select-Object -First 1
    if (-not $latestHotFix -or ((Get-Date) - [datetime]$latestHotFix.InstalledOn).Days -gt 45) {
        $healthWarnings += "Atualizações do Windows podem estar pendentes. Verifique o Windows Update."
    }
} catch {}

if ($ramUsagePercent -gt 85) { $healthWarnings += "Uso de Memória RAM elevado ($($ramUsagePercent)%). Dica: Feche abas do navegador ou considere um upgrade de memória." }
if ($cpuLoad -gt 80) { $healthWarnings += "Uso de Processador (CPU) elevado ($($cpuLoad)%). Dica: Verifique se há atualizações rodando em segundo plano no Gerenciador de Tarefas." }

foreach ($disk in $logicalDisks) {
    if ($disk.UsedPercent -gt 90) {
        $healthIssues += "Disco $($disk.DeviceID) com espaço livre crítico ($($disk.FreeGB) GB restantes). Risco de travamentos no Windows."
    } elseif ($disk.UsedPercent -gt 80) {
        $healthWarnings += "Disco $($disk.DeviceID) atingindo a capacidade máxima ($($disk.FreeGB) GB livres). Recomenda-se realizar uma limpeza de arquivos temporários."
    }
}

foreach ($pdisk in $physicalDisks) {
    if ($pdisk.HealthStatus -and $pdisk.HealthStatus -ne "Healthy") {
        $healthIssues += "Atenção no Disco Físico $($pdisk.FriendlyName): Saúde reporta status '$($pdisk.HealthStatus)'. Faça backup dos seus arquivos urgentemente!"
    }
}

if (-not $internetStatus) {
    $healthWarnings += "Sem conexão ativa com a Internet (Ping falhou). Algumas verificações podem estar incompletas."
}

$statusBadgeText = "SISTEMA SAUDÁVEL"
if ($healthIssues.Count -gt 0) {
    $statusBadgeText = "PROBLEMAS DETECTADOS"
} elseif ($healthWarnings.Count -gt 0) {
    $statusBadgeText = "ALERTAS DE ATENÇÃO"
}

$historyDir = "$PSScriptRoot\..\historico"
if (-not $script:ElevatedOutDir) {
    try { if (-not (Test-Path $historyDir)) { New-Item -ItemType Directory -Path $historyDir -Force -ErrorAction SilentlyContinue | Out-Null } } catch {}
}

$historyRecord = [PSCustomObject]@{
    DataHora        = (Get-Date -Format "yyyy-MM-dd HH:mm:ss")
    Computador      = $computerName
    CPU_Load        = $cpuLoad
    CPU_Temp        = $cpuTemp
    Disk_Temp       = $diskTempStr
    RAM_Usage_Pct   = $ramUsagePercent
    RAM_Used_GB     = $usedRamGB
    RAM_Total_GB    = $totalRamGB
    Boot_Time       = $bootTimeStr
    Internet_Status = $internetStatus
    Ping_Avg_ms     = $avgLatency
    Packet_Loss     = $loss
    Erros_Qtd       = @($errorRecords).Count
    Status_Saude    = $statusBadgeText
}

if ($script:ElevatedOutDir) {
    # Modo elevado: só o registro novo; a mescla com o histórico (últimos 50) é feita pelo renderer
    try {
        Write-CheckupElevatedStatusFile -StatusDir $script:ElevatedOutDir -FileName 'historico_registro.json' -Content ($historyRecord | ConvertTo-Json -Depth 5 -Compress)
    } catch {}
} else {
$jsonHistoryPath = "$historyDir\historico_checkup.json"
$userHistoryPath = Join-Path $env:USERPROFILE "checkup_relatorios\historico_checkup.json"
$historyList = [System.Collections.Generic.List[PSCustomObject]]::New()

$sourceHistoryPath = if (Test-Path $jsonHistoryPath) { $jsonHistoryPath } elseif (Test-Path $userHistoryPath) { $userHistoryPath } else { $null }
if ($sourceHistoryPath) {
    try {
        $loadedData = Get-Content $sourceHistoryPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($loadedData) { foreach ($item in $loadedData) { [void]$historyList.Add($item) } }
    } catch {}
}

[void]$historyList.Add($historyRecord)

# === TRAVA NOS ÚLTIMOS 50 REGISTROS ===
while ($historyList.Count -gt 50) {
    $historyList.RemoveAt(0)
}

$historyJson = $historyList | ConvertTo-Json -Depth 5
try {
    if (-not (Test-Path $historyDir)) { New-Item -ItemType Directory -Path $historyDir -Force -ErrorAction SilentlyContinue | Out-Null }
    $historyJson | Out-File $jsonHistoryPath -Encoding utf8 -Force
} catch {}
try {
    $userRelatoriosDir = Split-Path $userHistoryPath
    if (-not (Test-Path $userRelatoriosDir)) { New-Item -ItemType Directory -Path $userRelatoriosDir -Force | Out-Null }
    $historyJson | Out-File $userHistoryPath -Encoding utf8 -Force
} catch {}
}

$discordWebhookUrl = if ($env:CHECKUP_DISCORD_WEBHOOK) { $env:CHECKUP_DISCORD_WEBHOOK } else { "" }
if ($discordWebhookUrl -ne "" -and $healthIssues.Count -gt 0) {
    $alertBody = @{ content = "🚨 **ALERTA CRÍTICO DE SISTEMA - $computerName** 🚨`n" + ($healthIssues -join "`n") } | ConvertTo-Json
    try { Invoke-RestMethod -Uri $discordWebhookUrl -Method Post -Body $alertBody -ContentType 'application/json' -ErrorAction SilentlyContinue } catch {}
}

$topProcs = Get-Process | Sort-Object WorkingSet -Descending | Select-Object -First 5
$procArray = @()
foreach ($p in $topProcs) {
    $procArray += [PSCustomObject]@{ Nome = $p.Name; PID = $p.Id; RAM = [math]::Round($p.WorkingSet / 1MB, 1) }
}

$diskArray = @()
foreach ($d in $rawLogicalDisks) {
    $livre = [math]::Round($d.FreeSpace / 1GB, 1)
    $total = [math]::Round($d.Size / 1GB, 1)
    $usoPercent = if ($total -gt 0) { [math]::Round((($total - $livre) / $total) * 100, 1) } else { 0 }
    $diskArray += [PSCustomObject]@{ Drive = $d.DeviceID; Uso = "$usoPercent%"; Livre = "$livre GB"; Total = "$total GB" }
}

$gpuInfo = $rawGpus | Select-Object -First 1
$gpuDetails = $gpus | Select-Object -First 1

$dashboardPayload = [PSCustomObject]@{
    Sistema = [PSCustomObject]@{ 
        OS = if ($os.Caption) { $os.Caption.Replace("Microsoft ", "") } else { "Windows" } 
        Uptime = $uptimeStr
        Licenca = $licenseInfo
        Bateria = $batteryInfo 
    }
    PlacaMae = $motherboardInfo
    Processador = [PSCustomObject]@{ 
        Nome = $cpuName
        Nucleos = $cpuCores
        Threads = $cpuLogical
        Load = $cpuLoad
        Temp = $cpuTemp 
        TempDisco = $diskTempStr
    }
    Memoria = [PSCustomObject]@{ 
        Total = $totalRamGB
        Uso = $usedRamGB
        Percent = $ramUsagePercent
        Velocidade = $ramSpeed
        Fabricante = $ramManufacturer
    }
    GPU = [PSCustomObject]@{
        Nome = if ($gpuInfo.Name) { $gpuInfo.Name } else { "N/A" }
        Driver = if ($gpuInfo.DriverVersion) { $gpuInfo.DriverVersion } else { "N/A" }
        VRAM = if ($gpuDetails.VRAM) { $gpuDetails.VRAM } else { "N/A" }
        Resolucao = if ($gpuDetails.Resolution) { $gpuDetails.Resolution } else { "N/A" }
        Temp_C = $script:gpuTempStr
    }
    Rede = [PSCustomObject]@{ 
        Status = $netStatusText
        Velocidade = $speedText
        Ping_Avg = $avgLatency
        Packet_Loss = $loss
        DNS = $dnsInfo
        Gateway = $gw
    }
    Saude = [PSCustomObject]@{
        Status = $statusBadgeText
        Problemas = @($healthIssues)
        Avisos = @($healthWarnings)
    }
    Seguranca = [PSCustomObject]@{
        Antivirus = "Ativo - $antivirus"
        Firewall = $firewall
        AcessoRemoto = if ($activeRemote.Count -gt 0) { "Atenção: $($activeRemote -join ', ')" } else { "Nenhum serviço detectado" }
    }
    Erros = $errorRecords
    Discos = $diskArray
    Processos = $procArray
}

$jsonPath = "$reportsDir\dados_atuais.json"
$payloadJson = $dashboardPayload | ConvertTo-Json -Depth 5
if ($script:ElevatedOutDir) {
    # Modo elevado: só a pasta protegida; concluido.json por último (sinal para o renderer copiar)
    $diagOk = $true
    try {
        Write-CheckupElevatedStatusFile -StatusDir $script:ElevatedOutDir -FileName 'dados_atuais.json' -Content $payloadJson
    } catch { $diagOk = $false }
    try {
        $doneJson = [PSCustomObject]@{ status = $(if ($diagOk) { "done" } else { "error" }); time = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() } | ConvertTo-Json -Compress
        Write-CheckupElevatedStatusFile -StatusDir $script:ElevatedOutDir -FileName 'concluido.json' -Content $doneJson
    } catch {}
} else {
try {
    if (-not (Test-Path $reportsDir)) { New-Item -ItemType Directory -Path $reportsDir -Force -ErrorAction SilentlyContinue | Out-Null }
    $payloadJson | Out-File $jsonPath -Encoding utf8 -Force
} catch {}
try {
    $userPayloadPath = Join-Path $env:USERPROFILE "checkup_relatorios\dados_atuais.json"
    $userRelatoriosDir = Split-Path $userPayloadPath
    if (-not (Test-Path $userRelatoriosDir)) { New-Item -ItemType Directory -Path $userRelatoriosDir -Force | Out-Null }
    $payloadJson | Out-File $userPayloadPath -Encoding utf8 -Force
} catch {}
}

} finally {
    if ($script:ElevatedOutDir) {
        Remove-CheckupElevatedStatusDir -Path $script:ElevatedOutDir -DelaySeconds 3
    }
}
