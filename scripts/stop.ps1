$root = Split-Path -Parent $PSScriptRoot
node (Join-Path $root 'src\host.js') --stop
