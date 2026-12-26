# =====================================================================
# CheckUP Windows - Testes da rotina 'clamav' (npm run test:clamav)
# Carrega core/VerificacaoClamAv.ps1 com assinatura, Winget e motor de mentira: nada é instalado
# nem baixado. Com -RealClamScan <caminho>, roda também o clamscan verdadeiro com uma lista de teste.
# =====================================================================
param([string]$RealClamScan = "")
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
. (Join-Path (Join-Path (Split-Path -Parent $PSScriptRoot) "core") "VerificacaoClamAv.ps1")

$script:Pass = 0; $script:Fail = 0
function Check([bool]$Ok, [string]$Name) {
    if ($Ok) { $script:Pass++; Write-Host "  [PASS] $Name" }
    else { $script:Fail++; Write-Host "  [FAIL] $Name (status '$($script:Last.status)'; msg '$($script:Last.msg)')" }
}
function Write-RoutineLog([string]$status, [string]$msg, [int]$percent = 100, [int]$itemsAffected = 0, [int]$exitCode = 0, [int]$processId = 0, [hashtable]$extra = $null) {
    $script:Last = [PSCustomObject]@{ status = $status; msg = $msg; exitCode = $exitCode; itemsAffected = $itemsAffected; extra = $extra }
}
function Get-AuthenticodeSignature { [CmdletBinding()] param($LiteralPath) [PSCustomObject]@{ Status = $script:Sig } }
function Get-CimInstance { [CmdletBinding()] param($ClassName) [PSCustomObject]@{ FreePhysicalMemory = $script:FreeKB } }
function Clear-CheckupDirectorySafe([string]$LiteralPath) { foreach ($f in [IO.Directory]::GetFiles($LiteralPath)) { [IO.File]::Delete($f) } }
$realPaths = Get-CheckupClamPaths
$realTool = ${function:Invoke-CheckupClamTool}

$tmp = Join-Path ([IO.Path]::GetTempPath()) ("checkup-clam-" + [guid]::NewGuid().ToString("N"))
$data = Join-Path $tmp "dados"; $files = Join-Path $tmp "arquivos"; $cloud = Join-Path $files "Nuvem (x)"
foreach ($d in @($data, $files, $cloud, (Join-Path $files "sub"))) { $null = [IO.Directory]::CreateDirectory($d) }
$tempBefore = $env:TEMP; $tmpBefore = $env:TMP; $cloudBefore = $env:OneDrive
$fake = @{ root = $data; db = (Join-Path $data "db"); tmp = (Join-Path $data "tmp"); stamp = (Join-Path $data "atualizado.txt"); conf = (Join-Path $data "freshclam.conf")
    scanner = (Join-Path $tmp "clamscan.exe"); updater = (Join-Path $tmp "freshclam.exe"); certs = (Join-Path $tmp "certs") }
function Get-CheckupClamPaths { return $fake }
function Get-CheckupClamRoots([string]$Acao) { return @($files, (Join-Path $files "sub"), $cloud, (Join-Path $files "nao-existe")) }
function Invoke-CheckupClamTool {
    param([string]$Exe, [string[]]$Arguments, [string]$Message, [int]$Percent)
    $script:Calls += , @($Exe, $Arguments)
    if ($Exe -eq $fake.updater) {
        if ($script:Update.code -eq 0) { foreach ($n in @("main.cvd", "daily.cld")) { [IO.File]::WriteAllText((Join-Path $fake.db $n), "x") } }
        return $script:Update
    }
    return $script:Scan
}
function New-Result([int]$Code, [string[]]$Lines = @(), [bool]$Cancelled = $false) { return @{ code = $Code; cancelled = $Cancelled; lines = $Lines; errors = @() } }
function Get-Summary([int]$Files = 9, [int]$Signatures = 8000000) { return @("----------- SCAN SUMMARY -----------", "Known viruses: $Signatures", "Scanned files: $Files", "Infected files: 0") }
function Invoke-Test([string]$Acao) { $script:Calls = @(); return (Invoke-CheckupClam -Acao $Acao) }
$script:Sig = "Valid"; $script:FreeKB = 8GB / 1KB; $script:Update = New-Result 0; $script:Scan = New-Result 0 (Get-Summary)
$env:OneDrive = $cloud

