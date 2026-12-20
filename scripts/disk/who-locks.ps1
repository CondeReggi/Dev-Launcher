<#
  Quien tiene abierto cada archivo ("Limpieza de disco" -> archivos que quedaron sin borrar).
  Usa el Restart Manager de Windows (rstrtmgr.dll), la misma API que "File Locksmith" de
  PowerToys. No necesita admin para ver procesos del propio usuario; los de otros usuarios
  o servicios del sistema pueden no aparecer sin elevacion.

  -InFile   JSON con un array de rutas (UTF-8).
  -OutFile  JSON de salida: { done, results: [{ path, processes: [{ pid, name, app }] }], error? }
#>
param(
  [Parameter(Mandatory = $true)][string]$InFile,
  [Parameter(Mandatory = $true)][string]$OutFile
)

$ErrorActionPreference = 'Stop'

$code = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class DevlLocks {
  [StructLayout(LayoutKind.Sequential)]
  struct RM_UNIQUE_PROCESS {
    public int dwProcessId;
    public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime;
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct RM_PROCESS_INFO {
    public RM_UNIQUE_PROCESS Process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string strAppName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string strServiceShortName;
    public int ApplicationType;
    public uint AppStatus;
    public uint TSSessionId;
    [MarshalAs(UnmanagedType.Bool)] public bool bRestartable;
  }

  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
  static extern int RmStartSession(out uint pSessionHandle, int dwSessionFlags, string strSessionKey);

  [DllImport("rstrtmgr.dll")]
  static extern int RmEndSession(uint pSessionHandle);

  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
  static extern int RmRegisterResources(uint pSessionHandle, uint nFiles, string[] rgsFilenames,
    uint nApplications, [In] RM_UNIQUE_PROCESS[] rgApplications, uint nServices, string[] rgsServiceNames);

  [DllImport("rstrtmgr.dll")]
  static extern int RmGetList(uint dwSessionHandle, out uint pnProcInfoNeeded, ref uint pnProcInfo,
    [In, Out] RM_PROCESS_INFO[] rgAffectedApps, ref uint lpdwRebootReasons);

  // Devuelve "pid|nombre de app" por cada proceso que tiene abierto `path`.
  public static List<string> WhoLocks(string path) {
    var result = new List<string>();
    uint handle;
    if (RmStartSession(out handle, 0, Guid.NewGuid().ToString()) != 0) return result;
    try {
      if (RmRegisterResources(handle, 1, new[] { path }, 0, null, 0, null) != 0) return result;
      uint needed = 0, count = 0, reasons = 0;
      int res = RmGetList(handle, out needed, ref count, null, ref reasons);
      if (res == 234 /* ERROR_MORE_DATA */ && needed > 0) {
        var infos = new RM_PROCESS_INFO[needed];
        count = needed;
        res = RmGetList(handle, out needed, ref count, infos, ref reasons);
        if (res == 0) {
          for (int i = 0; i < count; i++) result.Add(infos[i].Process.dwProcessId + "|" + infos[i].strAppName);
        }
      }
    } finally {
      RmEndSession(handle);
    }
    return result;
  }
}
'@

function Write-Result($obj) {
  $obj | ConvertTo-Json -Depth 6 -Compress | Set-Content -LiteralPath $OutFile -Encoding UTF8
}

try {
  Add-Type -TypeDefinition $code -Language CSharp
  # PS 5.1: ConvertFrom-Json emite el array como UN objeto; pasarlo por ForEach-Object lo desenrolla.
  $parsed = ConvertFrom-Json -InputObject (Get-Content -LiteralPath $InFile -Raw -Encoding UTF8)
  $paths = @($parsed | ForEach-Object { [string]$_ })
  $results = @()
  foreach ($p in $paths) {
    $procs = @()
    if (Test-Path -LiteralPath $p -PathType Leaf) {
      foreach ($entry in [DevlLocks]::WhoLocks([string]$p)) {
        $parts = $entry -split '\|', 2
        $procId = [int]$parts[0]
        $name = $null
        try { $name = (Get-Process -Id $procId -ErrorAction Stop).ProcessName + '.exe' } catch { }
        $procs += [pscustomobject]@{ pid = $procId; name = $name; app = $parts[1] }
      }
    }
    $results += [pscustomobject]@{ path = [string]$p; processes = $procs }
  }
  Write-Result ([pscustomobject]@{ done = $true; results = $results })
} catch {
  Write-Result ([pscustomobject]@{ done = $true; error = $_.Exception.Message; results = @() })
}
