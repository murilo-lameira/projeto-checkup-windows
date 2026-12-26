# =====================================================================
# CheckUP Windows - Despachante de Rotinas Granulares de Melhoria
# Executa tarefas individuais de otimização, reparo e manutenção
# Regra Inviolável: 100% Nativo Windows (Zero Executáveis de Terceiros)
# =====================================================================

[CmdletBinding()]
param (
    [Parameter(Mandatory = $true)]
    [ValidateSet("dns", "temp", "trim", "sfc", "dism", "winget", "wupdate", "shield", "winsxs", "battery", "profile", "restore", "restorereg", "browserclean", "explorerclean", "thumbclean", "regclean", "recyclebin", "duplicates", "cloudclean", "driveraudit", "processfreeze", "antivirus", "analise", "clamav", "lote")]
    [string]$Rotina,

    # Só com -Rotina lote: lista "rotina[:modo],rotina[:modo]" executada em sequência, cada uma
    # num powershell.exe filho (mesmo script, -StatusFile na mesma pasta de status). Um só UAC
    # para todas, progresso real (percent) e cancelamento por sentinela (cancel\cancel.flag) + PID.
    [Parameter(Mandatory = $false)]
    [string]$Lote = "",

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

    # Itens aprovados na prévia do regclean (obrigatório com -Rotina regclean -Modo apply|applyuser;
    # nesses modos -ItemsFile sempre exige -ItemsSha256, elevado ou não):
    #   -ItemsB64     JSON compacto em Base64 (UTF-8) na própria linha de comando (preferido)
    #   -ItemsFile    JSON em arquivo, só quando não cabe na linha de comando
    #   -ItemsSha256  SHA-256 (hex) dos bytes do JSON; obrigatório para -ItemsFile em processo
    #                 elevado (o arquivo está em pasta do usuário: o conteúdo é conferido pelo hash)
    [Parameter(Mandatory = $false)]
    [string]$ItemsB64 = "",

    [Parameter(Mandatory = $false)]
    [string]$ItemsFile = "",

    [Parameter(Mandatory = $false)]
    [string]$ItemsSha256 = "",

    # Só com -Rotina restorereg -Modo user: nome do manifesto (reg_backup_<data>.json) em
    # %LOCALAPPDATA%\CheckUP\Backups\RegistryUser. Vazio = o backup mais recente.
    [Parameter(Mandatory = $false)]
    [string]$BackupName = ""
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

# Soma do espaço livre dos discos fixos prontos (bytes) ou $null se não der para ler.
function Get-CheckupFixedFreeBytes {
    try {
        $sum = [long]0
        foreach ($d in [IO.DriveInfo]::GetDrives()) {
            if ($d.DriveType -eq [IO.DriveType]::Fixed -and $d.IsReady) { $sum += [long]$d.TotalFreeSpace }
        }
        return $sum
    } catch {
        return $null
    }
}

# Tipo de mídia do disco que contém o volume (HDD | SSD | Desconhecido)
function Get-CheckupVolumeMediaType {
    param([string]$DriveLetter)
    try {
        $part = Get-Partition -DriveLetter $DriveLetter -ErrorAction Stop | Select-Object -First 1
        $pd = Get-PhysicalDisk -ErrorAction Stop | Where-Object { [string]$_.DeviceId -eq [string]$part.DiskNumber } | Select-Object -First 1
        if ($pd -and $pd.MediaType) {
            $mt = [string]$pd.MediaType
            if ($mt -match 'HDD') { return 'HDD' }
            if ($mt -match 'SSD|SCM') { return 'SSD' }
        }
    } catch {}
    return 'Desconhecido'
}

# Rotinas que liberam espaço: medem o espaço livre antes/depois (measuredFreedMB no status final)
$script:MeasureFreeRoutines = @("temp", "browserclean", "explorerclean", "thumbclean", "cloudclean", "recyclebin", "winsxs", "wupdate", "duplicates")
$script:FreeBytesBefore = $null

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
    [int]$skippedProfile = -1,
    [string]$backupFile = "",
    [hashtable]$extra = $null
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
    if (-not [string]::IsNullOrEmpty($backupFile)) {
        # Nome do manifesto de backup do Registro (regclean apply/applyuser, restorereg)
        $payload.backupFile = $backupFile
    }
    if ($null -ne $extra) {
        foreach ($k in $extra.Keys) { $payload[$k] = $extra[$k] }
    }
    # Economia medida igual para todas as rotinas de limpeza: espaço livre (discos fixos) antes/depois
    if ($status -ne "running" -and $null -ne $script:FreeBytesBefore) {
        $after = Get-CheckupFixedFreeBytes
        if ($null -ne $after) {
            $payload.freeBeforeMB = [math]::Round($script:FreeBytesBefore / 1MB, 2)
            $payload.freeAfterMB = [math]::Round($after / 1MB, 2)
            $payload.measuredFreedMB = [math]::Round([math]::Max(0, ($after - $script:FreeBytesBefore)) / 1MB, 2)
        }
    }

    $json =([PSCustomObject]$payload) | ConvertTo-Json -Compress -Depth 6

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

# ---------------------------------------------------------------------
# Lote: várias rotinas num só processo (elevado = um só UAC). Cada rotina roda num
# powershell.exe filho com -StatusFile na MESMA pasta de status (a protegida, quando elevado).
# Progresso: percent geral = (concluídas + percent da atual/100) / total.
# Cancelamento: o processo pai confere <pasta>\cancel\cancel.flag a cada 500 ms (só a
# existência, nunca o conteúdo). Rotina segura para interromper: o pai encerra a árvore do
# filho pelo PID (taskkill /T /F). Rotina que não pode parar no meio (DISM, SFC, serviços,
# registro, Explorer): termina a atual e pula as seguintes. Exit: 0 ok/parcial, 1 erro, 8 cancelado.
# ---------------------------------------------------------------------
$script:BatchAllowed = @{
    dns = @("", "flush"); temp = @("", "user", "system"); trim = @(""); sfc = @(""); dism = @(""); winget = @("")
    wupdate = @(""); shield = @(""); winsxs = @(""); battery = @(""); profile = @("equilibrado", "gamer", "economia")
    restore = @("criar", "abrir", "interface"); restorereg = @("", "user"); browserclean = @(""); explorerclean = @("")
    thumbclean = @(""); regclean = @(""); recyclebin = @(""); duplicates = @(""); cloudclean = @("")
    driveraudit = @(""); processfreeze = @("")
    antivirus = @("rapida", "completa", "offline", "atualizar", "remover", "ameacas"); analise = @("")
    clamav = @("instalar", "atualizar", "rapida", "completa")
}
$script:CancelSafeRoutines = @("temp", "browserclean", "explorerclean", "cloudclean", "duplicates", "driveraudit", "battery", "trim", "regclean", "recyclebin", "analise")
# Rotina que lê a sentinela e para sozinha: o Defender precisa receber o pedido; a do ClamAV limpa a pasta temporária
$script:CancelSelfRoutines = @("antivirus", "clamav")

function Read-CheckupChildStatus {
    param([string]$Path)
    try {
        if (-not [IO.File]::Exists($Path)) { return $null }
        $raw = [IO.File]::ReadAllText($Path).Trim()
        if (-not $raw) { return $null }
        return ($raw | ConvertFrom-Json)
    } catch { return $null }
}

function Invoke-CheckupBatch {
    if ($script:ItemsProvided -or -not [string]::IsNullOrWhiteSpace($BackupName)) {
        Write-RoutineLog "error" "Lote não aceita itens aprovados nem -BackupName. Nada foi executado." 100 -exitCode 2
        return 2
    }
    $entries = @()
    foreach ($part in ($Lote -split ',')) {
        $p = $part.Trim()
        if (-not $p) { continue }
        $bits = $p -split ':', 2
        $r = $bits[0].ToLowerInvariant()
        $m = if ($bits.Count -gt 1) { $bits[1].ToLowerInvariant() } else { "" }
        if (-not $script:BatchAllowed.ContainsKey($r) -or ($script:BatchAllowed[$r] -notcontains $m)) {
            Write-RoutineLog "error" "Lote recusado: item '$p' fora da lista permitida. Nada foi executado." 100 -exitCode 2
            return 2
        }
        $entries += , @($r, $m)
    }
    if ($entries.Count -gt 1 -and @($entries | Where-Object { $_[0] -eq "antivirus" -and $_[1] -eq "offline" }).Count -gt 0) {
        Write-RoutineLog "error" "A verificação offline reinicia o PC e só pode rodar sozinha. Nada foi executado." 100 -exitCode 2
        return 2
    }
    if ($entries.Count -eq 0 -or $entries.Count -gt 24) {
        Write-RoutineLog "error" "Lote vazio ou com mais de 24 rotinas. Nada foi executado." 100 -exitCode 2
        return 2
    }
    if (-not $script:StatusFileFull) {
        # Sem pasta de status (ex.: tarefa agendada): sem progresso nem cancelamento por arquivo
        $statusDir = $null
    } else {
        $statusDir = [IO.Path]::GetDirectoryName($script:StatusFileFull)
    }
    $cancelFlag = $null
    if ($statusDir) {
        try {
            if ($script:ElevatedStatusDir) {
                $cancelDir = New-CheckupElevatedCancelDir -StatusDir $script:ElevatedStatusDir -ReaderSid $StatusReaderSid
            } else {
                $cancelDir = Join-Path $statusDir "cancel"
                if (-not [IO.Directory]::Exists($cancelDir)) { $null = [IO.Directory]::CreateDirectory($cancelDir) }
                if (Test-CheckupIsReparsePoint $cancelDir) { throw "a pasta de cancelamento é um reparse point" }
            }
            $cancelFlag = Join-Path $cancelDir "cancel.flag"
        } catch {
            Write-RoutineLog "error" "Pasta de cancelamento recusada: $($_.Exception.Message). Nada foi executado." 100 -exitCode 2
            return 2
        }
    }
    $sys32 = [Environment]::GetFolderPath([Environment+SpecialFolder]::System)
    $psExe = Join-Path $sys32 "WindowsPowerShell\v1.0\powershell.exe"
    $taskkill = Join-Path $sys32 "taskkill.exe"
    $total = $entries.Count
    $results = New-Object System.Collections.ArrayList
    $cancelled = $false
    $cancelPending = $false

    for ($i = 0; $i -lt $total; $i++) {
        $r = $entries[$i][0]; $m = $entries[$i][1]
        $label = if ($m) { "$($r):$m" } else { $r }
        if ($cancelFlag -and [IO.File]::Exists($cancelFlag)) { $cancelled = $true }
        if ($cancelled) {
            [void]$results.Add([ordered]@{ rotina = $r; modo = $m; status = "cancelled"; msg = "Não executada: lote cancelado."; exitCode = -1 })
            continue
        }
        $basePct = [int](($i / $total) * 100)
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $childStatus = if ($statusDir) { Join-Path $statusDir "item_$i.json" } else { $null }
        $argLine = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PSCommandPath`" -Rotina $r"
        if ($m) { $argLine += " -Modo $m" }
        if ($childStatus) { $argLine += " -StatusFile `"$childStatus`"" }
        Write-RoutineLog "running" "Lote: $($i + 1) de $($total) - $label..." ([math]::Max(1, $basePct)) -extra @{ batchIndex = $i; batchTotal = $total; current = $r; currentModo = $m; results = @($results) }
        $proc = $null
        try {
            if ($statusDir) {
                $outFile = Join-Path $statusDir "item_$i.out.txt"
                $proc = Start-Process -FilePath $psExe -ArgumentList $argLine -NoNewWindow -PassThru -RedirectStandardOutput $outFile -RedirectStandardError (Join-Path $statusDir "item_$i.err.txt") -ErrorAction Stop
            } else {
                $proc = Start-Process -FilePath $psExe -ArgumentList $argLine -WindowStyle Hidden -PassThru -ErrorAction Stop
            }
            $null = $proc.Handle
        } catch {
            [void]$results.Add([ordered]@{ rotina = $r; modo = $m; status = "error"; msg = "Falha ao iniciar a rotina: $($_.Exception.Message)"; exitCode = 1 })
            continue
        }
        $lastPct = -1
        $lastMsg = $null
        $killedByCancel = $false
        while (-not $proc.WaitForExit(500)) {
            if ($cancelFlag -and -not $cancelPending -and [IO.File]::Exists($cancelFlag)) {
                $cancelPending = $true
                if ($script:CancelSafeRoutines -contains $r) {
                    & $taskkill /PID $proc.Id /T /F 2>$null | Out-Null
                    $killedByCancel = $true
                }
            }
            $cs = if ($childStatus) { Read-CheckupChildStatus $childStatus } else { $null }
            $childPct = if ($cs -and $cs.percent) { [int]$cs.percent } else { 5 }
            $overall = [math]::Min(99, [int]((($i + ($childPct / 100.0)) / $total) * 100))
            $msg = if ($cs -and $cs.msg) { [string]$cs.msg } else { "Executando $label..." }
            # Regrava quando o percentual OU a mensagem da rotina muda (a UI mostra a atividade atual)
            if ($overall -ne $lastPct -or $msg -ne $lastMsg -or $cancelPending) {
                $lastPct = $overall
                $lastMsg = $msg
                if ($cancelPending -and -not $killedByCancel -and $script:CancelSelfRoutines -notcontains $r) { $msg = "Cancelamento pedido: '$label' não pode parar no meio e termina antes do lote parar. $msg" }
                Write-RoutineLog "running" "Lote: $($i + 1) de $($total) - $msg" ([math]::Max(1, $overall)) -processId $proc.Id -extra @{ batchIndex = $i; batchTotal = $total; current = $r; currentModo = $m; cancelPending = $cancelPending; results = @($results) }
            }
        }
        $proc.WaitForExit()
        $code = $proc.ExitCode
        if ($null -eq $code) { $code = -1 }
        $cs = if ($childStatus) { Read-CheckupChildStatus $childStatus } else { $null }
        $entry = [ordered]@{ rotina = $r; modo = $m; exitCode = [int]$code; durationMs = [int]$sw.ElapsedMilliseconds }
        if ($killedByCancel) {
            $entry.status = "cancelled"
            $entry.msg = "Interrompida pelo usuário (PID $($proc.Id) encerrado)."
            $cancelled = $true
        } elseif ($cs -and $cs.status -and $cs.status -ne "running") {
            $entry.status = [string]$cs.status
            $entry.msg = [string]$cs.msg
            foreach ($k in @("metricDeltaMB", "measuredFreedMB", "itemsAffected", "requiresAdmin", "requiresNoAdmin")) {
                if ($null -ne $cs.$k) { $entry[$k] = $cs.$k }
            }
        } elseif (-not $childStatus) {
            # Sem pasta de status (tarefa agendada): o resultado vem só do exit code
            $entry.status = if ($code -eq 0) { "done" } else { "error" }
            $entry.msg = "Código de saída $code."
        } else {
            $entry.status = "error"
            $entry.msg = "A rotina terminou sem gravar resultado (código $code)."
        }
        if ($cancelPending) { $cancelled = $true }
        [void]$results.Add($entry)
    }

    $st = @($results | ForEach-Object { $_.status })
    $okCount = @($st | Where-Object { $_ -eq "done" }).Count
    $badCount = @($st | Where-Object { $_ -eq "error" }).Count
    $mbCounted = 0.0; $mbMeasured = 0.0
    foreach ($e in $results) {
        if ($e.metricDeltaMB) { $mbCounted += [double]$e.metricDeltaMB }
        if ($e.measuredFreedMB) { $mbMeasured += [double]$e.measuredFreedMB }
    }
    $summary = "$okCount de $total rotina(s) concluída(s)"
    if ($cancelled) {
        $final = "cancelled"; $code = 8
        $summary = "Lote cancelado: $summary."
    } elseif ($okCount -eq $total) {
        $final = "done"; $code = 0
        $summary = "Lote concluído: $summary."
    } elseif ($badCount -eq $total) {
        $final = "error"; $code = 1
        $summary = "Lote com falha: nenhuma rotina concluída."
    } else {
        $final = "partial"; $code = 0
        $summary = "Lote parcial: $summary; veja o resultado de cada uma."
    }
    Write-RoutineLog $final $summary 100 -metricDeltaMB ([math]::Round($mbCounted, 2)) -exitCode $code -extra @{ batchTotal = $total; results = @($results); measuredFreedMB = [math]::Round($mbMeasured, 2) }
    return $code
}

if ($Rotina -eq "lote") {
    $batchCode = Invoke-CheckupBatch
    exit $batchCode
}
if (-not [string]::IsNullOrWhiteSpace($Lote)) {
    Write-RoutineLog "error" "-Lote só vale com -Rotina lote." 100 -exitCode 2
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

if ($script:MeasureFreeRoutines -contains $Rotina -and ($Rotina -ne "duplicates" -or $Modo -eq "apply")) {
    $script:FreeBytesBefore = Get-CheckupFixedFreeBytes
}

Write-RoutineLog "running" "Iniciando rotina '$Rotina'..." 10

# Ferramentas nativas por caminho absoluto (System32 real, não o PATH herdado)
$script:Sys32 = [Environment]::GetFolderPath([Environment+SpecialFolder]::System)
function Get-CheckupSys32Tool([string]$Name) { return (Join-Path $script:Sys32 $Name) }

# Status final honesto: done (tudo ok) / partial (parte falhou) / error (nada deu certo)
function Get-CheckupStepOutcome {
    param([int]$Ok, [int]$Failed)
    if ($Failed -le 0) { return "done" }
    if ($Ok -le 0) { return "error" }
    return "partial"
}

# =====================================================================
# Antivírus (Microsoft Defender): só ferramentas do próprio Windows (módulo Defender e MpCmdRun.exe).
# Quem lê e trata os arquivos é o serviço do Defender; este processo só pede e lê o resultado.
# =====================================================================
function Import-CheckupDefenderModule {
    # Caminho absoluto: o PSModulePath inclui pasta do usuário e este processo é elevado
    Import-Module -Name (Join-Path $script:Sys32 "WindowsPowerShell\v1.0\Modules\Defender\Defender.psd1") -ErrorAction Stop
}

function Get-CheckupDefenderCli {
    $exe = Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::ProgramFiles)) "Windows Defender\MpCmdRun.exe"
    if (-not [IO.File]::Exists($exe)) { throw "MpCmdRun.exe não encontrado em '$exe'" }
    return $exe
}

