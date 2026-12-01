# Quick NFC reader test: lists readers and prints the ID of every card you tap. Close the window to stop.
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class R {
  [StructLayout(LayoutKind.Sequential)] public struct IO { public uint p; public uint l; }
  [DllImport("winscard.dll")] public static extern int SCardEstablishContext(uint s, IntPtr a, IntPtr b, out IntPtr c);
  [DllImport("winscard.dll", CharSet=CharSet.Unicode)] public static extern int SCardListReadersW(IntPtr c, string g, char[] r, ref uint n);
  [DllImport("winscard.dll", CharSet=CharSet.Unicode)] public static extern int SCardConnectW(IntPtr c, string r, uint s, uint p, out IntPtr h, out uint a);
  [DllImport("winscard.dll")] public static extern int SCardDisconnect(IntPtr h, uint d);
  [DllImport("winscard.dll")] public static extern int SCardTransmit(IntPtr h, ref IO io, byte[] s, uint sl, IntPtr r, byte[] rb, ref uint rl);
}
"@
$ctx = [IntPtr]::Zero
$rc = [R]::SCardEstablishContext(2, [IntPtr]::Zero, [IntPtr]::Zero, [ref]$ctx)
if ($rc -ne 0) { Write-Host ("Smart card service problem: 0x{0:X8}" -f $rc) -ForegroundColor Red; Read-Host "Press Enter"; exit }
$n = [uint32]0
[void][R]::SCardListReadersW($ctx, $null, $null, [ref]$n)
if ($n -le 2) { Write-Host "NO READER FOUND. Windows doesn't see an NFC reader. Re-plug it / try another USB port." -ForegroundColor Red; Read-Host "Press Enter"; exit }
$buf = New-Object char[] $n
[void][R]::SCardListReadersW($ctx, $null, $buf, [ref]$n)
$readers = (New-Object string (,$buf)).Split([char]0) | Where-Object { $_ }
Write-Host "Reader(s) found:" -ForegroundColor Green
$readers | ForEach-Object { Write-Host "   $_" }
Write-Host ""
Write-Host "Now tap a card on the reader..." -ForegroundColor Yellow
$last = ""
while ($true) {
  foreach ($r in $readers) {
    $h = [IntPtr]::Zero; $a = [uint32]0
    if ([R]::SCardConnectW($ctx, $r, 2, 3, [ref]$h, [ref]$a) -ne 0) { if ($last) { Write-Host "   (card removed)"; $last = "" }; continue }
    $io = New-Object R+IO; $io.p = $a; $io.l = 8
    $rb = New-Object byte[] 64; $rl = [uint32]64
    $ok = [R]::SCardTransmit($h, [ref]$io, [byte[]](0xFF,0xCA,0,0,0), 5, [IntPtr]::Zero, $rb, [ref]$rl)
    [void][R]::SCardDisconnect($h, 0)
    if ($ok -eq 0 -and $rl -ge 2) {
      $uid = ($rb[0..($rl-3)] | ForEach-Object { $_.ToString("X2") }) -join ""
      if ($uid -ne $last) { Write-Host ("CARD READ!  ID = {0}" -f $uid) -ForegroundColor Green; $last = $uid }
    }
  }
  Start-Sleep -Milliseconds 300
}
