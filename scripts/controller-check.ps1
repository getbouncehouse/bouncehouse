# Run in a fresh Windows PowerShell process for each connection order.
# Compare fingerprints as a set. RawGameController order is unrelated to XInput slots.
param([ValidateRange(0, 600)][int]$Seconds = 15)

$ErrorActionPreference = 'Stop'
$t=[Windows.Gaming.Input.RawGameController,Windows.Gaming.Input,ContentType=WindowsRuntime]
$null=$t::RawGameControllers
Start-Sleep -Milliseconds 1500
$sha=[Security.Cryptography.SHA256]::Create()
foreach($pad in $t::RawGameControllers){
  $key = if ($pad.NonRoamableId) { [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($pad.NonRoamableId)),0,6).Replace('-','') } else { 'unknown' }
  'Raw {0:X4}:{1:X4} {2} {3}' -f $pad.HardwareVendorId,$pad.HardwareProductId,$key,$pad.DisplayName
}
$sha.Dispose()

Add-Type @'
using System.Runtime.InteropServices;
public static class ControllerCheck {
    [DllImport("xinput1_4.dll")]
    public static extern int XInputGetState(int slot, [Out] byte[] state);
}
'@

# Only log face buttons, so stick drift doesn't flood the trace.
$last = @{}
$timer = [Diagnostics.Stopwatch]::StartNew()
do {
    foreach ($slot in 0..3) {
        $bytes = New-Object byte[] 16
        $result = [ControllerCheck]::XInputGetState($slot, $bytes)
        $value = switch ($result) {
            0 {
                $pressed = foreach ($bit in 0..3) {
                    if ($bytes[5] -band (16 -shl $bit)) { 'ABXY'[$bit] }
                }
                if ($pressed) { $pressed -join '+' } else { 'connected' }
            }
            1167 { 'disconnected' }
            default { "error $result" }
        }
        if ($last[$slot] -ne $value) {
            $last[$slot] = $value
            '{0,6:N2}s XInput {1} {2}' -f $timer.Elapsed.TotalSeconds, $slot, $value
        }
    }
    Start-Sleep -Milliseconds 30
} while ($timer.Elapsed.TotalSeconds -lt $Seconds)
