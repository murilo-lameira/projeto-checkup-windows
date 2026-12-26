# =====================================================================
# CheckUP Windows - Testes da rotina 'antivirus' (npm run test:antivirus)
# Carrega só as funções de core/ExecutarRotina.ps1 (pela AST) e troca o Defender, o MpCmdRun e o
# reinício por dublês. Não verifica, não remove e não reinicia nada; não pede Administrador.
# =====================================================================
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$corePath = Join-Path (Join-Path (Split-Path -Parent $PSScriptRoot) "core") "ExecutarRotina.ps1"
$tokens = $null; $parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($corePath, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { Write-Host "Erro de sintaxe no core: $($parseErrors[0])"; exit 1 }
$wanted = @("Get-CheckupThreatReport", "Invoke-CheckupDefenderScan", "Get-CheckupOfflineScanBlock", "Invoke-CheckupAntivirus")
foreach ($fn in $ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] }, $true)) {
    if ($wanted -contains $fn.Name) { . ([scriptblock]::Create($fn.Extent.Text)) }
}
$realScan = ${function:Invoke-CheckupDefenderScan}

$script:Pass = 0; $script:Fail = 0
function Check([bool]$Ok, [string]$Name) {
    if ($Ok) { $script:Pass++; Write-Host "  [PASS] $Name" } else { $script:Fail++; Write-Host "  [FAIL] $Name (status '$($script:Last.status)', msg '$($script:Last.msg)')" }
}

# ---- dublês ----
function Write-RoutineLog([string]$status, [string]$msg, [int]$percent = 100, [int]$itemsAffected = 0, [int]$exitCode = 0, [int]$processId = 0, [hashtable]$extra = $null) {
    $script:Last = [PSCustomObject]@{ status = $status; msg = $msg; exitCode = $exitCode; itemsAffected = $itemsAffected; extra = $extra }
}
function Import-CheckupDefenderModule {}
function Get-MpComputerStatus {
    [CmdletBinding()] param()
    if ($script:W.statusThrows) { throw "0x800106ba" }
    [PSCustomObject]@{ AntivirusEnabled = $script:W.enabled; AMRunningMode = $script:W.mode; AntivirusSignatureVersion = $script:W.sig }
}
function Get-MpThreat { [CmdletBinding()] param() if ($script:W.listThrows) { throw "acesso negado" }; $script:W.threats }
function Get-MpThreatDetection { [CmdletBinding()] param() $script:W.detections }
function Update-MpSignature { [CmdletBinding()] param() $script:W.sig = $script:W.newSig; "saída que não pode vazar" }
function Remove-MpThreat { [CmdletBinding()] param() if ($script:W.removeWorks) { foreach ($t in $script:W.threats) { $t.IsActive = $false } } }
function Start-MpWDOScan { [CmdletBinding()] param() $script:W.rebooted = $true }
function Get-CheckupOsArchitecture { return $script:W.arch }
function Get-CheckupWinReInfo { return $script:W.winre }
function Get-CheckupSystemBitLockerStatus { if ($script:W.bitlocker -eq "erro") { throw "sem acesso" }; return $script:W.bitlocker }

function New-Threat([long]$Id, [bool]$Active) { [PSCustomObject]@{ ThreatID = $Id; ThreatName = "Teste:Win32/T$Id"; SeverityID = 5; IsActive = $Active } }
function New-Detection([long]$Id, [int]$Status, [datetime]$When) { [PSCustomObject]@{ ThreatID = $Id; ThreatStatusID = $Status; InitialDetectionTime = $When; LastThreatStatusChangeTime = $When; Resources = @("file:_C:\t$Id.exe") } }
function Reset-World {
    $script:W = @{ statusThrows = $false; enabled = $true; mode = "Normal"; sig = "1.0"; newSig = "1.1"; threats = @(); detections = @(); listThrows = $false
        removeWorks = $true; rebooted = $false; arch = "AMD64 "; winre = "x: \\?\GLOBALROOT\device\harddisk0\partition4\Recovery\WindowsRE"; bitlocker = 0 }
    $script:Last = $null
}
function Set-Scan([int]$Code, [bool]$Cancelled = $false, [bool]$Confirmed = $true, [scriptblock]$During = {}) {
    $script:ScanResult = @{ code = $Code; cancelled = $Cancelled; confirmed = $Confirmed }
    $script:ScanDuring = $During
    ${function:script:Invoke-CheckupDefenderScan} = { param([int]$ScanType, [string]$Label) $script:ScanType = $ScanType; & $script:ScanDuring; return $script:ScanResult }
}

