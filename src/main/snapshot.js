'use strict';
// =====================================================================
// CheckUP Windows - Snapshot consolidado do sistema (abertura e aba Otimização)
// Antes: a abertura disparava 6 PowerShell e cada clique na aba Otimização mais 3.
// Agora: UM PowerShell só leitura devolve as seções pedidas em fluxo (uma linha JSON por seção,
// na ordem da lista), e cada seção fica em cache com TTL. Pedidos simultâneos da mesma seção
// esperam a mesma execução. Nenhuma seção recebe dado do renderer (nomes fixos da whitelist).
// =====================================================================
const ps = require('./ps');

// Seção -> { ttl (ms), script PowerShell que deixa o resultado em $d }
const SECTIONS = {
  identity: {
    ttl: Infinity,
    script: `
$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$d = [ordered]@{ elevated = (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator); sid = $id.User.Value }`
  },
  security: {
    ttl: 60 * 1000,
    script: `
$av = @()
$avErr = $null
try {
    $av = @(Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct -ErrorAction Stop | ForEach-Object {
        $s = [int]$_.productState
        # productState: byte do meio = estado (0x10 = ligado); byte baixo = assinaturas (0x00 = em dia)
        [ordered]@{ name = [string]$_.displayName; state = $s; enabled = ((($s -shr 8) -band 0x10) -ne 0); upToDate = (($s -band 0xFF) -eq 0); defender = ([string]$_.displayName -match 'Defender') }
    })
} catch { $avErr = $_.Exception.Message }
$mp = $null
try {
    $m = Get-MpComputerStatus -ErrorAction Stop
    $mp = [ordered]@{ realTime = [bool]$m.RealTimeProtectionEnabled; antivirus = [bool]$m.AntivirusEnabled; service = [bool]$m.AMServiceEnabled; tamper = [bool]$m.IsTamperProtected; signatureAgeDays = [int]$m.AntivirusSignatureAge; mode = [string]$m.AMRunningMode }
} catch {}
$cloud = $null
try { $cloud = ([int](Get-MpPreference -ErrorAction Stop).MAPSReporting) -ne 0 } catch {}
$vbs = $null
try {
    $g = Get-CimInstance -Namespace root/Microsoft/Windows/DeviceGuard -ClassName Win32_DeviceGuard -ErrorAction Stop
    $running = @($g.SecurityServicesRunning | ForEach-Object { [int]$_ })
    $vbs = [ordered]@{ status = [int]$g.VirtualizationBasedSecurityStatus; hvciRunning = ($running -contains 2); credentialGuard = ($running -contains 1) }
} catch {}
$d = [ordered]@{ av = $av; avError = $avErr; defender = $mp; cloud = $cloud; vbs = $vbs }`
  },
  // Detalhes do Defender para a aba Antivírus. Sem elevação o Windows pode esconder as ameaças:
  // threatsOk = false (ou lista vazia) não quer dizer PC limpo; a UI avisa.
  antivirus: {
    ttl: 60 * 1000,
    script: `
$iso = { param($t) if ($t -and ([datetime]$t).Year -gt 2000) { ([datetime]$t).ToUniversalTime().ToString('o') } else { $null } }
$m = Get-MpComputerStatus -ErrorAction Stop
$threats = @(); $threatsOk = $false; $active = 0
try {
    $cat = @{}
    foreach ($t in @(Get-MpThreat -ErrorAction Stop)) { if ($t) { $cat[[string]$t.ThreatID] = $t } }
    $threats = @(Get-MpThreatDetection -ErrorAction Stop | Where-Object { $_ } | Sort-Object InitialDetectionTime -Descending | Select-Object -First 50 | ForEach-Object {
        $t = $cat[[string]$_.ThreatID]
        $st = [int]$_.ThreatStatusID
        [ordered]@{ id = [string]$_.ThreatID; name = $(if ($t) { [string]$t.ThreatName } else { '' }); severity = $(if ($t) { [int]$t.SeverityID } else { 0 }); status = $st; active = [bool]($t -and $t.IsActive -and (@(2, 3, 4, 5, 6) -notcontains $st)); time = (& $iso $_.InitialDetectionTime); resources = @(@($_.Resources) | Where-Object { $_ } | Select-Object -First 3 | ForEach-Object { [string]$_ }) }
    })
    $active = @($cat.Values | Where-Object { $_.IsActive }).Count
    $threatsOk = $true
} catch {}
# Pontos de atenção: cada leitura que falhar fica $null ("não deu para ler"), nunca zero
$allowed = $null
try {
    $pref = Get-MpPreference -ErrorAction Stop
    $ids = @($pref.ThreatIDDefaultAction_Ids | Where-Object { $null -ne $_ })
    $acts = @($pref.ThreatIDDefaultAction_Actions | Where-Object { $null -ne $_ })
    if ($ids.Count -ne $acts.Count) { throw 'lista de ações incompleta' }
    $found = @()
    for ($i = 0; $i -lt $ids.Count; $i++) {
        if ([int]$acts[$i] -ne 6) { continue }  # 6 = Permitir
        $id = [string]$ids[$i]
        $name = if ($cat -and $cat[$id]) { [string]$cat[$id].ThreatName } else { '' }
        if (-not $name) { try { $name = [string](Get-MpThreatCatalog -ThreatID $ids[$i] -ErrorAction Stop | Select-Object -First 1).ThreatName } catch {} }
        $found += [ordered]@{ id = $id; name = $name }
    }
    $allowed = $found
} catch {}
# Eventos do Defender: 5001 = tempo real desligado, 5000 = ligado
$rtpOff = $null
try {
    $log = 'Microsoft-Windows-Windows Defender/Operational'
    $since = (Get-Date).AddDays(-180)
    $first = Get-WinEvent -LogName $log -Oldest -MaxEvents 1 -ErrorAction Stop
    if ($first.TimeCreated -gt $since) { $since = $first.TimeCreated }
    $ev = @()
    try { $ev = @(Get-WinEvent -FilterHashtable @{ LogName = $log; Id = 5000, 5001; StartTime = $since } -ErrorAction Stop | Sort-Object TimeCreated) }
    catch { if ($_.FullyQualifiedErrorId -notlike 'NoMatchingEventsFound*') { throw } }
    $count = 0; $last = $null; $isOff = $false
    foreach ($e in $ev) {
        if ($e.Id -eq 5001) { if (-not $isOff) { $count++ }; $isOff = $true; $last = $e.TimeCreated } else { $isOff = $false }
    }
    $rtpOff = [ordered]@{ count = $count; last = (& $iso $last); since = (& $iso $since) }
} catch {}
$d = [ordered]@{ allowed = $allowed; rtpOff = $rtpOff; quickScanEnd = (& $iso $m.QuickScanEndTime); fullScanEnd = (& $iso $m.FullScanEndTime); signatureVersion = [string]$m.AntivirusSignatureVersion; signatureUpdated = (& $iso $m.AntivirusSignatureLastUpdated); threatsOk = $threatsOk; threats = $threats; activeCount = $active }`
  },
  disk: {
    ttl: 2 * 60 * 1000,
    script: `
$letter = ([IO.Path]::GetPathRoot([Environment]::GetFolderPath([Environment+SpecialFolder]::Windows))).Substring(0, 1)
$part = Get-Partition -DriveLetter $letter -ErrorAction Stop | Select-Object -First 1
$pd = Get-PhysicalDisk -ErrorAction Stop | Where-Object { [string]$_.DeviceId -eq [string]$part.DiskNumber } | Select-Object -First 1
if (-not $pd) { throw 'disco do volume do sistema não encontrado' }
$d = [ordered]@{ DriveLetter = $letter; FriendlyName = [string]$pd.FriendlyName; MediaType = [string]$pd.MediaType; HealthStatus = [string]$pd.HealthStatus; OperationalStatus = [string](@($pd.OperationalStatus) -join ', '); BusType = [string]$pd.BusType }`
  },
  battery: {
    ttl: 60 * 1000,
    script: `
$b = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $b) { $d = [ordered]@{ isLaptop = $false } } else {
    $design = 0; $full = 0
    try { $design = [int](Get-CimInstance -Namespace root/wmi -ClassName BatteryStaticData -ErrorAction Stop | Select-Object -First 1).DesignedCapacity } catch {}
    try { $full = [int](Get-CimInstance -Namespace root/wmi -ClassName BatteryFullChargedCapacity -ErrorAction Stop | Select-Object -First 1).FullChargedCapacity } catch {}
    $d = [ordered]@{ isLaptop = $true; charge = [int]$b.EstimatedChargeRemaining; status = [int]$b.BatteryStatus; designCap = $design; fullCap = $full }
}`
  },
  processes: {
    ttl: 10 * 1000,
    script: `
$d = @(Get-Process | Sort-Object WorkingSet -Descending | Select-Object -First 6 | ForEach-Object { [ordered]@{ Nome = $_.Name; PID = $_.Id; RAM = [math]::Round($_.WorkingSet / 1MB, 1) } })`
  },
  startup: {
    ttl: 60 * 1000,
    script: `
$sa = 'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved'
$hkcuRun = Get-ItemProperty -Path "HKCU:\\$sa\\Run" -ErrorAction SilentlyContinue
$hklmRun = Get-ItemProperty -Path "HKLM:\\$sa\\Run" -ErrorAction SilentlyContinue
$hkcuFolder = Get-ItemProperty -Path "HKCU:\\$sa\\StartupFolder" -ErrorAction SilentlyContinue
$hklmFolder = Get-ItemProperty -Path "HKLM:\\$sa\\StartupFolder" -ErrorAction SilentlyContinue
$d = @(Get-CimInstance Win32_StartupCommand -ErrorAction Stop | Where-Object { $_.User -like "*$($env:USERNAME)*" -or $_.User -like "*Public*" -or $_.Location -like "*HKLM*" } | ForEach-Object {
    $name = $_.Name
    $loc = $_.Location
    $bytes = if ($loc -like "*HKLM*" -and $hklmRun -and $hklmRun.$name) { $hklmRun.$name }
             elseif ($loc -like "*Common Startup*" -and $hklmFolder -and $hklmFolder.$name) { $hklmFolder.$name }
             elseif ($loc -like "*Startup*" -and $hkcuFolder -and $hkcuFolder.$name) { $hkcuFolder.$name }
             elseif ($hkcuRun -and $hkcuRun.$name) { $hkcuRun.$name }
             elseif ($hklmRun -and $hklmRun.$name) { $hklmRun.$name }
             elseif ($hkcuFolder -and $hkcuFolder.$name) { $hkcuFolder.$name }
             else { $null }
    $isEnabled = if ($bytes -ne $null -and $bytes.Length -gt 0) { ($bytes[0] % 2) -eq 0 } else { $true }
    [PSCustomObject]@{ Name = $name; Command = $_.Command; Location = $loc; Enabled = $isEnabled }
} | Sort-Object Name -Unique)`
  },
  wasted: {
    ttl: 5 * 60 * 1000,
    script: `
$sumOf = { param($p) $s = (Get-ChildItem -LiteralPath $p -Recurse -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notlike '*checkup*' } | Measure-Object -Property Length -Sum).Sum; if ($s) { [double]$s } else { 0.0 } }
$userTemp = [double]((Get-ChildItem -Path "$env:TEMP\\*" -Exclude "*checkup*" -Recurse -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notlike '*checkup*' } | Measure-Object -Property Length -Sum).Sum)
$sysTemp = & $sumOf (Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::Windows)) 'Temp')
$browserSize = 0.0
foreach ($bp in @("$env:LOCALAPPDATA\\Google\\Chrome\\User Data\\Default\\Cache\\Cache_Data", "$env:LOCALAPPDATA\\Microsoft\\Edge\\User Data\\Default\\Cache\\Cache_Data", "$env:LOCALAPPDATA\\BraveSoftware\\Brave-Browser\\User Data\\Default\\Cache\\Cache_Data")) {
    if (Test-Path -LiteralPath $bp) { $browserSize += & $sumOf $bp }
}
$d = [ordered]@{ user = [math]::Round(($userTemp + $browserSize) / 1MB, 1); system = [math]::Round($sysTemp / 1MB, 1); browser = [math]::Round($browserSize / 1MB, 1) }`
  }
};
const SECTION_NAMES = Object.keys(SECTIONS);
const RUN_TIMEOUT_MS = 90 * 1000;

