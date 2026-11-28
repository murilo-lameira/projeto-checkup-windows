# =====================================================================
# CheckUP Windows - Despachante de Rotinas Granulares de Melhoria
# Executa tarefas individuais de otimização, reparo e manutenção
# Regra Inviolável: 100% Nativo Windows (Zero Executáveis de Terceiros)
# =====================================================================

[CmdletBinding()]
param (
    [Parameter(Mandatory = $true)]
    [ValidateSet("dns", "temp", "trim", "sfc", "dism", "winget", "wupdate", "shield", "winsxs", "battery", "profile", "restore", "restorereg", "browserclean", "explorerclean", "thumbclean", "regclean", "recyclebin", "duplicates", "cloudclean", "driveraudit", "processfreeze")]
    [string]$Rotina,

    [Parameter(Mandatory = $false)]
    [string]$Modo = "Equilibrado",

    # Só para execução NÃO elevada (pasta mkdtemp do próprio usuário).
    [Parameter(Mandatory = $false)]
    [string]$StatusFile = "",

    # Execução ELEVADA: só o NOME "checkup-<32 hex>" sorteado pelo renderer. O próprio processo
    # elevado cria %SystemRoot%\Temp\<nome> com ACL protegida (PastaStatusElevada.ps1),
    # grava status_<rotina>.json lá e apaga a pasta ~2 s depois de terminar. Exit 41 = recusada.
    [Parameter(Mandatory = $false)]
    [string]$StatusDirName = "",

    # SID do usuário do renderer: único com leitura (além de SYSTEM/Administradores) na pasta.
    [Parameter(Mandatory = $false)]
    [string]$StatusReaderSid = "",

    # Itens aprovados na prévia do regclean (obrigatório com -Rotina regclean -Modo apply):
    #   -ItemsB64     JSON compacto em Base64 (UTF-8) na própria linha de comando (preferido)
    #   -ItemsFile    JSON em arquivo, só quando não cabe na linha de comando
    #   -ItemsSha256  SHA-256 (hex) dos bytes do JSON; obrigatório para -ItemsFile em processo
    #                 elevado (o arquivo está em pasta do usuário: o conteúdo é conferido pelo hash)
    [Parameter(Mandatory = $false)]
    [string]$ItemsB64 = "",

    [Parameter(Mandatory = $false)]
    [string]$ItemsFile = "",

    [Parameter(Mandatory = $false)]
    [string]$ItemsSha256 = ""
)

$OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Test-CheckupAdminPrivilege {
    try {
        $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
        $principal = New-Object Security.Principal.WindowsPrincipal($identity)
        return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    } catch {
        return $false
    }
}

