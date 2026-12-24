Start-Process -FilePath (Get-Command node.exe).Source -ArgumentList 'host.js' -WorkingDirectory $PSScriptRoot -WindowStyle Hidden