function Get-CheckupWindowsTempDir {
    return (Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::Windows)) "Temp")
}

# Detecções registradas pelo Defender (mais recentes primeiro) e nº de ameaças ainda ativas.
function Get-CheckupThreatReport {
    param([int]$Max = 50)
    $catalog = @{}
    foreach ($t in @(Get-MpThreat -ErrorAction Stop)) { if ($t) { $catalog[[string]$t.ThreatID] = $t } }
    $all = @(Get-MpThreatDetection -ErrorAction Stop | Where-Object { $_ } | Sort-Object InitialDetectionTime -Descending)
    $list = @(foreach ($d in ($all | Select-Object -First $Max)) {
        $t = $catalog[[string]$d.ThreatID]
        $st = [int]$d.ThreatStatusID
        [ordered]@{
            id        = [string]$d.ThreatID
            name      = if ($t) { [string]$t.ThreatName } else { "" }
            severity  = if ($t) { [int]$t.SeverityID } else { 0 }
            status    = $st
            active    = [bool]($t -and $t.IsActive -and (@(2, 3, 4, 5, 6) -notcontains $st))
            time      = if ($d.InitialDetectionTime) { ([datetime]$d.InitialDetectionTime).ToUniversalTime().ToString("o") } else { "" }
            changed   = if ($d.LastThreatStatusChangeTime) { ([datetime]$d.LastThreatStatusChangeTime).ToUniversalTime().ToString("o") } else { "" }
            resources = @(@($d.Resources) | Where-Object { $_ } | Select-Object -First 3 | ForEach-Object { $r = [string]$_; if ($r.Length -gt 300) { $r.Substring(0, 300) } else { $r } })
        }
    })
    return @{
        threats     = $list
        threatTotal = $all.Count
        activeCount = @($catalog.Values | Where-Object { $_.IsActive }).Count
    }
}

