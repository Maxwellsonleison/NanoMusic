function quotePowerShellLiteral(value: string) {
  return `'${value.replaceAll("'", "''")}'`;
}

function workspaceProcessDiscovery(projectRoot: string) {
  const root = quotePowerShellLiteral(projectRoot);
  return [
    `$root=${root}`,
    "$target=Join-Path $root 'src-tauri\\target'",
    "$all=@(Get-CimInstance Win32_Process)",
    "$owned=New-Object 'System.Collections.Generic.HashSet[int]'",
    "$all | Where-Object { ($_.Name -eq 'nanomusic.exe' -and $_.ExecutablePath -like \"$target\\*\") -or (($_.Name -eq 'node.exe' -or $_.Name -eq 'vite.exe') -and $_.CommandLine -like \"*$root*\" -and ($_.CommandLine -like '*tauri.js*' -or $_.CommandLine -like '*vite.js*')) } | ForEach-Object { [void]$owned.Add([int]$_.ProcessId) }",
    "do { $changed=$false; foreach($process in $all){ if($owned.Contains([int]$process.ParentProcessId) -and $owned.Add([int]$process.ProcessId)){ $changed=$true } } } while($changed)",
  ].join(";");
}

/** Lists the process tree attributable to this workspace before launch. */
export function windowsWorkspaceCaptureProcessIdsScript(projectRoot: string) {
  return `${workspaceProcessDiscovery(projectRoot)};$owned | Sort-Object`;
}

/** Stops only capture-owned processes that were not present before launch. */
export function windowsWorkspaceCaptureCleanupScript(projectRoot: string, baselineProcessIds: readonly number[]) {
  const keep = baselineProcessIds.filter(Number.isSafeInteger).join(",");
  return `${workspaceProcessDiscovery(projectRoot)};$keep=@(${keep});$owned | Where-Object { $keep -notcontains $_ } | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }`;
}
