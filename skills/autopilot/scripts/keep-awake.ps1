# 在 Windows 上阻止系统睡眠，直到指定进程退出。由 bark.mjs watch 启动，传入自身的 PID。
#
# 同时申请 SystemRequired 和 ExecutionRequired 两种电源请求：前者适用于 S3 待机的机器，
# 后者在现代待机（S0）的机器上阻止关屏后进入待机。请求随本进程退出而释放。
# 合盖、按电源键和手动睡眠不受电源请求限制；使用电池时，系统会在睡眠超时后丢弃请求。
#
# 本文件保存为带 BOM 的 UTF-8，Windows PowerShell 5.1 才能正确读取中文。

param([Parameter(Mandatory = $true)][int]$WatchPid)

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
[void][AutoPilot.Power]::PowerSetRequest($request, 1) # PowerRequestSystemRequired
[void][AutoPilot.Power]::PowerSetRequest($request, 3) # PowerRequestExecutionRequired

Wait-Process -Id $WatchPid -ErrorAction SilentlyContinue