# Exclusões do Defender (só leitura). O Windows devolve um texto "N/A: ..." no lugar da lista quando
# ela está escondida: nesse caso falha, para nunca parecer que não há exclusões.
function Get-CheckupExclusions {
    param([int]$Max = 100)
    $pref = Get-MpPreference -ErrorAction Stop
    $all = @(foreach ($k in @("Path", "Extension", "Process", "IpAddress")) {
        foreach ($v in @($pref."Exclusion$k")) {
            $text = [string]$v
            if (-not $text) { continue }
            if ($text -match '^N/A\b') { throw "O Windows não mostrou as exclusões." }
            if ($text.Length -gt 300) { $text = $text.Substring(0, 300) }
            [ordered]@{ type = $k.ToLowerInvariant(); value = $text }
        }
    })
    return @{ exclusions = @($all | Select-Object -First $Max); exclusionsTotal = $all.Count; exclusionsOk = $true }
}

# Pede a verificação ao Defender e espera o fim. Cancelar: mesma sentinela do lote (só a
# existência importa), repassada ao Defender com "MpCmdRun -Scan -Cancel".
# Devolve @{ code; cancelled; confirmed }.
function Invoke-CheckupDefenderScan {
    param([int]$ScanType, [string]$Label)
    $exe = Get-CheckupDefenderCli
    # O MpCmdRun grava o log dele em %TEMP%: processo elevado não escreve no perfil do usuário
    $winTemp = Get-CheckupWindowsTempDir
    $env:TEMP = $winTemp; $env:TMP = $winTemp
    $cancelFlag = if ($script:StatusFileFull) { Join-Path ([IO.Path]::GetDirectoryName($script:StatusFileFull)) "cancel\cancel.flag" } else { $null }

    $proc = Start-Process -FilePath $exe -ArgumentList @("-Scan", "-ScanType", "$ScanType") -PassThru -WindowStyle Hidden -ErrorAction Stop
    $null = $proc.Handle
    # O Defender não informa percentual: o valor fica parado e a UI mostra o tempo decorrido
    Write-RoutineLog "running" "$Label em andamento no Microsoft Defender..." 20 -processId $PID
    $cancelSw = $null
    $lastAsk = -100
    while (-not $proc.WaitForExit(1000)) {
        if (-not $cancelSw -and $cancelFlag -and [IO.File]::Exists($cancelFlag)) {
            $cancelSw = [Diagnostics.Stopwatch]::StartNew()
            Write-RoutineLog "running" "Pedindo ao Microsoft Defender para parar a verificação..." 90 -processId $PID
        }
        if ($cancelSw) {
            $waited = [int]$cancelSw.Elapsed.TotalSeconds
            if ($waited - $lastAsk -ge 15) {
                $lastAsk = $waited
                & $exe -Scan -Cancel | Out-Null
            }
            if ($waited -ge 90) {
                # O Defender não confirmou: solta só o cliente que esta rotina abriu
                Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
                return @{ code = -1; cancelled = $true; confirmed = $false }
            }
        }
    }
    $proc.WaitForExit()
    $code = $proc.ExitCode
    if ($null -eq $code) { $code = -1 }
    return @{ code = [int]$code; cancelled = [bool]$cancelSw; confirmed = $true }
}