const cache = new Map();     // seção -> { ok, data, error, at }
const inflight = new Map();  // seção -> Promise<{ ok, data, error }>
let runCount = 0;            // nº de PowerShell disparados (exposto para testes/diagnóstico)

function buildScript(names) {
  const parts = [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    'function Out-CkSection([string]$n, [bool]$ok, $data, [string]$err) {',
    '    [Console]::Out.WriteLine((ConvertTo-Json -Compress -Depth 6 -InputObject ([ordered]@{ section = $n; ok = $ok; data = $data; error = $err })))',
    '    [Console]::Out.Flush()',
    '}'
  ];
  for (const n of names) {
    if (!SECTIONS[n]) throw new Error(`Seção desconhecida: ${n}`);
    parts.push(`try {${SECTIONS[n].script}\n    Out-CkSection '${n}' $true $d $null\n} catch { Out-CkSection '${n}' $false $null $_.Exception.Message }`);
  }
  return parts.join('\n');
}

function isFresh(name) {
  const c = cache.get(name);
  return !!(c && c.ok && (Date.now() - c.at) < SECTIONS[name].ttl);
}

// Dispara UM PowerShell para as seções pedidas que não estão em cache nem em andamento.
function fetchSections(names) {
  const want = names.filter((n) => !inflight.has(n));
  if (want.length === 0) return;
  const resolvers = new Map();
  for (const n of want) {
    inflight.set(n, new Promise((resolve) => resolvers.set(n, resolve)));
  }
  const settle = (n, value) => {
    const r = resolvers.get(n);
    if (!r) return;
    resolvers.delete(n);
    if (value.ok) cache.set(n, { ...value, at: Date.now() });
    inflight.delete(n);
    r(value);
  };
  runCount++;
  ps.runPowerShellStreaming(buildScript(want), (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch (_) { return; }
    if (!msg || typeof msg.section !== 'string' || !resolvers.has(msg.section)) return;
    settle(msg.section, { ok: msg.ok === true, data: msg.data === undefined ? null : msg.data, error: msg.error || null });
  }, { timeout: RUN_TIMEOUT_MS }).then((res) => {
    for (const n of [...resolvers.keys()]) settle(n, { ok: false, data: null, error: res.timedOut ? 'tempo esgotado' : 'sem resposta' });
  });
}

// Resolve { ok, data, error } da seção (cache com TTL; force = ignora o cache).
function get(name, { force = false } = {}) {
  if (!SECTIONS[name]) return Promise.resolve({ ok: false, data: null, error: 'seção desconhecida' });
  if (!force && isFresh(name)) return Promise.resolve(cache.get(name));
  if (force && inflight.has(name)) return inflight.get(name);
  if (force) cache.delete(name);
  if (!inflight.has(name)) fetchSections([name]);
  return inflight.get(name);
}

// Pré-carrega várias seções num só PowerShell (abertura do app)
function prefetch(names = SECTION_NAMES) {
  const need = names.filter((n) => SECTIONS[n] && !isFresh(n) && !inflight.has(n));
  if (need.length) fetchSections(need);
}

function invalidate(...names) {
  for (const n of names) cache.delete(n);
}

function init() {
  ps.setIdentityLoader(() => get('identity').then((r) => (r && r.ok ? r.data : null)));
}

module.exports = {
  SECTION_NAMES,
  init,
  get,
  prefetch,
  invalidate,
  buildScript,
  getRunCount: () => runCount
};
