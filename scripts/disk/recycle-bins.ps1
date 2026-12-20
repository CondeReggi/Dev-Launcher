<#
  Papeleras de reciclaje de TODOS los usuarios (vista "Limpieza de disco" -> "Papeleras").
  Necesita correr elevado: las carpetas $Recycle.Bin\<SID> de otros usuarios solo las
  pueden leer el propio usuario, Administradores y SYSTEM.

  Lo lanza diskCleanupService via utils/adminLauncher.openAsAdmin (UAC) en modo
  fire-and-forget; el resultado se escribe como JSON en -OutFile y el servicio lo espera
  haciendo polling hasta que aparece { "done": true }.

  -Action list   -> { done, bins: [{ drive, sid, user, sizeBytes, items, path }], errors }
  -Action empty  -> vacia las papeleras de -Sids (lista separada por comas) en todos los discos.
                    { done, emptied: [{ drive, sid, user, freedBytes, failed }], errors }
#>
param(
  [Parameter(Mandatory = $true)][ValidateSet('list', 'empty')][string]$Action,
  [Parameter(Mandatory = $true)][string]$OutFile,
  [string]$Sids = ''
)

$ErrorActionPreference = 'Continue'
$errors = New-Object System.Collections.ArrayList

function Resolve-SidName([string]$sid) {
  try {
    return ([System.Security.Principal.SecurityIdentifier]$sid).Translate([System.Security.Principal.NTAccount]).Value
  } catch {
    return $null
  }
}

function Get-Bins {
  $bins = @()
  $drives = Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Root -and (Test-Path -LiteralPath (Join-Path $_.Root '$Recycle.Bin')) }
  foreach ($d in $drives) {
    $binRoot = Join-Path $d.Root '$Recycle.Bin'
    foreach ($dir in (Get-ChildItem -LiteralPath $binRoot -Force -Directory -ErrorAction SilentlyContinue)) {
      if ($dir.Name -notmatch '^S-1-[0-9-]+$') { continue }
      $size = 0; $items = 0
      try {
        $files = Get-ChildItem -LiteralPath $dir.FullName -Force -Recurse -File -ErrorAction Stop
        $size = ($files | Measure-Object -Property Length -Sum).Sum
        if (-not $size) { $size = 0 }
        # Cada elemento borrado deja un par $I<id> (metadata) + $R<id> (contenido).
        $items = @(Get-ChildItem -LiteralPath $dir.FullName -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -like '$R*' }).Count
      } catch {
        [void]$errors.Add("$($dir.FullName): $($_.Exception.Message)")
      }
      $bins += [pscustomobject]@{
        drive     = $d.Root
        sid       = $dir.Name
        user      = (Resolve-SidName $dir.Name)
        sizeBytes = [int64]$size
        items     = $items
        path      = $dir.FullName
      }
    }
  }
  return $bins
}

function Write-Result($obj) {
  $obj | ConvertTo-Json -Depth 5 -Compress | Set-Content -LiteralPath $OutFile -Encoding UTF8
}

try {
  if ($Action -eq 'list') {
    $bins = @(Get-Bins)
    Write-Result ([pscustomobject]@{ done = $true; bins = $bins; errors = @($errors) })
  } else {
    $wanted = @($Sids -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ -match '^S-1-[0-9-]+$' })
    if (-not $wanted.Count) { throw 'No se indicaron SIDs validos.' }
    $emptied = @()
    foreach ($b in (Get-Bins | Where-Object { $wanted -contains $_.sid })) {
      $failed = 0
      # Se borra el contenido, no la carpeta del SID ni su desktop.ini (Windows la usa).
      foreach ($child in (Get-ChildItem -LiteralPath $b.path -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne 'desktop.ini' })) {
        try { Remove-Item -LiteralPath $child.FullName -Recurse -Force -ErrorAction Stop }
        catch { $failed++; [void]$errors.Add("$($child.FullName): $($_.Exception.Message)") }
      }
      $emptied += [pscustomobject]@{ drive = $b.drive; sid = $b.sid; user = $b.user; freedBytes = $b.sizeBytes; failed = $failed }
    }
    Write-Result ([pscustomobject]@{ done = $true; emptied = $emptied; errors = @($errors) })
  }
} catch {
  Write-Result ([pscustomobject]@{ done = $true; fatal = $_.Exception.Message; errors = @($errors) })
}