# Motivo para NÃO iniciar a verificação offline ("" = pode). Requisitos da Microsoft: Defender como
# antivírus principal, sem ARM, WinRE ligado (desligado, a verificação não roda e não avisa) e
# BitLocker suspenso (ligado, o Windows pode pedir a chave de recuperação ao reiniciar).
function Get-CheckupOfflineScanBlock {
    param($Status)
    $mode = [string]$Status.AMRunningMode
    if ($mode -and $mode -ne "Normal") { return "O Microsoft Defender não é o antivírus principal deste PC (modo $mode)." }
    if ((Get-CheckupOsArchitecture) -match "ARM") { return "A verificação offline não existe em PCs com processador ARM." }
    # A saída do reagentc é traduzida; o caminho do WinRE só aparece quando ele está ligado
    if ((Get-CheckupWinReInfo) -notmatch "GLOBALROOT\\.+") { return "O Ambiente de Recuperação do Windows está desligado. Ligue com 'reagentc /enable' em um terminal de Administrador e tente de novo." }
    $prot = $null
    try { $prot = Get-CheckupSystemBitLockerStatus } catch {}
    if ($null -eq $prot) { return "Não foi possível conferir o BitLocker, e com ele ligado o Windows pode pedir a chave de recuperação ao reiniciar." }
    if ($prot -ne 0) { return "O BitLocker está ligado no disco do Windows, e o PC pode pedir a chave de recuperação ao reiniciar. Tenha a chave em mãos, suspenda o BitLocker e tente de novo." }
    return ""
}

function Get-CheckupOsArchitecture {
    return "$env:PROCESSOR_ARCHITECTURE $env:PROCESSOR_ARCHITEW6432"
}

function Get-CheckupWinReInfo {
    return ((& (Get-CheckupSys32Tool "reagentc.exe") /info 2>&1 | Out-String))
}

# ProtectionStatus do volume do Windows: 0 = sem proteção ou suspenso, 1 = ligado, 2 = desconhecido
function Get-CheckupSystemBitLockerStatus {
    $drive = [IO.Path]::GetPathRoot([Environment]::GetFolderPath([Environment+SpecialFolder]::Windows)).Substring(0, 2)
    $vol = Get-CimInstance -Namespace "root/cimv2/Security/MicrosoftVolumeEncryption" -ClassName Win32_EncryptableVolume -ErrorAction Stop | Where-Object { $_.DriveLetter -eq $drive } | Select-Object -First 1
    if (-not $vol) { return $null }
    return [int]$vol.ProtectionStatus
}