try {
    Write-Host "`n[1] Instalação e confiança"
    Check ((Invoke-Test "remover") -eq 2) "modo desconhecido é recusado"
    Check ((Invoke-Test "rapida") -eq 1 -and $script:Last.msg -match "não está instalado" -and $script:Calls.Count -eq 0) "sem o ClamAV nada é aberto"
    foreach ($e in @($fake.scanner, $fake.updater)) { [IO.File]::WriteAllText($e, "x") }
    foreach ($s in @("NotSigned", "HashMismatch", "UnknownError")) {
        $script:Sig = $s
        Check ((Invoke-Test "rapida") -eq 1 -and $script:Last.msg -match "assinatura" -and $script:Calls.Count -eq 0) "assinatura '$s' -> não abre"
    }
    $script:Sig = "Valid"
    Check ((Invoke-Test "instalar") -eq 0 -and $script:Last.status -eq "done" -and [IO.File]::Exists($fake.stamp)) "já instalado: só baixa a lista"
    [IO.File]::Delete($fake.scanner)
    function Get-Command { [CmdletBinding()] param($Name, $CommandType) $null }
    Check ((Invoke-Test "instalar") -eq 1 -and $script:Last.msg -match "Winget") "sem Winget avisa"
    Remove-Item function:Get-Command
    [IO.File]::WriteAllText($fake.scanner, "x")

    Write-Host "`n[2] Lista de vírus"
    [void](Invoke-Test "rapida")
    Check ($script:Calls.Count -eq 1) "lista de hoje não é baixada de novo"
    [IO.File]::SetLastWriteTimeUtc($fake.stamp, [DateTime]::UtcNow.AddHours(-30))
    [void](Invoke-Test "rapida")
    Check ($script:Calls.Count -eq 2 -and $script:Calls[0][0] -eq $fake.updater) "lista de ontem é renovada antes"
    [IO.File]::SetLastWriteTimeUtc($fake.stamp, [DateTime]::UtcNow.AddHours(-30))
    $script:Update = New-Result 1 @("ERROR: sem internet")
    Check ((Invoke-Test "rapida") -eq 0 -and $script:Last.status -eq "partial" -and $script:Last.msg -match "foi usada a anterior") "sem internet usa a lista antiga e avisa"
    Check ((Invoke-Test "atualizar") -eq 1 -and $script:Last.msg -match "sem internet") "falha ao atualizar vira erro com motivo"
    foreach ($f in [IO.Directory]::GetFiles($fake.db)) { [IO.File]::Delete($f) }
    Check ((Invoke-Test "rapida") -eq 1 -and $script:Calls.Count -eq 1 -and $script:Last.msg -match "Nada foi verificado") "sem lista nenhuma não verifica"
    $script:Update = New-Result 0; [void](Invoke-Test "atualizar")

    Write-Host "`n[3] Pastas e argumentos"
    [void](Invoke-Test "completa")
    $a = $script:Calls[0][1]
    Check (@($a | Where-Object { $_ -notlike "--*" }).Count -eq 1 -and $a[-1] -eq "`"$files`"") "pasta repetida, da nuvem ou inexistente não entra"
    Check (@($a | Where-Object { $_ -match '^--(remove|move|copy)' }).Count -eq 0) "nunca pede para apagar ou mover"
    Check (@($a | Where-Object { $_ -like "--exclude-dir=*" }).Count -eq 2) "nuvem e base do ClamAV ficam de fora"
    Check ((Format-CheckupClamArg 'C:\') -eq '"C:\\"') "barra final não escapa a aspa"
    $rx = Get-CheckupClamDirRegex 'C:\Users\Ana B\OneDrive (x)\'
    Check ('C:\Users\Ana B\OneDrive (x)\a' -match $rx -and 'C:\Users\Ana B\OneDrive (x)' -match $rx -and 'C:\Users\Ana B\OneDrive (x)2' -notmatch $rx) "exclusão casa a pasta exata"

    Write-Host "`n[4] Resultado"
    [void](Invoke-Test "rapida")
    Check ($script:Last.status -eq "done" -and $script:Last.msg -notmatch "limpo") "nada encontrado -> done, sem prometer PC limpo"
    $script:Scan = New-Result 1 (@('C:\a b\x: y.exe: Win.Test-1.UNOFFICIAL FOUND', 'C:\g.iso: Heuristics.Limits.Exceeded.MaxFileSize FOUND', "WARNING: C:\p: Can't access file") + (Get-Summary) + @("Total errors: 1"))
    Check ((Invoke-Test "rapida") -eq 0 -and $script:Last.status -eq "warning" -and $script:Last.extra.clamFindingsTotal -eq 1 -and $script:Last.extra.clamFindings[0].path -eq 'C:\a b\x: y.exe' -and $script:Last.extra.clamFindings[0].name -eq 'Win.Test-1') "ameaça -> aviso com nome e caminho"
    Check ($script:Last.extra.clamLarge -eq 1 -and $script:Last.extra.clamUnread -eq 1) "arquivo grande e arquivo não lido são contados à parte"
    $script:Scan = New-Result 2 ((Get-Summary) + @("Total errors: 3"))
    Check ((Invoke-Test "rapida") -eq 0 -and $script:Last.status -eq "partial" -and $script:Last.msg -match "3 não puderam ser lidos") "arquivo não lido -> parcial"
    $script:Scan = New-Result 0 (Get-Summary 9 0)
    Check ((Invoke-Test "rapida") -eq 1) "motor sem lista carregada -> erro"
    $script:Scan = New-Result -1073741819 @('C:\x.exe: Win.Test-1 FOUND')
    Check ((Invoke-Test "rapida") -eq 1 -and $script:Last.status -eq "error" -and $script:Last.extra.clamFindingsTotal -eq 1) "motor que cai -> erro, sem esconder o que já achou"
    $script:Scan = New-Result -1 @('C:\x.exe: Win.Test-1 FOUND') $true
    Check ((Invoke-Test "rapida") -eq 8 -and $script:Last.status -eq "cancelled" -and $script:Last.extra.clamFindingsTotal -eq 1) "cancelada -> 8, com o que já achou"
    $script:FreeKB = 1GB / 1KB
    Check ((Invoke-Test "rapida") -eq 1 -and $script:Calls.Count -eq 0 -and $script:Last.msg -match "memória") "pouca memória -> não começa"
    $script:FreeKB = 8GB / 1KB

    Write-Host "`n[5] Cancelamento"
    ${function:Invoke-CheckupClamTool} = $realTool
    # Fora do Windows o Start-Process não aceita -WindowStyle
    if ([IO.Path]::DirectorySeparatorChar -eq '/') {
        function Start-Process { [CmdletBinding()] param($FilePath, $ArgumentList, [switch]$PassThru, $WindowStyle, $RedirectStandardOutput, $RedirectStandardError)
            Microsoft.PowerShell.Management\Start-Process -FilePath $FilePath -ArgumentList $ArgumentList -PassThru -RedirectStandardOutput $RedirectStandardOutput -RedirectStandardError $RedirectStandardError }
    }
    function Test-CheckupClamCancel { return $true }
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $r = Invoke-CheckupClamTool -Exe (Get-Process -Id $PID).Path -Arguments @("-NoProfile", "-Command", "Start-Sleep 60") -Message "x" -Percent 1
    Check ($r.cancelled -and $sw.Elapsed.TotalSeconds -lt 20) "cancelar encerra o programa aberto"
    function Test-CheckupClamCancel { return $false }

    if ($RealClamScan) {
        Write-Host "`n[6] clamscan verdadeiro"
        foreach ($f in [IO.Directory]::GetFiles($fake.db)) { [IO.File]::Delete($f) }
        function Test-CheckupClamDb { return $true }
        $fake.scanner = $RealClamScan
        $bytes = [Text.Encoding]::UTF8.GetBytes("amostra inofensiva do CheckUP")
        $sample = Join-Path (Join-Path $files "sub") "ação teste.bin"
        foreach ($p in @($sample, (Join-Path $cloud "nuvem.bin"))) { [IO.File]::WriteAllBytes($p, $bytes) }
        [IO.File]::WriteAllText((Join-Path $files "normal.txt"), "oi")
        $sha = -join ([Security.Cryptography.SHA256]::Create().ComputeHash($bytes) | ForEach-Object { $_.ToString("x2") })
        [IO.File]::WriteAllText((Join-Path $fake.db "teste.hsb"), "${sha}:$($bytes.Length):CheckUP.Teste-1:73`n")
        $c = Invoke-CheckupClam -Acao "rapida"
        Check ($c -eq 0 -and $script:Last.status -eq "warning" -and $script:Last.extra.clamFindingsTotal -eq 1 -and $script:Last.extra.clamFindings[0].path -eq $sample) "acha só a amostra local, com acento no nome, e pula a nuvem"
        Check ($script:Last.extra.clamFiles -eq 2) "conta os arquivos lidos"
    }
    Check ($realPaths.scanner -match 'ClamAV' -and $realPaths.db -match 'CheckUP') "caminhos padrão"
} finally {
    $env:TEMP = $tempBefore; $env:TMP = $tmpBefore; $env:OneDrive = $cloudBefore
    foreach ($f in [IO.Directory]::GetFiles($tmp, "*", [IO.SearchOption]::AllDirectories)) { [IO.File]::Delete($f) }
    foreach ($d in ([IO.Directory]::GetDirectories($tmp, "*", [IO.SearchOption]::AllDirectories) | Sort-Object Length -Descending)) { [IO.Directory]::Delete($d) }
    [IO.Directory]::Delete($tmp)
}

Write-Host "`nResultado: $($script:Pass) PASS, $($script:Fail) FAIL"
if ($script:Fail -gt 0) { exit 1 }
exit 0
