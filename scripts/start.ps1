$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node.exe -ErrorAction Stop).Source
$script = Join-Path $root 'src\host.js'
$cmd = '"{0}" "{1}"' -f $node, $script
$started = $false
try {
  $startup = New-CimInstance -ClassName Win32_ProcessStartup -Property @{ ShowWindow = [uint16]0 } -ClientOnly
  $res = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
    CommandLine = $cmd
    CurrentDirectory = $root
    ProcessStartupInformation = $startup
  }
  $started = ($res.ReturnValue -eq 0)
} catch {
  $started = $false
}
if (-not $started) {
  Start-Process -FilePath $node -ArgumentList @($script) -WorkingDirectory $root -WindowStyle Hidden
}