# Executa o modo pedido e devolve o exit code (o status final já sai gravado).
function Invoke-CheckupAntivirus {
    param([string]$Acao)
    if (@("rapida", "completa", "offline", "atualizar", "remover", "ameacas") -notcontains $Acao) {
        Write-RoutineLog "error" "Modo de antivírus desconhecido. Nada foi executado." 100 -exitCode 2
        return 2
    }
    Import-CheckupDefenderModule
    $mp = $null
    try { $mp = Get-MpComputerStatus -ErrorAction Stop } catch {}
    if (-not $mp -or -not $mp.AntivirusEnabled) {
        Write-RoutineLog "error" "O Microsoft Defender está desligado ou outro antivírus cuida deste PC. Use o antivírus ativo para esta ação." 100 -exitCode 1
        return 1
    }

    if ($Acao -eq "atualizar") {
        $before = [string]$mp.AntivirusSignatureVersion
        Write-RoutineLog "running" "Baixando as definições de vírus mais recentes..." 40
        Update-MpSignature -ErrorAction Stop | Out-Null
        $now = Get-MpComputerStatus -ErrorAction Stop
        $after = [string]$now.AntivirusSignatureVersion
        $msg = if ($after -ne $before) { "Definições atualizadas da versão $before para a $after." } else { "As definições já estavam na versão mais recente ($after)." }
        Write-RoutineLog "done" $msg 100
        return 0
    }

    if ($Acao -eq "offline") {
        Write-RoutineLog "running" "Conferindo se este PC aceita a verificação offline..." 20
        $why = Get-CheckupOfflineScanBlock -Status $mp
        if ($why) {
            Write-RoutineLog "error" "$why O PC não será reiniciado." 100 -exitCode 1
            return 1
        }
        # O Windows reinicia na hora: nada depois desta chamada tem garantia de rodar
        Write-RoutineLog "running" "Reiniciando o Windows para a verificação offline..." 90
        Start-MpWDOScan -ErrorAction Stop | Out-Null
        Write-RoutineLog "done" "Verificação offline marcada. O Windows vai reiniciar agora; o resultado aparece depois na lista de ameaças." 100
        return 0
    }

    if ($Acao -eq "ameacas") {
        $rep = Get-CheckupThreatReport
        $msg = if ($rep.threatTotal -eq 0) { "O Microsoft Defender não tem nenhuma ameaça registrada." } else { "$($rep.threatTotal) detecção(ões) no registro do Defender; $($rep.activeCount) ameaça(s) ainda ativa(s)." }
        try {
            $exc = Get-CheckupExclusions
            $msg += if ($exc.exclusionsTotal -eq 0) { " Nenhuma exclusão configurada." } else { " $($exc.exclusionsTotal) exclusão(ões) configurada(s)." }
        } catch {
            $exc = @{ exclusions = @(); exclusionsTotal = 0; exclusionsOk = $false }
            $msg += " Não foi possível ler as exclusões."
        }
        foreach ($k in $exc.Keys) { $rep[$k] = $exc[$k] }
        Write-RoutineLog "done" $msg 100 -extra $rep
        return 0
    }

    if ($Acao -eq "remover") {
        $n = (Get-CheckupThreatReport).activeCount
        if ($n -eq 0) {
            Write-RoutineLog "done" "Não há ameaça ativa para remover." 100 -extra (Get-CheckupThreatReport)
            return 0
        }
        Write-RoutineLog "running" "Removendo $n ameaça(s) ativa(s) pelo Microsoft Defender..." 40
        $err = $null
        try { Remove-MpThreat -ErrorAction Stop | Out-Null } catch { $err = $_.Exception.Message }
        # Confere o estado real depois
        $rep = Get-CheckupThreatReport
        $left = [int]$rep.activeCount
        if ($left -eq 0) {
            Write-RoutineLog "done" "$n ameaça(s) ativa(s) tratada(s) pelo Microsoft Defender." 100 -itemsAffected $n -extra $rep
            return 0
        }
        $detail = if ($err) { " ($err)" } else { "" }
        $final = if ($left -lt $n) { "partial" } else { "error" }
        $code = if ($left -lt $n) { 0 } else { 1 }
        Write-RoutineLog $final "$left ameaça(s) continua(m) ativa(s)$detail. Abra a Segurança do Windows para ver a ação pedida; pode ser preciso reiniciar." 100 -itemsAffected ([math]::Max(0, $n - $left)) -exitCode $code -extra $rep
        return $code
    }

    # rapida | completa
    $label = if ($Acao -eq "completa") { "Verificação completa" } else { "Verificação rápida" }
    $start = [DateTime]::UtcNow
    $scan = Invoke-CheckupDefenderScan -ScanType $(if ($Acao -eq "completa") { 2 } else { 1 }) -Label $label
    if ($scan.cancelled) {
        $msg = if ($scan.confirmed) { "$label interrompida a seu pedido. O PC não foi verificado por inteiro." } else { "O CheckUP parou de acompanhar, mas o Defender não confirmou a parada. A verificação pode continuar em segundo plano." }
        Write-RoutineLog "cancelled" $msg 100 -exitCode 8
        return 8
    }
    $rep = $null
    try { $rep = Get-CheckupThreatReport } catch {}
    if (-not $rep) {
        # Sem a lista não dá para afirmar que o PC está limpo
        if ($scan.code -eq 0) {
            Write-RoutineLog "warning" "$label concluída, mas o Defender não devolveu a lista de ameaças. Confira o Histórico de proteção na Segurança do Windows." 100
            return 0
        }
        Write-RoutineLog "error" "$label falhou no Microsoft Defender (código $($scan.code))." 100 -exitCode 1
        return 1
    }
    $found = @($rep.threats | Where-Object {
        ($_.time -and ([DateTime]::Parse($_.time, $null, [Globalization.DateTimeStyles]::RoundtripKind) -ge $start)) -or
        ($_.changed -and ([DateTime]::Parse($_.changed, $null, [Globalization.DateTimeStyles]::RoundtripKind) -ge $start))
    }).Count
    $rep.found = $found
    $active = [int]$rep.activeCount
    if ($scan.code -ne 0 -and $found -eq 0 -and $active -eq 0) {
        Write-RoutineLog "error" "$label não terminou direito (código $($scan.code) do Defender). Pode haver outra verificação em andamento; tente de novo em alguns minutos." 100 -exitCode 1 -extra $rep
        return 1
    }
    if ($active -gt 0) {
        Write-RoutineLog "warning" "$label concluída: $active ameaça(s) ativa(s) precisa(m) da sua ação." 100 -itemsAffected $found -extra $rep
    } elseif ($scan.code -ne 0) {
        Write-RoutineLog "warning" "$label encontrou $found ameaça(s), e o Defender ainda pede uma ação sua. Abra a Segurança do Windows." 100 -itemsAffected $found -extra $rep
    } elseif ($found -gt 0) {
        Write-RoutineLog "warning" "$label concluída: $found ameaça(s) encontrada(s) e tratada(s) pelo Defender." 100 -itemsAffected $found -extra $rep
    } else {
        Write-RoutineLog "done" "$label concluída: nenhuma ameaça encontrada." 100 -extra $rep
    }
    return 0
}