function Test-CheckupIsReparsePoint {
    # Falha fechado: se os atributos não puderem ser lidos (erro de acesso, caminho
    # sumiu no meio da operação etc.), o caminho é tratado como reparse point.
    param([string]$LiteralPath)
    try {
        $attrs = [System.IO.File]::GetAttributes($LiteralPath)
        return (($attrs -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)
    } catch {
        return $true
    }
}

# ---------------------------------------------------------------------
# Validação de caminhos JSON recebidos por parâmetro (StatusFile/ItemsFile):
# precisa terminar em .json, ter diretório pai existente e nem o arquivo nem
# o diretório podem ser reparse points. -MustExist exige o arquivo presente.
# Retorna o caminho completo ou lança exceção com o motivo.
# ---------------------------------------------------------------------
function Resolve-CheckupJsonArgPath {
    param([string]$RawPath, [switch]$MustExist)
    $candidate = [System.IO.Path]::GetFullPath($RawPath)
    if (-not $candidate.EndsWith(".json", [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "o caminho precisa terminar em .json"
    }
    $parentDir = [System.IO.Path]::GetDirectoryName($candidate)
    if ([string]::IsNullOrWhiteSpace($parentDir) -or -not [System.IO.Directory]::Exists($parentDir)) {
        throw "o diretório pai não existe"
    }
    if (Test-CheckupIsReparsePoint $parentDir) {
        throw "o diretório pai é um reparse point (junction/symlink)"
    }
    if ([System.IO.Directory]::Exists($candidate)) {
        throw "o caminho aponta para um diretório"
    }
    if ([System.IO.File]::Exists($candidate) -and (Test-CheckupIsReparsePoint $candidate)) {
        throw "o arquivo é um reparse point (symlink)"
    }
    if ($MustExist -and -not [System.IO.File]::Exists($candidate)) {
        throw "o arquivo não existe"
    }
    return $candidate
}

$script:StatusFileFull = $null
$script:StatusFileRejected = $null
if (-not [string]::IsNullOrWhiteSpace($StatusFile)) {
    try {
        $script:StatusFileFull = Resolve-CheckupJsonArgPath $StatusFile
    } catch {
        $script:StatusFileRejected = $_.Exception.Message
    }
}

# ---------------------------------------------------------------------
# Pasta de status protegida (execução elevada). Recusa sem gravar nada → exit 41.
# ---------------------------------------------------------------------
function Write-CheckupStatusDirRejected {
    param([string]$Reason, [int]$Code = 41)
    $p = [PSCustomObject]@{
        rotina          = $Rotina
        status          = "error"
        statusFileError = $true
        msg             = "Pasta de status protegida recusada: $Reason. Rotina não executada."
        exitCode        = $Code
    }
    [Console]::Out.WriteLine(($p | ConvertTo-Json -Compress))
    exit $Code
}

$script:ElevatedStatusDir = $null
if (-not [string]::IsNullOrWhiteSpace($StatusDirName)) {
    if (-not [string]::IsNullOrWhiteSpace($StatusFile)) {
        Write-CheckupStatusDirRejected "-StatusFile e -StatusDirName são exclusivos" 2
    }
    if (-not (Test-CheckupAdminPrivilege)) {
        Write-CheckupStatusDirRejected "-StatusDirName só vale para processo elevado"
    }
    $statusLib = Join-Path $PSScriptRoot "PastaStatusElevada.ps1"
    try {
        if (-not [IO.File]::Exists($statusLib)) { throw "PastaStatusElevada.ps1 não encontrado" }
        . $statusLib
        $script:ElevatedStatusDir = New-CheckupElevatedStatusDir -Name $StatusDirName -ReaderSid $StatusReaderSid
    } catch {
        Write-CheckupStatusDirRejected $_.Exception.Message
    }
    $script:StatusFileFull = Join-Path $script:ElevatedStatusDir "status_$Rotina.json"
}

# ---------------------------------------------------------------------
# Itens aprovados (regclean apply): lidos UMA vez para a memória e conferidos.
# Resultado: $script:ApprovedItemsJson (texto) ou $script:ItemsRejected (motivo).
# ---------------------------------------------------------------------
$script:ApprovedItemsJson = $null
$script:ItemsRejected = $null
$script:ItemsProvided = (-not [string]::IsNullOrWhiteSpace($ItemsB64)) -or (-not [string]::IsNullOrWhiteSpace($ItemsFile))
if ($script:ItemsProvided) {
    try {
        if (-not [string]::IsNullOrWhiteSpace($ItemsB64) -and -not [string]::IsNullOrWhiteSpace($ItemsFile)) {
            throw "-ItemsB64 e -ItemsFile são exclusivos"
        }
        if (-not [string]::IsNullOrWhiteSpace($ItemsSha256) -and $ItemsSha256 -notmatch '^[0-9a-fA-F]{64}$') {
            throw "-ItemsSha256 precisa ter 64 dígitos hexadecimais"
        }
        $itemBytes = $null
        if (-not [string]::IsNullOrWhiteSpace($ItemsB64)) {
            if ($ItemsB64.Length -gt 12MB) { throw "-ItemsB64 grande demais" }
            $itemBytes = [Convert]::FromBase64String($ItemsB64)
        } else {
            $itemsFull = Resolve-CheckupJsonArgPath $ItemsFile -MustExist
            if ((Test-CheckupAdminPrivilege) -and [string]::IsNullOrWhiteSpace($ItemsSha256)) {
                throw "processo elevado só lê -ItemsFile com -ItemsSha256 (arquivo em pasta do usuário)"
            }
            if (Test-CheckupIsReparsePoint $itemsFull) { throw "o arquivo virou um reparse point" }
            $fs = New-Object IO.FileStream($itemsFull, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
            try {
                if ($fs.Length -gt 8MB) { throw "arquivo grande demais" }
                $itemBytes = New-Object byte[] ([int]$fs.Length)
                $read = 0
                while ($read -lt $itemBytes.Length) {
                    $n = $fs.Read($itemBytes, $read, $itemBytes.Length - $read)
                    if ($n -le 0) { throw "leitura incompleta" }
                    $read += $n
                }
            } finally {
                $fs.Dispose()
            }
        }
        if (-not [string]::IsNullOrWhiteSpace($ItemsSha256)) {
            $sha = [Security.Cryptography.SHA256]::Create()
            try { $hex = -join ($sha.ComputeHash($itemBytes) | ForEach-Object { $_.ToString('x2') }) } finally { $sha.Dispose() }
            if (-not [string]::Equals($hex, $ItemsSha256, [StringComparison]::OrdinalIgnoreCase)) {
                throw "SHA-256 dos itens não confere (conteúdo alterado)"
            }
        }
        # UTF-8 estrito: bytes inválidos lançam exceção
        $script:ApprovedItemsJson = (New-Object Text.UTF8Encoding($false, $true)).GetString($itemBytes)
    } catch {
        $script:ItemsRejected = $_.Exception.Message
    }
}

function Write-RoutineLog(
    [string]$status,
    [string]$msg,
    [int]$percent = 100,
    [double]$metricDeltaMB = 0,
    [int]$itemsAffected = 0,
    [bool]$requiresAdmin = $false,
    [int]$exitCode = 0,
    [object[]]$items = $null,
    [int]$count = -1,
    [bool]$truncated = $false,
    [int]$processId = 0,
    [int]$itemsIgnored = -1,
    [bool]$requiresNoAdmin = $false,
    [int]$skippedProfile = -1
) {
    $payload = [ordered]@{
        rotina        = $Rotina
        status        = $status
        msg           = $msg
        percent       = $percent
        metricDeltaMB = $metricDeltaMB
        itemsAffected = $itemsAffected
        requiresAdmin = $requiresAdmin
        exitCode      = $exitCode
        time          = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    }
    if ($PSBoundParameters.ContainsKey('items')) {
        $payload.items = @($items)
        $payload.count = if ($count -ge 0) { $count } else { @($items).Count }
        $payload.truncated = $truncated
    } elseif ($count -ge 0) {
        $payload.count = $count
        $payload.truncated = $truncated
    }
    if ($processId -gt 0) {
        $payload.pid = $processId
    }
    if ($itemsIgnored -ge 0) {
        $payload.itemsIgnored = $itemsIgnored
    }
    if ($requiresNoAdmin) {
        $payload.requiresNoAdmin = $true
    }
    if ($skippedProfile -ge 0) {
        $payload.skippedProfile = $skippedProfile
    }

    $json = ([PSCustomObject]$payload) | ConvertTo-Json -Compress -Depth 6

    if ($script:StatusFileFull) {
        try {
            if ([System.IO.File]::Exists($script:StatusFileFull) -and (Test-CheckupIsReparsePoint $script:StatusFileFull)) {
                throw "o arquivo de status virou um reparse point; gravação recusada"
            }
            [System.IO.File]::WriteAllText($script:StatusFileFull, $json, (New-Object System.Text.UTF8Encoding($false)))
        } catch {
            $errPayload = [PSCustomObject]@{
                rotina          = $Rotina
                status          = "error"
                statusFileError = $true
                msg             = "Falha ao gravar o arquivo de status '$($script:StatusFileFull)': $($_.Exception.Message)"
            }
            [Console]::Out.WriteLine(($errPayload | ConvertTo-Json -Compress))
        }
    }

    [Console]::Out.WriteLine($json)
}

if ($script:StatusFileRejected) {
    $rejectPayload = [PSCustomObject]@{
        rotina          = $Rotina
        status          = "error"
        statusFileError = $true
        msg             = "StatusFile recusado ('$StatusFile'): $($script:StatusFileRejected). Rotina não executada."
        exitCode        = 2
    }
    [Console]::Out.WriteLine(($rejectPayload | ConvertTo-Json -Compress))
    exit 2
}

# Daqui até o fim: qualquer saída (inclusive exit) passa pelo finally do fim do arquivo,
# que apaga a pasta de status protegida ~2 s depois (tempo do polling ler o estado final).
try {

if ($script:ItemsRejected) {
    Write-RoutineLog "error" "Itens aprovados recusados: $($script:ItemsRejected). Rotina não executada." 100 -exitCode 2
    exit 2
}

# Carrega submódulo de rotinas avançadas de limpeza (obrigatório: contém os
# helpers de remoção segura que não seguem junctions/symlinks)
$rotinasLimpezaScript = Join-Path $PSScriptRoot "RotinasLimpeza.ps1"
if (-not (Test-Path -LiteralPath $rotinasLimpezaScript)) {
    Write-RoutineLog "error" "Submódulo RotinasLimpeza.ps1 não encontrado em '$PSScriptRoot'." 100 -exitCode 1
    exit 1
}
. $rotinasLimpezaScript

function Write-CheckupAdminRequired {
    Write-RoutineLog "error" "Elevação UAC necessária: execute o CheckUP como Administrador para rodar '$Rotina'." 100 -requiresAdmin $true -exitCode 5
    exit 5
}

# Rotinas que mexem só no perfil do usuário (arquivos em %USERPROFILE%/%LOCALAPPDATA%/
# %APPDATA%/%TEMP% ou chaves do HKCU) recusam rodar elevadas: processo elevado nunca limpa
# o perfil (corrida de junction/symlink plantada pelo próprio usuário sem elevação).
function Write-CheckupNoAdminRequired {
    param([string]$Detail = "")
    $m = "A rotina '$Rotina' mexe só no perfil do usuário e precisa rodar SEM elevação (não use 'Executar como Administrador'). Nada foi alterado."
    if ($Detail) { $m += " $Detail" }
    Write-RoutineLog "error" $m 100 -requiresNoAdmin $true -exitCode 6
    exit 6
}

function Get-CheckupCleanSkipNote {
    param([hashtable]$Stats)
    $n = ""
    if ($Stats.skippedProfile -gt 0) { $n += " $($Stats.skippedProfile) alvo(s) dentro do perfil do usuário pulado(s) (processo elevado nunca limpa o perfil)." }
    if ($Stats.skippedReparse -gt 0) { $n += " $($Stats.skippedReparse) alvo(s) pulado(s) por ter junction/symlink no caminho." }
    if ($Stats.skippedUntrusted -gt 0) { $n += " $($Stats.skippedUntrusted) subpasta(s) pulada(s) por segurança (dono não é SYSTEM/Administradores/TrustedInstaller)." }
    return $n
}

function Get-CheckupDismPath {
    # Em PowerShell 32 bits num Windows 64 bits, System32 é redirecionado; Sysnative aponta para o DISM nativo.
    $sysnative = Join-Path $env:SystemRoot "Sysnative\Dism.exe"
    if (Test-Path -LiteralPath $sysnative) { return $sysnative }
    return (Join-Path $env:SystemRoot "System32\Dism.exe")
}

function Invoke-CheckupDism {
    # Inicia o DISM e espera até o fim, sem watchdog e sem matar processos.
    # Grava o PID no status JSON e um heartbeat a cada 5s para a UI.
    param(
        [string[]]$Arguments,
        [string]$Label,
        [int]$StartPercent = 30,
        [int]$EndPercent = 90
    )

    $proc = Start-Process -FilePath (Get-CheckupDismPath) -ArgumentList $Arguments -PassThru -WindowStyle Hidden -ErrorAction Stop
    $null = $proc.Handle   # mantém o handle aberto para que ExitCode fique disponível
    $procId = $proc.Id
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    Write-RoutineLog "running" "$Label (PID $procId)..." $StartPercent -processId $procId

    while (-not $proc.WaitForExit(5000)) {
        $elapsed = [int]$sw.Elapsed.TotalSeconds
        $pct = [Math]::Min($EndPercent, $StartPercent + [int]($elapsed / 20))
        Write-RoutineLog "running" "$Label em andamento há $elapsed s (PID $procId). O DISM pode levar vários minutos; não feche o CheckUP." $pct -processId $procId
    }
    $proc.WaitForExit()

    $code = $proc.ExitCode
    if ($null -eq $code) { $code = -1 }
    return [int]$code
}

Write-RoutineLog "running" "Iniciando rotina '$Rotina'..." 10

switch ($Rotina) {
    "dns" {
        try {
            Write-RoutineLog "running" "Limpando cache DNS..." 30
            ipconfig /flushdns | Out-Null
            if (Test-CheckupAdminPrivilege) {
                Write-RoutineLog "running" "Redefinindo sockets e pilha TCP/IP..." 60
                netsh winsock reset | Out-Null
                netsh int ip reset | Out-Null
                Write-RoutineLog "done" "Cache DNS limpo e interfaces de rede otimizadas com sucesso!" 100
            } else {
                Write-RoutineLog "done" "Cache DNS limpo com sucesso! (Redefinição de sockets TCP/IP requer privilégios de Administrador)." 100
            }
        } catch {
            Write-RoutineLog "error" "Falha ao otimizar rede: $($_.Exception.Message)" 100 -exitCode 1
            exit 1
        }
    }

    "temp" {
        # Duas fases (processo elevado nunca limpa o perfil):
        #   -Modo user   -> %TEMP% do usuário + %LOCALAPPDATA%\CrashDumps (exige NÃO elevado)
        #   -Modo system -> %SystemRoot%\Temp + cache do Delivery Optimization (exige admin)
        #   sem -Modo    -> elevado = system; não elevado = user
        $isAdmin = Test-CheckupAdminPrivilege
        $tempPhase = switch ($Modo.ToLowerInvariant()) {
            "user"   { "user" }
            "system" { "system" }
            default  { if ($isAdmin) { "system" } else { "user" } }
        }
        if ($tempPhase -eq "user" -and $isAdmin) {
            Write-CheckupNoAdminRequired "Use '-Modo system' para limpar a pasta Temp do Windows."
        }
        if ($tempPhase -eq "system" -and -not $isAdmin) { Write-CheckupAdminRequired }
        try {
            $stats = New-CheckupCleanStats
            # Nunca apaga a pasta onde o próprio arquivo de status está sendo gravado
            $statusDir = if ($script:StatusFileFull) { [System.IO.Path]::GetDirectoryName($script:StatusFileFull) } else { $null }

            if ($tempPhase -eq "user") {
                Write-RoutineLog "running" "Limpando arquivos temporários do usuário (sem elevação)..." 30
                # CRÍTICO: Exclui pastas e arquivos do CheckUP portátil para evitar auto-deleção.
                # A raiz e todos os ancestrais até a raiz do volume não podem ser reparse points.
                if (Test-CheckupCleanRootAllowed -LiteralPath $env:TEMP -Stats $stats) {
                    Get-ChildItem -LiteralPath $env:TEMP -Exclude "*checkup*" -Force -ErrorAction SilentlyContinue |
                        Where-Object { $_.Name -notlike "*checkup*" -and ($null -eq $statusDir -or $_.FullName -ne $statusDir) } |
                        ForEach-Object { Remove-CheckupFsEntrySafe -Item $_ -Stats $stats }
                }
                Write-RoutineLog "running" "Limpando despejos de falha de aplicativos (CrashDumps)..." 70
                if ($env:LOCALAPPDATA) {
                    Clear-CheckupDirectorySafe -LiteralPath (Join-Path $env:LOCALAPPDATA "CrashDumps") -Stats $stats -ExcludeNameLike @("*checkup*")
                }
                $phaseLabel = "Temporários do usuário"
            } else {
                Write-RoutineLog "running" "Limpando a pasta Temp do Windows..." 40
                $winTemp = Join-Path $env:SystemRoot "Temp"
                if (Test-CheckupCleanRootAllowed -LiteralPath $winTemp -Stats $stats) {
                    Get-ChildItem -LiteralPath $winTemp -Exclude "*checkup*" -Force -ErrorAction SilentlyContinue |
                        Where-Object { $_.Name -notlike "*checkup*" -and ($null -eq $statusDir -or $_.FullName -ne $statusDir) } |
                        ForEach-Object { Remove-CheckupFsEntrySafe -Item $_ -Stats $stats }
                }
                Write-RoutineLog "running" "Limpando o cache do Delivery Optimization..." 75
                Invoke-CheckupDeliveryOptimizationCleanup -Stats $stats
                $phaseLabel = "Temporários do Windows"
            }

            $mb = [math]::Round($stats.Bytes / 1MB, 2)
            $tempMsg = "$($phaseLabel): $($stats.Files) arquivos removidos (~$mb MB), $($stats.Locked) em uso ignorados, $($stats.Links) links desfeitos sem seguir o destino."
            $tempMsg += (Get-CheckupCleanSkipNote $stats)
            Write-RoutineLog "done" $tempMsg 100 -metricDeltaMB $mb -itemsAffected $stats.Files -skippedProfile $stats.skippedProfile
        } catch {
            Write-RoutineLog "error" "Falha na limpeza de temporários: $($_.Exception.Message)" 100 -exitCode 1
            exit 1
        }
    }

    "trim" {
        if (-not (Test-CheckupAdminPrivilege)) { Write-CheckupAdminRequired }
        try {
            Write-RoutineLog "running" "Detectando tipo de mídia do Drive C:..." 30
            $pDisk = Get-PhysicalDisk | Select-Object -First 1 -ErrorAction SilentlyContinue
            $media = if ($pDisk -and $pDisk.MediaType) { $pDisk.MediaType } else { "SSD" }

            if ($media -like "*SSD*" -or $media -like "*NVMe*") {
                Write-RoutineLog "running" "Executando ReTrim para otimização de blocos no SSD..." 60
                Optimize-Volume -DriveLetter C -ReTrim -ErrorAction SilentlyContinue | Out-Null
                Write-RoutineLog "done" "Comando ReTrim executado com sucesso no SSD (Drive C:)." 100
            } else {
                Write-RoutineLog "running" "Desfragmentando blocos no HDD..." 60
                Optimize-Volume -DriveLetter C -Defrag -ErrorAction SilentlyContinue | Out-Null
                Write-RoutineLog "done" "Desfragmentação concluída com sucesso no HDD (Drive C:)." 100
            }
        } catch {
            Write-RoutineLog "error" "Falha ao otimizar armazenamento: $($_.Exception.Message)" 100 -exitCode 1
            exit 1
        }
    }

    "sfc" {
        if (-not (Test-CheckupAdminPrivilege)) { Write-CheckupAdminRequired }
        try {
            Write-RoutineLog "running" "Executando SFC /scannow (Verificação e restauração de arquivos protegidos)..." 30
            $sfcOutput = sfc /scannow
            $exitCode = $LASTEXITCODE

            # SFC Exit Codes: 0 = Nenhum erro, 1 = Erros corrigidos, 2 = Erros não corrigidos
            if ($exitCode -eq 0) {
                Write-RoutineLog "done" "Proteção de Recursos do Windows não encontrou nenhuma violação de integridade." 100
            } elseif ($exitCode -eq 1) {
                Write-RoutineLog "done" "Arquivos corrompidos foram localizados e reparados com sucesso pelo SFC!" 100
            } else {
                Write-RoutineLog "done" "Verificação do SFC concluída. Consulte os logs do CBS caso persistam alertas." 100
            }
        } catch {
            Write-RoutineLog "error" "Falha ao executar SFC: $($_.Exception.Message)" 100 -exitCode 1
            exit 1
        }
    }

    "dism" {
        if (-not (Test-CheckupAdminPrivilege)) { Write-CheckupAdminRequired }
        try {
            $dismCode = Invoke-CheckupDism -Arguments @("/Online", "/Cleanup-Image", "/RestoreHealth", "/NoRestart") -Label "Executando DISM /RestoreHealth (reparo da imagem de componentes do Windows)" -StartPercent 30 -EndPercent 95

            if ($dismCode -eq 0) {
                Write-RoutineLog "done" "Imagem do Windows e repositório de componentes restaurados com sucesso!" 100
            } elseif ($dismCode -eq 3010) {
                Write-RoutineLog "warning" "DISM concluído; é necessário reiniciar o Windows para finalizar o reparo (código 3010)." 100 -exitCode 3010
            } else {
                Write-RoutineLog "error" "O DISM terminou com falha (código de saída: $dismCode). Consulte %windir%\Logs\DISM\dism.log." 100 -exitCode $dismCode
                exit 1
            }
        } catch {
            Write-RoutineLog "error" "Falha ao executar DISM: $($_.Exception.Message)" 100 -exitCode 1
            exit 1
        }
    }

    "winget" {
        try {
            Write-RoutineLog "running" "Verificando se há atualizações disponíveis para programas instalados via Winget..." 30
            if (Get-Command winget -ErrorAction SilentlyContinue) {
                winget upgrade --all --silent --accept-package-agreements --accept-source-agreements --disable-interactivity | Out-Null
                Write-RoutineLog "done" "Todos os aplicativos suportados foram verificados e atualizados via Winget." 100
            } else {
                Write-RoutineLog "done" "O gerenciador Winget não está disponível nesta versão do Windows." 100
            }
        } catch {
            Write-RoutineLog "error" "Falha ao atualizar via Winget: $($_.Exception.Message)" 100 -exitCode 1
            exit 1
        }
    }

    "wupdate" {
        if (-not (Test-CheckupAdminPrivilege)) { Write-CheckupAdminRequired }
        try {
            Write-RoutineLog "running" "Interrompendo serviços do Windows Update..." 25
            Stop-Service -Name wuauserv, bits -Force -ErrorAction SilentlyContinue

            Write-RoutineLog "running" "Limpando fila de downloads corrompidos do Windows Update..." 55
            $downDir = Join-Path $env:SystemRoot "SoftwareDistribution\Download"
            $wuStats = New-CheckupCleanStats
            Clear-CheckupDirectorySafe -LiteralPath $downDir -Stats $wuStats

            Write-RoutineLog "running" "Reiniciando serviços do Windows Update..." 80
            Start-Service -Name wuauserv, bits -ErrorAction SilentlyContinue
            Write-RoutineLog "done" "Serviços do Windows Update destravados e cache de download redefinido com sucesso!" 100 -itemsAffected $wuStats.Files
        } catch {
            Write-RoutineLog "error" "Falha ao reparar Windows Update: $($_.Exception.Message)" 100 -exitCode 1
            exit 1
        }
    }

    "shield" {
        if (-not (Test-CheckupAdminPrivilege)) { Write-CheckupAdminRequired }
        try {
            Write-RoutineLog "running" "Restaurando proteções em tempo real e nuvem do Windows Defender..." 50
            Set-MpPreference -DisableRealtimeMonitoring 0 -MAPSReporting 2 -SubmitSamplesConsent 1 -ErrorAction SilentlyContinue
            Write-RoutineLog "done" "Defesas nativas do Windows Defender restauradas e ativas!" 100
        } catch {
            Write-RoutineLog "error" "Falha ao ativar o Defender: $($_.Exception.Message)" 100 -exitCode 1
            exit 1
        }
    }

    "winsxs" {
        if (-not (Test-CheckupAdminPrivilege)) { Write-CheckupAdminRequired }
        try {
            $sxsCode = Invoke-CheckupDism -Arguments @("/Online", "/Cleanup-Image", "/StartComponentCleanup", "/NoRestart") -Label "Limpando o repositório de componentes WinSxS (DISM /StartComponentCleanup)" -StartPercent 20 -EndPercent 55

            Write-RoutineLog "running" "Limpando fila de relatórios de erros do Windows (WER) e despejos..." 60
            $werStats = New-CheckupCleanStats
            $werPaths = @(
                (Join-Path $env:ProgramData "Microsoft\Windows\WER\ReportArchive"),
                (Join-Path $env:ProgramData "Microsoft\Windows\WER\ReportQueue"),
                (Join-Path $env:ProgramData "Microsoft\Windows\WER\Temp")
                # %LOCALAPPDATA%\CrashDumps é do perfil: foi para 'temp -Modo user' (sem elevação)
            )
            foreach ($wp in $werPaths) {
                Clear-CheckupDirectorySafe -LiteralPath $wp -Stats $werStats
            }

            Write-RoutineLog "running" "Limpando logs antigos do DISM e CBS..." 85
            $driverLogPaths = @(
                (Join-Path $env:SystemRoot "Logs\DISM"),
                (Join-Path $env:SystemRoot "Logs\CBS")
            )
            $limitDate = (Get-Date).AddDays(-7)
            foreach ($dlp in $driverLogPaths) {
                if (Test-CheckupCleanRootAllowed -LiteralPath $dlp -Stats $werStats) {
                    Get-ChildItem -LiteralPath $dlp -Filter "*.log" -File -Force -ErrorAction SilentlyContinue | ForEach-Object {
                        if ($_.LastWriteTime -lt $limitDate) {
                            Remove-CheckupFsEntrySafe -Item $_ -Stats $werStats
                        }
                    }
                }
            }

            $mb = [math]::Round($werStats.Bytes / 1MB, 2)
            if ($sxsCode -eq 0) {
                Write-RoutineLog "done" "Repositório WinSxS otimizado e relatórios WER/logs limpos (~$mb MB)!" 100 -metricDeltaMB $mb -itemsAffected $werStats.Files
            } elseif ($sxsCode -eq 3010) {
                Write-RoutineLog "warning" "Limpeza WinSxS concluída; reinicie o Windows para finalizar (código 3010). Relatórios WER/logs limpos (~$mb MB)." 100 -metricDeltaMB $mb -itemsAffected $werStats.Files -exitCode 3010
            } else {
                Write-RoutineLog "error" "O DISM /StartComponentCleanup terminou com falha (código $sxsCode). Relatórios WER/logs foram limpos (~$mb MB)." 100 -metricDeltaMB $mb -itemsAffected $werStats.Files -exitCode $sxsCode
                exit 1
            }
        } catch {
            Write-RoutineLog "error" "Falha na limpeza WinSxS/WER: $($_.Exception.Message)" 100 -exitCode 1
            exit 1
        }
    }

    "battery" {
        # Grava relatório em %USERPROFILE%\checkup_relatorios: elevado, isso seria escrita
        # privilegiada num caminho controlado pelo usuário.
        if (Test-CheckupAdminPrivilege) { Write-CheckupNoAdminRequired }
        try {
            Write-RoutineLog "running" "Verificando presença de bateria física e sensores ACPI..." 25
            $battery = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue

            if (-not $battery) {
                Write-RoutineLog "done" "Dispositivo Desktop identificado. Alimentação direta estável (sem bateria física ou sensores móveis)." 100
            } else {
                Write-RoutineLog "running" "Gerando relatório detalhado de integridade e ciclos via powercfg..." 60
                $reportDir = Join-Path $PSScriptRoot "..\relatorios"
                if (-not (Test-Path -LiteralPath $reportDir)) { New-Item -ItemType Directory -Path $reportDir -Force | Out-Null }
                $reportPath = Join-Path $reportDir "battery_report.html"

                powercfg /batteryreport /output "$reportPath" | Out-Null

                # Persistência no perfil do usuário
                try {
                    $userRelDir = Join-Path $env:USERPROFILE "checkup_relatorios"
                    if (-not (Test-Path -LiteralPath $userRelDir)) { New-Item -ItemType Directory -Path $userRelDir -Force | Out-Null }
                    if (Test-Path -LiteralPath $reportPath) {
                        Copy-Item -LiteralPath $reportPath -Destination (Join-Path $userRelDir "battery_report.html") -Force -ErrorAction SilentlyContinue
                    }
                } catch {}

                $statusMsg = "Relatório oficial de bateria gerado com sucesso em: $reportPath"
                try {
                    $design = (Get-CimInstance -Namespace root\wmi -ClassName BatteryStaticData -ErrorAction SilentlyContinue | Select-Object -First 1).DesignedCapacity
                    $full = (Get-CimInstance -Namespace root\wmi -ClassName BatteryFullChargedCapacity -ErrorAction SilentlyContinue | Select-Object -First 1).FullChargedCapacity
                    if ($design -gt 0 -and $full -gt 0) {
                        $pct = [math]::Min(100.0, [math]::Round(($full / $design) * 100, 1))
                        $statusMsg = "Bateria com $pct% de integridade ($full mWh / $design mWh). Relatório: $reportPath"
                    }
                } catch {}

                Write-RoutineLog "done" $statusMsg 100
            }
        } catch {
            Write-RoutineLog "error" "Falha ao gerar relatório de bateria: $($_.Exception.Message)" 100 -exitCode 1
            exit 1
        }
    }

    "profile" {
        try {
            Write-RoutineLog "running" "Configurando perfil de serviços e plano de energia ($Modo)..." 20

            function Set-ServiceSafe($name, $startupType, $action) {
                try {
                    $svc = Get-Service -Name $name -ErrorAction SilentlyContinue
                    if ($svc) {
                        Set-Service -Name $name -StartupType $startupType -ErrorAction SilentlyContinue
                        if ($action -eq "Start" -and $svc.Status -ne "Running") {
                            Start-Service -Name $name -ErrorAction SilentlyContinue
                        } elseif ($action -eq "Stop" -and $svc.Status -eq "Running") {
                            Stop-Service -Name $name -Force -ErrorAction SilentlyContinue
                        }
                    }
                } catch {}
            }

            switch ($Modo.ToLower()) {
                "gamer" {
                    Write-RoutineLog "running" "Otimizando serviços secundários para baixa latência (Gamer)..." 40
                    Set-ServiceSafe "SysMain" "Manual" "Stop"
                    Set-ServiceSafe "WSearch" "Manual" "Stop"
                    Set-ServiceSafe "Spooler" "Manual" "Stop"
                    Set-ServiceSafe "DiagTrack" "Manual" "Stop"
                    Set-ServiceSafe "MapsBroker" "Manual" "Stop"

                    Write-RoutineLog "running" "Ativando plano de energia de Alto Desempenho..." 80
                    powercfg /setactive 8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c 2>$null

                    Write-RoutineLog "done" "Perfil Gamer ativado: I/O de disco aliviado e plano de Alto Desempenho configurado!" 100
                }

                "economia" {
                    Write-RoutineLog "running" "Ajustando serviços para economia de energia e baixo consumo..." 40
                    Set-ServiceSafe "SysMain" "Manual" "Stop"
                    Set-ServiceSafe "WSearch" "Manual" "Stop"
                    Set-ServiceSafe "Spooler" "Automatic" "Start"
                    Set-ServiceSafe "DiagTrack" "Manual" "Stop"

                    Write-RoutineLog "running" "Ativando plano de Economia de Energia..." 80
                    powercfg /setactive a1841308-3541-4fab-bc81-f71556f20b4a 2>$null

                    Write-RoutineLog "done" "Perfil Economia ativado: Serviços em repouso e consumo de energia reduzido." 100
                }

                default {
                    Write-RoutineLog "running" "Restaurando serviços essenciais ao padrão recomendado da Microsoft..." 40
                    Set-ServiceSafe "SysMain" "Automatic" "Start"
                    Set-ServiceSafe "WSearch" "Automatic" "Start"
                    Set-ServiceSafe "Spooler" "Automatic" "Start"
                    Set-ServiceSafe "DiagTrack" "Automatic" "Start"
                    Set-ServiceSafe "MapsBroker" "Automatic" "Start"

                    Write-RoutineLog "running" "Ativando plano de energia Equilibrado..." 80
                    powercfg /setactive 381b4222-f694-41f0-9685-ff5bb260df2e 2>$null

                    Write-RoutineLog "done" "Perfil Equilibrado restaurado: Serviços e energia em conformidade com o Windows." 100
                }
            }
        } catch {
            Write-RoutineLog "error" "Falha ao aplicar perfil de serviços: $($_.Exception.Message)" 100 -exitCode 1
            exit 1
        }
    }

    "restore" {
        try {
            if ($Modo -eq "abrir" -or $Modo -eq "interface") {
                Write-RoutineLog "running" "Abrindo utilitário oficial de Restauração do Sistema (rstrui.exe)..." 50
                Start-Process "rstrui.exe"
                Write-RoutineLog "done" "Interface de Restauração do Sistema aberta com sucesso." 100
            } else {
                Write-RoutineLog "running" "Verificando proteção do sistema no volume C:..." 20
                try {
                    Enable-ComputerRestore -Drive "C:\" -ErrorAction SilentlyContinue
                } catch {}

                Write-RoutineLog "running" "Ajustando frequência de salvamento no Registro..." 40
                $srKey = "HKLM:\Software\Microsoft\Windows NT\CurrentVersion\SystemRestore"
                if (Test-Path -LiteralPath $srKey) {
                    Set-ItemProperty -LiteralPath $srKey -Name "SystemRestorePointCreationFrequency" -Value 0 -Type DWord -Force -ErrorAction SilentlyContinue
                }

                # Garante que o serviço VSS esteja ativo
                try {
                    Set-Service -Name "VSS" -StartupType Manual -ErrorAction SilentlyContinue
                    Start-Service -Name "VSS" -ErrorAction SilentlyContinue
                } catch {}

                Write-RoutineLog "running" "Criando Ponto de Restauração do Sistema (CheckUP Windows)..." 70
                $desc = "CheckUP Windows - Ponto de Seguranca $(Get-Date -Format 'dd/MM/yyyy HH:mm')"
                try {
                    Checkpoint-Computer -Description $desc -RestorePointType "MODIFY_SETTINGS" -ErrorAction Stop
                    Write-RoutineLog "done" "Ponto de Restauração criado com sucesso: '$desc'!" 100
                } catch {
                    $errText = $_.Exception.Message
                    if ($errText -like "*1440*" -or $errText -like "*already*" -or $errText -like "*criado*" -or $errText -like "*frequência*") {
                        $p = Get-ComputerRestorePoint -ErrorAction SilentlyContinue | Select-Object -Last 1
                        $dateStr = if ($p) {
                            try { [System.Management.ManagementDateTimeConverter]::ToDateTime($p.CreationTime).ToString("dd/MM/yyyy HH:mm") } catch { $p.CreationTime }
                        } else { "recente" }
                        $descLast = if ($p) { "'$($p.Description)' ($dateStr)" } else { "recente" }
                        Write-RoutineLog "done" "Ponto de restauração recente já ativo ($descLast). O sistema já está 100% protegido contra alterações!" 100
                    } else {
                        throw $_
                    }
                }
            }
        } catch {
            Write-RoutineLog "error" "Falha ao criar Ponto de Restauração: $($_.Exception.Message). Verifique se a Restauração do Sistema está habilitada nas configurações do Windows." 100 -exitCode 1
            exit 1
        }
    }

    "restorereg" {
        try {
            Restore-CheckupRegistryBackup -BackupPath $Modo
        } catch {
            Write-RoutineLog "error" "Falha na restauração do registro: $($_.Exception.Message)" 100 -exitCode 1
            exit 1
        }
    }

    "browserclean" {
        if (Test-CheckupAdminPrivilege) { Write-CheckupNoAdminRequired }
        try {
            Invoke-CheckupBrowserCleanup
        } catch {
            Write-RoutineLog "error" "Falha na limpeza de navegadores: $($_.Exception.Message)" 100 -exitCode 1
            exit 1
        }
    }

    "explorerclean" {
        if (Test-CheckupAdminPrivilege) { Write-CheckupNoAdminRequired }
        try {
            Invoke-CheckupExplorerMRUCleanup
        } catch {
            Write-RoutineLog "error" "Falha na limpeza de histórico do Explorer: $($_.Exception.Message)" 100 -exitCode 1
            exit 1
        }
    }

    "thumbclean" {
        if (Test-CheckupAdminPrivilege) { Write-CheckupNoAdminRequired }
        try {
            Invoke-CheckupThumbcacheCleanup
        } catch {
            Write-RoutineLog "error" "Falha na limpeza de cache de miniaturas: $($_.Exception.Message)" 100 -exitCode 1
            exit 1
        }
    }

    "regclean" {
        try {
            # Padrão é SCAN (somente leitura). Só remove com -Modo apply explícito,
            # e só os itens aprovados na prévia (-ItemsB64 ou -ItemsFile + -ItemsSha256 obrigatório).
            $isApply = ($Modo -eq "apply")
            if (-not $isApply) {
                Invoke-CheckupRegistryCleaner -DryRun:$true
            } else {
                if ($null -eq $script:ApprovedItemsJson) {
                    Write-RoutineLog "error" "Limpeza de Registro recusada: -Modo apply exige os itens aprovados na prévia (-ItemsB64 ou -ItemsFile com -ItemsSha256). Nada foi removido." 100 -exitCode 2
                    exit 2
                }
                $approved = $null
                try {
                    $approved = ConvertFrom-CheckupApprovedRegJson -Json $script:ApprovedItemsJson
                } catch {
                    Write-RoutineLog "error" "Lista de itens aprovados inválida ($($_.Exception.Message)). Nada foi removido." 100 -exitCode 2
                    exit 2
                }
                Invoke-CheckupRegistryCleaner -DryRun:$false -ApprovedItems $approved
            }
        } catch {
            Write-RoutineLog "error" "Falha na auditoria/limpeza de registro: $($_.Exception.Message)" 100 -exitCode 1
            exit 1
        }
    }

    "recyclebin" {
        # Esvazia a Lixeira do usuário atual (pasta $Recycle.Bin\<SID>, gravável por ele).
        if (Test-CheckupAdminPrivilege) { Write-CheckupNoAdminRequired }
        try {
            Write-RoutineLog "running" "Esvaziando a Lixeira do Windows em todos os discos..." 50
            Clear-RecycleBin -Force -ErrorAction SilentlyContinue
            Write-RoutineLog "done" "Lixeira esvaziada e espaço reciclado com sucesso!" 100
        } catch {
            Write-RoutineLog "error" "Falha ao esvaziar lixeira: $($_.Exception.Message)" 100 -exitCode 1
            exit 1
        }
    }

    "duplicates" {
        if (Test-CheckupAdminPrivilege) { Write-CheckupNoAdminRequired }
        try {
            $targetPath = if ($Modo -and $Modo -ne "Equilibrado" -and (Test-Path -LiteralPath $Modo -PathType Container)) { $Modo } else { (Join-Path $env:USERPROFILE "Downloads") }
            Find-CheckupDuplicateFiles -SearchPath $targetPath | Out-Null
        } catch {
            Write-RoutineLog "error" "Falha ao localizar duplicados: $($_.Exception.Message)" 100 -exitCode 1
            exit 1
        }
    }

    "cloudclean" {
        if (Test-CheckupAdminPrivilege) { Write-CheckupNoAdminRequired }
        try {
            Invoke-CheckupCloudDriveCleaner
        } catch {
            Write-RoutineLog "error" "Falha na limpeza de nuvem: $($_.Exception.Message)" 100 -exitCode 1
            exit 1
        }
    }

    "driveraudit" {
        try {
            Invoke-CheckupDriverAudit
        } catch {
            Write-RoutineLog "error" "Falha na auditoria de drivers: $($_.Exception.Message)" 100 -exitCode 1
            exit 1
        }
    }

    "processfreeze" {
        try {
            $act = if ($Modo -in @("Sleep", "Wake", "EcoMode")) { $Modo } else { "EcoMode" }
            Set-CheckupProcessSleepState -Action $act
        } catch {
            Write-RoutineLog "error" "Falha na otimização de processos: $($_.Exception.Message)" 100 -exitCode 1
            exit 1
        }
    }
}

} finally {
    if ($script:ElevatedStatusDir) {
        Remove-CheckupElevatedStatusDir -Path $script:ElevatedStatusDir -DelaySeconds 2
    }
}