Write-Host "`n[1] Verificação rápida e completa"
Reset-World; Set-Scan 0
$c = Invoke-CheckupAntivirus -Acao "rapida"
Check ($c -eq 0 -and $script:Last.status -eq "done" -and $script:ScanType -eq 1) "limpa -> done, tipo 1"
$c = Invoke-CheckupAntivirus -Acao "completa"
Check ($c -eq 0 -and $script:ScanType -eq 2) "completa usa o tipo 2"
Reset-World; Set-Scan 0 -During { $script:W.threats = @(New-Threat 7 $false); $script:W.detections = @(New-Detection 7 3 (Get-Date).AddSeconds(1)) }
$c = Invoke-CheckupAntivirus -Acao "rapida"
Check ($c -eq 0 -and $script:Last.status -eq "warning" -and $script:Last.extra.found -eq 1 -and $script:Last.extra.activeCount -eq 0) "ameaça tratada -> warning, nunca 'nenhuma ameaça'"
Check (($script:Last.extra | ConvertTo-Json -Depth 6 -Compress) -match '"resources":\["file:') "lista serializa resources como array"
Reset-World; Set-Scan 0; $script:W.threats = @(New-Threat 8 $false); $script:W.detections = @(New-Detection 8 3 (Get-Date).AddDays(-9))
$c = Invoke-CheckupAntivirus -Acao "rapida"
Check ($script:Last.status -eq "done" -and $script:Last.extra.threats.Count -eq 1) "detecção antiga não conta como nova"
Reset-World; Set-Scan 2; $script:W.threats = @(New-Threat 9 $true); $script:W.detections = @(New-Detection 9 1 (Get-Date).AddDays(-1))
$c = Invoke-CheckupAntivirus -Acao "rapida"
Check ($c -eq 0 -and $script:Last.status -eq "warning" -and $script:Last.extra.threats[0].active) "código 2 com ameaça ativa -> pede ação"
Reset-World; Set-Scan 2
$c = Invoke-CheckupAntivirus -Acao "rapida"
Check ($c -eq 1 -and $script:Last.status -eq "error") "código 2 sem ameaça -> erro"
Reset-World; Set-Scan 0; $script:W.listThrows = $true
$c = Invoke-CheckupAntivirus -Acao "rapida"
Check ($script:Last.status -eq "warning") "sem a lista de ameaças não afirma que está limpo"
Reset-World; Set-Scan 0 -Cancelled $true
$c = Invoke-CheckupAntivirus -Acao "completa"
Check ($c -eq 8 -and $script:Last.status -eq "cancelled") "cancelada -> exit 8"
Reset-World; $script:W.enabled = $false
$c = Invoke-CheckupAntivirus -Acao "rapida"
Check ($c -eq 1 -and $script:Last.status -eq "error") "outro antivírus no comando -> erro"
Reset-World; $script:W.statusThrows = $true
$c = Invoke-CheckupAntivirus -Acao "rapida"
Check ($c -eq 1) "Defender sem resposta -> erro"
$c = Invoke-CheckupAntivirus -Acao "desligar"
Check ($c -eq 2) "modo desconhecido -> exit 2"

Write-Host "`n[2] Definições, lista e remoção"
Reset-World
$c = Invoke-CheckupAntivirus -Acao "atualizar"
Check (@($c).Count -eq 1 -and $c -eq 0 -and $script:Last.msg -match "1\.0 para a 1\.1") "atualizar mostra a versão e devolve só o código"
Reset-World; $script:W.threats = @(New-Threat 1 $true); $script:W.detections = @(New-Detection 1 1 (Get-Date))
$c = Invoke-CheckupAntivirus -Acao "ameacas"
Check ($c -eq 0 -and $script:Last.extra.activeCount -eq 1) "lista conta as ativas"
$c = Invoke-CheckupAntivirus -Acao "remover"
Check ($c -eq 0 -and $script:Last.status -eq "done" -and $script:Last.itemsAffected -eq 1) "remover confere que não sobrou ativa"
Reset-World; $script:W.removeWorks = $false; $script:W.threats = @(New-Threat 1 $true)
$c = Invoke-CheckupAntivirus -Acao "remover"
Check ($c -eq 1 -and $script:Last.status -eq "error") "remoção sem efeito -> erro"

