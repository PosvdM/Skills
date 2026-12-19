# 在 Windows 上阻止系统睡眠，直到指定进程退出后再过 LingerMinutes 分钟。由 bark.mjs watch
# 启动，传入自身的 PID。多保持的这段时间留给 Agent 发最后一条回复，免得回复发到一半系统睡着。
#
# 同时申请 SystemRequired 和 ExecutionRequired 两种电源请求：前者适用于 S3 待机的机器，
# 后者在现代待机（S0）的机器上阻止关屏后进入待机。请求随本进程退出而释放。
# 合盖、按电源键和手动睡眠不受电源请求限制；使用电池时，系统会在睡眠超时后丢弃请求。
#
# Node 在 Windows 上把子进程放进一个作业对象，node 退出时连同子进程一起结束；加 detached 启动的
# PowerShell 又会立即退出。所以本脚本先把自己重新启动一份再退出：子进程再启动的进程不在这个
# 作业对象里，看门狗退出后才能继续运行。
#
# 本文件保存为带 BOM 的 UTF-8，Windows PowerShell 5.1 才能正确读取中文。

param(
  [Parameter(Mandatory = $true)][int]$WatchPid,
  [int]$LingerMinutes = 10,
  [switch]$Relaunched
)

$ErrorActionPreference = 'Stop'
if (-not $Relaunched) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = (Get-Process -Id $PID).Path
  $psi.Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$PSCommandPath`" " +
    "-WatchPid $WatchPid -LingerMinutes $LingerMinutes -Relaunched"
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  # 等实际持有请求的进程回报结果，不能把进程启动当作请求成功。
  $psi.RedirectStandardOutput = $true
  $helper = [System.Diagnostics.Process]::Start($psi)
  try {
    $ready = $helper.StandardOutput.ReadLineAsync()
    if (-not $ready.Wait(15000) -or $ready.Result -ne 'ready') { exit 1 }
  } finally {
    $helper.Dispose()
  }
  exit 0
}

Add-Type -Namespace AutoPilot -Name Power -MemberDefinition @'
[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
public struct ReasonContext { public uint Version; public uint Flags; public string Reason; }
[DllImport("kernel32.dll", SetLastError = true)]
public static extern IntPtr PowerCreateRequest(ref ReasonContext context);
[DllImport("kernel32.dll", SetLastError = true)]
public static extern bool PowerSetRequest(IntPtr request, int type);
'@

$context = New-Object AutoPilot.Power+ReasonContext
$context.Version = 0 # POWER_REQUEST_CONTEXT_VERSION
$context.Flags = 1   # POWER_REQUEST_CONTEXT_SIMPLE_STRING
$context.Reason = 'AutoPilot 看门狗运行中'
$request = [AutoPilot.Power]::PowerCreateRequest([ref]$context)
if ($request -eq [IntPtr]::Zero -or $request -eq [IntPtr]-1) {
  Write-Error "PowerCreateRequest 失败"
  exit 1
}
$system = [AutoPilot.Power]::PowerSetRequest($request, 1)    # PowerRequestSystemRequired
$execution = [AutoPilot.Power]::PowerSetRequest($request, 3) # PowerRequestExecutionRequired
if ($system -and $execution) {
  [Console]::WriteLine('ready')
} else {
  [Console]::WriteLine('incomplete')
  if (-not $system -and -not $execution) { exit 1 }
}

Wait-Process -Id $WatchPid -ErrorAction SilentlyContinue
Start-Sleep -Seconds ($LingerMinutes * 60)