switch ($Rotina) {
    "dns" {
        # -Modo flush: só limpa o cache DNS (não exige admin; usado pela Manutenção Geral)
        if ($Modo -eq "flush") {
            try {
                Write-RoutineLog "running" "Limpando cache DNS..." 40
                # Em builds recentes do Windows 11, "ipconfig /flushdns" sem admin devolve 1
                # ("A operação solicitada requer elevação"). Clear-DnsClientCache (módulo DnsClient,
                # nativo) limpa o cache sem elevação; o ipconfig fica como alternativa.
                $dnsFlushOk = $false; $dnsFlushErr = ""
                if (Get-Command Clear-DnsClientCache -ErrorAction SilentlyContinue) {
                    try { Clear-DnsClientCache -ErrorAction Stop; $dnsFlushOk = $true }
                    catch { $dnsFlushErr = $_.Exception.Message }
                }
                if (-not $dnsFlushOk) {
                    & (Get-CheckupSys32Tool "ipconfig.exe") /flushdns | Out-Null
                    if ($LASTEXITCODE -eq 0) { $dnsFlushOk = $true }
                    elseif ($dnsFlushErr) { $dnsFlushErr = "$dnsFlushErr; ipconfig /flushdns código $LASTEXITCODE" }
                    else { $dnsFlushErr = "ipconfig /flushdns código $LASTEXITCODE" }
                }
                if ($dnsFlushOk) {
                    Write-RoutineLog "done" "Cache DNS limpo." 100
                } else {
                    Write-RoutineLog "error" "Não foi possível limpar o cache DNS ($dnsFlushErr)." 100 -exitCode 1
                    exit 1
                }
            } catch {
                Write-RoutineLog "error" "Falha ao limpar o cache DNS: $($_.Exception.Message)" 100 -exitCode 1
                exit 1
            }
            break
        }
        try {
            if (-not (Test-CheckupAdminPrivilege)) { Write-CheckupAdminRequired }
            $okSteps = 0; $failed = @()
            Write-RoutineLog "running" "Limpando cache DNS..." 30
            & (Get-CheckupSys32Tool "ipconfig.exe") /flushdns | Out-Null
            if ($LASTEXITCODE -eq 0) { $okSteps++ } else { $failed += "ipconfig /flushdns (código $LASTEXITCODE)" }
            Write-RoutineLog "running" "Redefinindo sockets e pilha TCP/IP..." 60
            & (Get-CheckupSys32Tool "netsh.exe") winsock reset | Out-Null
            if ($LASTEXITCODE -eq 0) { $okSteps++ } else { $failed += "netsh winsock reset (código $LASTEXITCODE)" }
            & (Get-CheckupSys32Tool "netsh.exe") int ip reset | Out-Null
            # netsh int ip reset devolve 1 quando alguma entrada não pôde ser redefinida (ex.: em uso)
            if ($LASTEXITCODE -eq 0) { $okSteps++ } else { $failed += "netsh int ip reset (código $LASTEXITCODE)" }
            $dnsOutcome = Get-CheckupStepOutcome $okSteps $failed.Count
            if ($dnsOutcome -eq "done") {
                Write-RoutineLog "done" "Cache DNS limpo, Winsock e TCP/IP redefinidos. Reinicie o Windows para concluir." 100
            } else {
                Write-RoutineLog $dnsOutcome "Rede: $okSteps etapa(s) ok; falharam: $($failed -join '; ')." 100 -exitCode $(if ($dnsOutcome -eq "error") { 1 } else { 0 })
                if ($dnsOutcome -eq "error") { exit 1 }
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
            # Volume do sistema ($env:SystemDrive do Windows, não o primeiro disco físico)
            $sysLetter = ([IO.Path]::GetPathRoot([Environment]::GetFolderPath([Environment+SpecialFolder]::Windows))).Substring(0, 1)
            Write-RoutineLog "running" "Detectando o tipo de mídia do disco do volume $($sysLetter):..." 30
            $media = Get-CheckupVolumeMediaType -DriveLetter $sysLetter
            if ($media -eq "HDD") {
                Write-RoutineLog "running" "Desfragmentando o volume $($sysLetter): (HDD)..." 60
                Optimize-Volume -DriveLetter $sysLetter -Defrag -ErrorAction Stop | Out-Null
                Write-RoutineLog "done" "Desfragmentação concluída no volume $($sysLetter): (HDD)." 100
            } else {
                # SSD ou tipo não informado (comum em VMs/RAID): ReTrim; se o volume não suportar, é erro real
                Write-RoutineLog "running" "Executando ReTrim no volume $($sysLetter): ($media)..." 60
                Optimize-Volume -DriveLetter $sysLetter -ReTrim -ErrorAction Stop | Out-Null
                Write-RoutineLog "done" "ReTrim executado no volume $($sysLetter): ($media)." 100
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
            $sfcOutput = & (Get-CheckupSys32Tool "sfc.exe") /scannow
            $exitCode = $LASTEXITCODE

            # SFC: 0 = nenhuma violação; 1 = violações reparadas; demais = não reparado / não executou
            if ($exitCode -eq 0) {
                Write-RoutineLog "done" "Proteção de Recursos do Windows não encontrou nenhuma violação de integridade." 100
            } elseif ($exitCode -eq 1) {
                Write-RoutineLog "done" "Arquivos corrompidos foram localizados e reparados pelo SFC." 100
            } else {
                Write-RoutineLog "partial" "O SFC terminou com o código $exitCode (violações não reparadas ou verificação incompleta). Veja %windir%\Logs\CBS\CBS.log e rode o DISM /RestoreHealth." 100 -exitCode $exitCode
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
            $wingetCmd = Get-Command winget.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($wingetCmd) {
                & $wingetCmd.Source upgrade --all --silent --accept-package-agreements --accept-source-agreements --disable-interactivity | Out-Null
                $wgCode = $LASTEXITCODE
                # 0 = ok; 0x8A15002B = nenhuma atualização aplicável (nada a fazer)
                if ($wgCode -eq 0 -or $wgCode -eq -1978335189) {
                    Write-RoutineLog "done" "Winget: programas verificados; todas as atualizações disponíveis foram aplicadas." 100
                } else {
                    $hex = '0x{0:X8}' -f $wgCode
                    Write-RoutineLog "partial" "Winget terminou com o código $($hex): uma ou mais atualizações falharam ou foram adiadas (programa aberto, reinício pendente ou instalador interativo)." 100 -exitCode 0
                }
            } else {
                Write-RoutineLog "warning" "O Winget (Instalador de Aplicativos) não está disponível neste Windows; nada foi atualizado." 100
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
            $stopFail = @()
            foreach ($svcName in @("wuauserv", "bits")) {
                try { Stop-Service -Name $svcName -Force -ErrorAction Stop } catch { $stopFail += $svcName }
            }
            if ($stopFail.Count -gt 0) {
                # Com o serviço rodando, a pasta Download fica em uso: não limpa pela metade
                Start-Service -Name wuauserv, bits -ErrorAction SilentlyContinue
                Write-RoutineLog "error" "Não foi possível parar $($stopFail -join ', '); o cache do Windows Update não foi tocado." 100 -exitCode 1
                exit 1
            }

            Write-RoutineLog "running" "Limpando fila de downloads corrompidos do Windows Update..." 55
            $downDir = Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::Windows)) "SoftwareDistribution\Download"
            $wuStats = New-CheckupCleanStats
            Clear-CheckupDirectorySafe -LiteralPath $downDir -Stats $wuStats

            Write-RoutineLog "running" "Reiniciando serviços do Windows Update..." 80
            $startFail = @()
            foreach ($svcName in @("bits", "wuauserv")) {
                try { Start-Service -Name $svcName -ErrorAction Stop } catch { $startFail += $svcName }
            }
            $wuMb = [math]::Round($wuStats.Bytes / 1MB, 2)
            if ($startFail.Count -gt 0) {
                Write-RoutineLog "partial" "Cache de download limpo ($($wuStats.Files) arquivo(s), ~$wuMb MB), mas $($startFail -join ', ') não voltou a iniciar. O Windows inicia sob demanda; reinicie se o Windows Update falhar." 100 -metricDeltaMB $wuMb -itemsAffected $wuStats.Files
            } else {
                Write-RoutineLog "done" "Serviços do Windows Update reiniciados e cache de download redefinido ($($wuStats.Files) arquivo(s), ~$wuMb MB)." 100 -metricDeltaMB $wuMb -itemsAffected $wuStats.Files
            }
        } catch {
            Write-RoutineLog "error" "Falha ao reparar Windows Update: $($_.Exception.Message)" 100 -exitCode 1
            exit 1
        }
    }

    "shield" {
        if (-not (Test-CheckupAdminPrivilege)) { Write-CheckupAdminRequired }
        try {
            Write-RoutineLog "running" "Restaurando proteções em tempo real e nuvem do Windows Defender..." 50
            $setErr = $null
            try {
                Set-MpPreference -DisableRealtimeMonitoring $false -MAPSReporting 2 -SubmitSamplesConsent 1 -ErrorAction Stop
            } catch { $setErr = $_.Exception.Message }
            # Confere o estado real depois (Proteção contra Adulteração ou outro antivírus podem impedir)
            $mp = $null
            try { $mp = Get-MpComputerStatus -ErrorAction Stop } catch {}
            if ($mp -and $mp.RealTimeProtectionEnabled) {
                Write-RoutineLog "done" "Proteção em tempo real do Microsoft Defender ativa; proteção de nuvem configurada." 100
            } elseif ($mp) {
                Write-RoutineLog "error" "A proteção em tempo real do Defender continua desativada$(if ($setErr) { " ($setErr)" }). Verifique a Proteção contra Adulteração ou se outro antivírus gerencia o Windows." 100 -exitCode 1
                exit 1
            } else {
                Write-RoutineLog "error" "O Microsoft Defender não respondeu (desativado por outro antivírus ou pela política)$(if ($setErr) { ": $setErr" })." 100 -exitCode 1
                exit 1
            }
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
                Write-RoutineLog "done" "Nenhuma bateria encontrada (desktop ou bateria não reportada pelo ACPI)." 100
            } else {
                Write-RoutineLog "running" "Gerando relatório detalhado de integridade e ciclos via powercfg..." 60
                $reportDir = Join-Path $env:USERPROFILE "checkup_relatorios"
                if (-not [IO.Directory]::Exists($reportDir)) { $null = [IO.Directory]::CreateDirectory($reportDir) }
                if (Test-CheckupIsReparsePoint $reportDir) { throw "a pasta de relatórios é um reparse point" }
                $reportPath = Join-Path $reportDir "battery_report.html"

                & (Get-CheckupSys32Tool "powercfg.exe") /batteryreport /output "$reportPath" | Out-Null
                $pcCode = $LASTEXITCODE
                if ($pcCode -ne 0 -or -not [IO.File]::Exists($reportPath)) {
                    Write-RoutineLog "error" "O powercfg não gerou o relatório de bateria (código $pcCode)." 100 -exitCode 1
                    exit 1
                }

                $statusMsg = "Relatório oficial de bateria gerado em: $reportPath"
                try {
                    $design = (Get-CimInstance -Namespace root\wmi -ClassName BatteryStaticData -ErrorAction Stop | Select-Object -First 1).DesignedCapacity
                    $full = (Get-CimInstance -Namespace root\wmi -ClassName BatteryFullChargedCapacity -ErrorAction Stop | Select-Object -First 1).FullChargedCapacity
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
        if (-not (Test-CheckupAdminPrivilege)) { Write-CheckupAdminRequired }
        try {
            Write-RoutineLog "running" "Configurando perfil de serviços e plano de energia ($Modo)..." 20
            $script:ProfileOk = 0
            $script:ProfileFail = @()

            # Conta sucesso/falha de cada ajuste (nada de "concluído" quando o Windows recusou)
            function Set-ServiceSafe($name, $startupType, $action) {
                $svc = Get-Service -Name $name -ErrorAction SilentlyContinue
                if (-not $svc) { return }   # serviço inexistente nesta edição: não conta como falha
                try {
                    Set-Service -Name $name -StartupType $startupType -ErrorAction Stop
                    if ($action -eq "Start" -and $svc.Status -ne "Running") {
                        Start-Service -Name $name -ErrorAction Stop
                    } elseif ($action -eq "Stop" -and $svc.Status -eq "Running") {
                        Stop-Service -Name $name -Force -ErrorAction Stop
                    }
                    $script:ProfileOk++
                } catch {
                    $script:ProfileFail += $name
                }
            }

            function Set-PowerPlanSafe($guid, $label) {
                & (Get-CheckupSys32Tool "powercfg.exe") /setactive $guid 2>$null | Out-Null
                if ($LASTEXITCODE -eq 0) { $script:ProfileOk++ } else { $script:ProfileFail += "plano de energia $label (não existe neste PC ou foi recusado)" }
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
                    Set-PowerPlanSafe "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c" "Alto Desempenho"
                    $profileLabel = "Gamer"
                }
                "economia" {
                    Write-RoutineLog "running" "Ajustando serviços para economia de energia e baixo consumo..." 40
                    Set-ServiceSafe "SysMain" "Manual" "Stop"
                    Set-ServiceSafe "WSearch" "Manual" "Stop"
                    Set-ServiceSafe "Spooler" "Automatic" "Start"
                    Set-ServiceSafe "DiagTrack" "Manual" "Stop"
                    Write-RoutineLog "running" "Ativando plano de Economia de Energia..." 80
                    Set-PowerPlanSafe "a1841308-3541-4fab-bc81-f71556f20b4a" "Economia de Energia"
                    $profileLabel = "Economia"
                }
                default {
                    Write-RoutineLog "running" "Restaurando serviços essenciais ao padrão recomendado da Microsoft..." 40
                    Set-ServiceSafe "SysMain" "Automatic" "Start"
                    Set-ServiceSafe "WSearch" "Automatic" "Start"
                    Set-ServiceSafe "Spooler" "Automatic" "Start"
                    Set-ServiceSafe "DiagTrack" "Automatic" "Start"
                    Set-ServiceSafe "MapsBroker" "Automatic" "Start"
                    Write-RoutineLog "running" "Ativando plano de energia Equilibrado..." 80
                    Set-PowerPlanSafe "381b4222-f694-41f0-9685-ff5bb260df2e" "Equilibrado"
                    $profileLabel = "Equilibrado"
                }
            }

            $pOutcome = Get-CheckupStepOutcome $script:ProfileOk $script:ProfileFail.Count
            if ($pOutcome -eq "done") {
                Write-RoutineLog "done" "Perfil $profileLabel aplicado: $($script:ProfileOk) ajuste(s) de serviços e energia confirmados." 100
            } else {
                Write-RoutineLog $pOutcome "Perfil $($profileLabel): $($script:ProfileOk) ajuste(s) aplicado(s); falharam: $($script:ProfileFail -join ', ')." 100 -exitCode $(if ($pOutcome -eq "error") { 1 } else { 0 })
                if ($pOutcome -eq "error") { exit 1 }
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
                Start-Process -FilePath (Get-CheckupSys32Tool "rstrui.exe") -ErrorAction Stop
                Write-RoutineLog "done" "Interface de Restauração do Sistema aberta com sucesso." 100
            } else {
                if (-not (Test-CheckupAdminPrivilege)) { Write-CheckupAdminRequired }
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
        # -Modo user: backup do HKCU, SEM elevação (exit 6 se elevado), com -BackupName opcional.
        if ($Modo -eq "user") {
            if (Test-CheckupAdminPrivilege) { Write-CheckupNoAdminRequired }
            try {
                Restore-CheckupUserRegistryBackup -BackupName $BackupName
            } catch {
                Write-RoutineLog "error" "Falha na restauração do Registro do usuário: $($_.Exception.Message)" 100 -exitCode 1
                exit 1
            }
        } else {
            if (-not [string]::IsNullOrWhiteSpace($BackupName)) {
                Write-RoutineLog "error" "-BackupName só vale com -Modo user. Nenhuma chave foi alterada." 100 -exitCode 2
                exit 2
            }
            try {
                Restore-CheckupRegistryBackup -BackupPath $Modo
            } catch {
                Write-RoutineLog "error" "Falha na restauração do registro: $($_.Exception.Message)" 100 -exitCode 1
                exit 1
            }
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
            # Padrão é SCAN (somente leitura). Só remove com -Modo apply (HKLM, elevado) ou
            # -Modo applyuser (HKCU, SEM elevação → exit 6 se elevado), e só os itens aprovados
            # na prévia (-ItemsB64 ou -ItemsFile + -ItemsSha256 obrigatório nos dois modos).
            $isApplyUser = ($Modo -eq "applyuser")
            $isApply = ($Modo -eq "apply") -or $isApplyUser
            if ($isApplyUser -and (Test-CheckupAdminPrivilege)) { Write-CheckupNoAdminRequired }
            if (-not $isApply) {
                Invoke-CheckupRegistryCleaner -DryRun:$true
            } else {
                if ($null -eq $script:ApprovedItemsJson) {
                    Write-RoutineLog "error" "Limpeza de Registro recusada: -Modo $Modo exige os itens aprovados na prévia (-ItemsB64 ou -ItemsFile com -ItemsSha256). Nada foi removido." 100 -exitCode 2
                    exit 2
                }
                if (-not [string]::IsNullOrWhiteSpace($ItemsFile) -and [string]::IsNullOrWhiteSpace($ItemsSha256)) {
                    Write-RoutineLog "error" "Limpeza de Registro recusada: -ItemsFile exige -ItemsSha256. Nada foi removido." 100 -exitCode 2
                    exit 2
                }
                $approved = $null
                try {
                    $approved = ConvertFrom-CheckupApprovedRegJson -Json $script:ApprovedItemsJson
                } catch {
                    Write-RoutineLog "error" "Lista de itens aprovados inválida ($($_.Exception.Message)). Nada foi removido." 100 -exitCode 2
                    exit 2
                }
                $hive = if ($isApplyUser) { "User" } else { "Machine" }
                Invoke-CheckupRegistryCleaner -DryRun:$false -ApprovedItems $approved -Hive $hive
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
            $before = Get-CheckupRecycleBinItemCount
            $clearErr = $null
            if ($before -ne 0) {
                try { Clear-RecycleBin -Force -ErrorAction Stop } catch { $clearErr = $_.Exception.Message }
            }
            $after = Get-CheckupRecycleBinItemCount
            if ($before -eq 0) {
                Write-RoutineLog "done" "A Lixeira já estava vazia." 100
            } elseif ($after -eq 0) {
                Write-RoutineLog "done" "Lixeira esvaziada ($before item(ns) removido(s))." 100 -itemsAffected $before
            } elseif ($after -gt 0 -and $before -gt 0 -and $after -lt $before) {
                Write-RoutineLog "partial" "Lixeira esvaziada em parte: $($before - $after) de $before item(ns) removido(s); $after continuam (em uso ou sem permissão)." 100 -itemsAffected ($before - $after)
            } else {
                Write-RoutineLog "error" "A Lixeira não foi esvaziada$(if ($clearErr) { ": $clearErr" } else { '.' })" 100 -exitCode 1
                exit 1
            }
        } catch {
            Write-RoutineLog "error" "Falha ao esvaziar lixeira: $($_.Exception.Message)" 100 -exitCode 1
            exit 1
        }
    }

    "duplicates" {
        # Escanear -> listar -> confirmar: o modo padrão só lista (prévia com os grupos por SHA-256);
        # -Modo apply manda para a Lixeira SÓ os itens aprovados (-ItemsFile + -ItemsSha256), depois de
        # reconferir caminho, tamanho e SHA-256 de cada um e de que a cópia mantida continua lá.
        if (Test-CheckupAdminPrivilege) { Write-CheckupNoAdminRequired }
        try {
            $dupRoot = Join-Path $env:USERPROFILE "Downloads"
            if ($Modo -eq "apply") {
                if ($null -eq $script:ApprovedItemsJson) {
                    Write-RoutineLog "error" "Remoção de duplicados recusada: -Modo apply exige os itens aprovados na prévia (-ItemsFile com -ItemsSha256). Nada foi removido." 100 -exitCode 2
                    exit 2
                }
                if (-not [string]::IsNullOrWhiteSpace($ItemsFile) -and [string]::IsNullOrWhiteSpace($ItemsSha256)) {
                    Write-RoutineLog "error" "Remoção de duplicados recusada: -ItemsFile exige -ItemsSha256. Nada foi removido." 100 -exitCode 2
                    exit 2
                }
                Remove-CheckupApprovedDuplicates -Json $script:ApprovedItemsJson -Root $dupRoot
            } else {
                Find-CheckupDuplicateFiles -SearchPath $dupRoot -Preview | Out-Null
            }
        } catch {
            Write-RoutineLog "error" "Falha na rotina de duplicados: $($_.Exception.Message)" 100 -exitCode 1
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

    "antivirus" {
        if (-not (Test-CheckupAdminPrivilege)) { Write-CheckupAdminRequired }
        $avCode = 1
        try {
            $avCode = Invoke-CheckupAntivirus -Acao $Modo.ToLowerInvariant()
        } catch {
            Write-RoutineLog "error" "Falha no antivírus: $($_.Exception.Message)" 100 -exitCode 1
        }
        exit $avCode
    }

    "analise" {
        # Lê pastas do usuário: só sem elevação
        if (Test-CheckupAdminPrivilege) { Write-CheckupNoAdminRequired }
        $anCode = 1
        try {
            . (Join-Path $PSScriptRoot "AnaliseAmeacas.ps1")
            $anCode = Invoke-CheckupThreatAnalysis
        } catch {
            Write-RoutineLog "error" "Falha na análise: $($_.Exception.Message)" 100 -exitCode 1
        }
        exit $anCode
    }

    "clamav" {
        # Lê pastas do usuário e guarda a base no perfil: só sem elevação (o instalador pede o próprio UAC)
        if (Test-CheckupAdminPrivilege) { Write-CheckupNoAdminRequired }
        $clCode = 1
        try {
            . (Join-Path $PSScriptRoot "VerificacaoClamAv.ps1")
            $clCode = Invoke-CheckupClam -Acao $Modo.ToLowerInvariant()
        } catch {
            Write-RoutineLog "error" "Falha no ClamAV: $($_.Exception.Message)" 100 -exitCode 1
        }
        exit $clCode
    }
}

} finally {
    if ($script:ElevatedStatusDir) {
        Remove-CheckupElevatedStatusDir -Path $script:ElevatedStatusDir -DelaySeconds 2
    }
}