Write-Host "`n[3] Verificação offline (só reinicia quando é seguro)"
Reset-World
$c = Invoke-CheckupAntivirus -Acao "offline"
Check ($c -eq 0 -and $script:W.rebooted) "requisitos ok -> pede o reinício"
$blocks = @(
    @{ n = "BitLocker ligado"; k = "bitlocker"; v = 1 }, @{ n = "BitLocker desconhecido"; k = "bitlocker"; v = 2 },
    @{ n = "BitLocker ilegível"; k = "bitlocker"; v = "erro" }, @{ n = "volume não encontrado"; k = "bitlocker"; v = $null },
    @{ n = "WinRE desligado"; k = "winre"; v = "Status do Windows RE: Disabled" }, @{ n = "processador ARM"; k = "arch"; v = "ARM64 " },
    @{ n = "Defender passivo"; k = "mode"; v = "Passive Mode" }
)
foreach ($b in $blocks) {
    Reset-World; $script:W[$b.k] = $b.v
    $c = Invoke-CheckupAntivirus -Acao "offline"
    Check ($c -eq 1 -and -not $script:W.rebooted -and $script:Last.status -eq "error") "$($b.n) -> recusa sem reiniciar"
}

Write-Host "`n[4] Cancelamento repassado ao Defender"
${function:script:Invoke-CheckupDefenderScan} = $realScan
$tmp = Join-Path ([IO.Path]::GetTempPath()) ("checkup-av-" + [guid]::NewGuid().ToString("N"))
$null = [IO.Directory]::CreateDirectory((Join-Path $tmp "cancel"))
$oldTemp = $env:TEMP; $oldTmp = $env:TMP
try {
    $script:StatusFileFull = Join-Path $tmp "item_0.json"
    $script:CancelCalls = 0; $script:Polls = 0
    function Get-CheckupWindowsTempDir { return $tmp }
    function Get-CheckupDefenderCli { return { $script:CancelCalls++ } }
    function Start-Process {
        [CmdletBinding()] param($FilePath, $ArgumentList, [switch]$PassThru, $WindowStyle)
        $script:ScanArgs = $ArgumentList -join " "
        $p = [PSCustomObject]@{ Handle = 1; Id = 0; ExitCode = 0 }
        # Termina sozinho quando recebe o pedido de parada ou depois de 5 consultas
        $p | Add-Member -MemberType ScriptMethod -Name WaitForExit -Value { param($ms) $script:Polls++; return ($script:CancelCalls -gt 0 -or $script:Polls -ge 5) }
        return $p
    }
    $r = Invoke-CheckupDefenderScan -ScanType 1 -Label "T"
    Check (-not $r.cancelled -and $r.code -eq 0 -and $script:CancelCalls -eq 0 -and $script:ScanArgs -eq "-Scan -ScanType 1") "sem sentinela: espera o fim, não cancela"
    [IO.File]::WriteAllText((Join-Path (Join-Path $tmp "cancel") "cancel.flag"), "x")
    # No Linux a barra invertida do caminho não separa pastas; o teste cria o nome equivalente
    if ([IO.Path]::DirectorySeparatorChar -eq '/') { [IO.File]::WriteAllText("$tmp/cancel\cancel.flag", "x") }
    $script:Polls = 0
    $r = Invoke-CheckupDefenderScan -ScanType 2 -Label "T"
    Check ($r.cancelled -and $r.confirmed -and $script:CancelCalls -eq 1) "com sentinela: um 'MpCmdRun -Scan -Cancel' e espera a confirmação"
} finally {
    $env:TEMP = $oldTemp; $env:TMP = $oldTmp
    [IO.Directory]::Delete($tmp, $true)
}

Write-Host "`nResultado: $($script:Pass) PASS, $($script:Fail) FAIL"
if ($script:Fail -gt 0) { exit 1 }
exit 0
