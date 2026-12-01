# BAC Card Reader – connects a USB smart-card NFC reader (ACR122U, ACR1252U, ...) to the BAC server.
# Uses Windows' built-in smart card service (winscard.dll); nothing to install.
# - Card tapped  -> POST /api/nfc/tap  (customer appears on every points screen)
# - Write job    -> writes a BAC card number onto NTAG213/215/216 cards
param(
  [string]$Server = "http://localhost:3000",
  [string]$Device = "PC reader"
)

$ErrorActionPreference = "Stop"
$Host.UI.RawUI.WindowTitle = "BAC Card Reader"

Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class BacPcsc {
  [StructLayout(LayoutKind.Sequential)]
  public struct SCARD_IO_REQUEST { public uint dwProtocol; public uint cbPciLength; }

  [DllImport("winscard.dll")] static extern int SCardEstablishContext(uint scope, IntPtr r1, IntPtr r2, out IntPtr ctx);
  [DllImport("winscard.dll")] static extern int SCardReleaseContext(IntPtr ctx);
  [DllImport("winscard.dll", CharSet = CharSet.Unicode)] static extern int SCardListReadersW(IntPtr ctx, string groups, char[] readers, ref uint len);
  [DllImport("winscard.dll", CharSet = CharSet.Unicode)] static extern int SCardConnectW(IntPtr ctx, string reader, uint share, uint protocols, out IntPtr card, out uint active);
  [DllImport("winscard.dll")] static extern int SCardDisconnect(IntPtr card, uint disposition);
  [DllImport("winscard.dll")] static extern int SCardTransmit(IntPtr card, ref SCARD_IO_REQUEST sendPci, byte[] send, uint sendLen, IntPtr recvPci, byte[] recv, ref uint recvLen);

  static IntPtr ctx = IntPtr.Zero;

  public static string LastError = "";

  public static bool Init() {
    if (ctx != IntPtr.Zero) return true;
    int rc = SCardEstablishContext(2 /*SYSTEM*/, IntPtr.Zero, IntPtr.Zero, out ctx);
    if (rc != 0) { ctx = IntPtr.Zero; LastError = "Smart card service not available (0x" + rc.ToString("X8") + ")"; return false; }
    return true;
  }

  public static void Reset() {
    if (ctx != IntPtr.Zero) { SCardReleaseContext(ctx); ctx = IntPtr.Zero; }
  }

  public static string[] Readers() {
    if (!Init()) return new string[0];
    uint len = 0;
    int rc = SCardListReadersW(ctx, null, null, ref len);
    if (rc != 0 || len == 0) { if ((uint)rc != 0x8010002E) Reset(); return new string[0]; } // 0x8010002E = no readers
    char[] buf = new char[len];
    rc = SCardListReadersW(ctx, null, buf, ref len);
    if (rc != 0) { Reset(); return new string[0]; }
    List<string> list = new List<string>();
    foreach (string s in new string(buf).Split('\0')) if (s.Length > 0) list.Add(s);
    return list.ToArray();
  }

  // Simple session for one tapped card.
  public class Card : IDisposable {
    public IntPtr Handle; public uint Protocol;
    public byte[] Transmit(byte[] apdu) {
      SCARD_IO_REQUEST pci = new SCARD_IO_REQUEST();
      pci.dwProtocol = Protocol; pci.cbPciLength = 8;
      byte[] recv = new byte[300]; uint recvLen = (uint)recv.Length;
      int rc = SCardTransmit(Handle, ref pci, apdu, (uint)apdu.Length, IntPtr.Zero, recv, ref recvLen);
      if (rc != 0) return null;
      byte[] r = new byte[recvLen]; Array.Copy(recv, r, recvLen); return r;
    }
    // Returns data without the 90 00 status, or null on failure.
    public byte[] Command(byte[] apdu) {
      byte[] r = Transmit(apdu);
      if (r == null || r.Length < 2 || r[r.Length - 2] != 0x90 || r[r.Length - 1] != 0x00) return null;
      byte[] d = new byte[r.Length - 2]; Array.Copy(r, d, d.Length); return d;
    }
    public void Dispose() { SCardDisconnect(Handle, 0 /*LEAVE*/); }
  }

  public static Card Connect(string reader) {
    if (!Init()) return null;
    IntPtr h; uint proto;
    int rc = SCardConnectW(ctx, reader, 2 /*SHARED*/, 3 /*T0|T1*/, out h, out proto);
    if (rc != 0) {
      // 0x80100069 removed card, 0x8010000C no smartcard, 0x80100066 unresponsive: just "no card"
      uint u = (uint)rc;
      if (u == 0x80100003 || u == 0x80100009 || u == 0x80100017 || u == 0x8010001D) Reset();
      return null;
    }
    Card c = new Card(); c.Handle = h; c.Protocol = proto; return c;
  }

  public static string Uid(Card card) {
    byte[] d = card.Command(new byte[] { 0xFF, 0xCA, 0x00, 0x00, 0x00 });
    if (d == null || d.Length == 0) return null;
    return BitConverter.ToString(d).Replace("-", "");
  }

  // Read NTAG user memory (pages 4..), up to maxBytes.
  public static byte[] ReadUserMemory(Card card, int maxBytes) {
    List<byte> all = new List<byte>();
    for (int page = 4; all.Count < maxBytes && page < 4 + 220; page += 4) {
      byte[] d = card.Command(new byte[] { 0xFF, 0xB0, 0x00, (byte)page, 0x10 });
      if (d == null || d.Length == 0) break;
      all.AddRange(d);
      // stop early once the NDEF terminator has been read
      if (all.IndexOf(0xFE) >= 0 && HasCompleteTlv(all)) break;
    }
    return all.ToArray();
  }

  static bool HasCompleteTlv(List<byte> mem) {
    int i = 0;
    while (i < mem.Count) {
      byte t = mem[i];
      if (t == 0x00) { i++; continue; }
      if (t == 0xFE) return true;
      if (i + 1 >= mem.Count) return false;
      int len = mem[i + 1], hdr = 2;
      if (len == 0xFF) { if (i + 3 >= mem.Count) return false; len = (mem[i + 2] << 8) | mem[i + 3]; hdr = 4; }
      i += hdr + len;
    }
    return false;
  }

  // Finds "BAC-CARD:xxxx" in the NDEF text records, or null.
  public static string BacNumber(byte[] mem) {
    int i = 0;
    while (i < mem.Length) {
      byte t = mem[i];
      if (t == 0x00) { i++; continue; }
      if (t == 0xFE || i + 1 >= mem.Length) return null;
      int len = mem[i + 1], hdr = 2;
      if (len == 0xFF) { if (i + 3 >= mem.Length) return null; len = (mem[i + 2] << 8) | mem[i + 3]; hdr = 4; }
      if (t == 0x03) return ParseNdef(mem, i + hdr, Math.Min(len, mem.Length - i - hdr));
      i += hdr + len;
    }
    return null;
  }

  static string ParseNdef(byte[] m, int start, int length) {
    int p = start, end = start + length;
    while (p < end) {
      byte h = m[p++];
      bool sr = (h & 0x10) != 0, il = (h & 0x08) != 0; int tnf = h & 0x07;
      if (p >= end) return null;
      int typeLen = m[p++];
      int payLen;
      if (sr) { if (p >= end) return null; payLen = m[p++]; }
      else { if (p + 4 > end) return null; payLen = (m[p] << 24) | (m[p + 1] << 16) | (m[p + 2] << 8) | m[p + 3]; p += 4; }
      int idLen = 0;
      if (il) { if (p >= end) return null; idLen = m[p++]; }
      if (p + typeLen + idLen + payLen > end) return null;
      bool isText = tnf == 1 && typeLen == 1 && m[p] == (byte)'T';
      p += typeLen + idLen;
      if (isText && payLen > 0) {
        int status = m[p]; int lang = status & 0x3F;
        if (1 + lang <= payLen) {
          Encoding enc = (status & 0x80) != 0 ? Encoding.BigEndianUnicode : Encoding.UTF8;
          string text = enc.GetString(m, p + 1 + lang, payLen - 1 - lang);
          if (text.StartsWith("BAC-CARD:")) {
            StringBuilder sb = new StringBuilder();
            foreach (char c in text.Substring(9)) if (char.IsLetterOrDigit(c) && c < 128) sb.Append(char.ToUpperInvariant(c));
            if (sb.Length >= 4) return sb.ToString();
          }
        }
      }
      p += payLen;
      if ((h & 0x40) != 0) break; // ME
    }
    return null;
  }

  static byte[] TextRecord(string text, bool first, bool last) {
    byte[] t = Encoding.UTF8.GetBytes(text);
    List<byte> r = new List<byte>();
    byte h = 0x11; // SR + TNF well-known
    if (first) h |= 0x80; if (last) h |= 0x40;
    r.Add(h); r.Add(1); r.Add((byte)(3 + t.Length)); r.Add((byte)'T');
    r.Add(2); r.Add((byte)'e'); r.Add((byte)'n'); r.AddRange(t);
    return r.ToArray();
  }

  // Writes the BAC card number as NDEF to an NTAG21x. Returns null on success, else an error message.
  public static string WriteBacNumber(Card card, string number) {
    List<byte> msg = new List<byte>();
    msg.AddRange(TextRecord("BAC-CARD:" + number, true, false));
    msg.AddRange(TextRecord("Begin Again Cafe loyalty card", false, true));
    List<byte> tlv = new List<byte>();
    tlv.Add(0x03); tlv.Add((byte)msg.Count); tlv.AddRange(msg); tlv.Add(0xFE);
    while (tlv.Count % 4 != 0) tlv.Add(0x00);

    // Check the capability container (page 3) for size / write access.
    byte[] cc = card.Command(new byte[] { 0xFF, 0xB0, 0x00, 0x03, 0x04 });
    if (cc == null || cc.Length < 4) return "This card type can't be written here. Use NTAG213/215/216 cards or stickers.";
    if (cc[0] != 0xE1) return "This card isn't NFC-formatted (NTAG). Use NTAG213/215/216 cards or stickers.";
    if ((cc[3] & 0xF0) != 0) return "This card is locked (read-only).";
    int capacity = cc[2] * 8;
    if (tlv.Count > capacity) return "This card is too small.";

    for (int i = 0; i < tlv.Count; i += 4) {
      byte[] apdu = new byte[] { 0xFF, 0xD6, 0x00, (byte)(4 + i / 4), 0x04, tlv[i], tlv[i + 1], tlv[i + 2], tlv[i + 3] };
      if (card.Command(apdu) == null) return "Writing failed – keep the card still on the reader and try again.";
    }
    return null;
  }
}
"@

function Post-Json($path, $body) {
  $json = $body | ConvertTo-Json -Compress -Depth 5
  return Invoke-RestMethod -Uri "$Server/api$path" -Method Post -ContentType "application/json; charset=utf-8" `
    -Body ([System.Text.Encoding]::UTF8.GetBytes($json)) -TimeoutSec 5
}

Write-Host "BAC Card Reader – sending cards to $Server"
Write-Host "Keep this window open (it can be minimised)."
Write-Host ""

$lastCard = @{}          # reader -> id of the card currently on it
$lastStatusAt = [DateTime]::MinValue
$lastReaders = ""
$writeJob = $null
$serverOk = $true

while ($true) {
  try {
    $readers = [BacPcsc]::Readers()
    $names = ($readers -join ", ")
    if ($names -ne $lastReaders) {
      if ($readers.Count -eq 0) {
        Write-Host "$(Get-Date -Format T)  No NFC reader found. Plug in the USB reader. $([BacPcsc]::LastError)"
      } else {
        Write-Host "$(Get-Date -Format T)  Reader ready: $names"
      }
      $lastReaders = $names
    }

    # Tell the server we're alive every ~3s and pick up write jobs.
    if (((Get-Date) - $lastStatusAt).TotalSeconds -ge 3) {
      try {
        $resp = Post-Json "/nfc/reader-status" @{ device = $Device; readers = @($readers) }
        $writeJob = $resp.data.writeJob
        if (-not $serverOk) { Write-Host "$(Get-Date -Format T)  Connected to the BAC server again." }
        $serverOk = $true
      } catch {
        if ($serverOk) { Write-Host "$(Get-Date -Format T)  Can't reach the BAC server at $Server – is it running?" }
        $serverOk = $false
        $writeJob = $null
      }
      $lastStatusAt = Get-Date
    }

    foreach ($reader in $readers) {
      $card = [BacPcsc]::Connect($reader)
      if ($null -eq $card) { $lastCard[$reader] = $null; continue }
      try {
        $uid = [BacPcsc]::Uid($card)
        if (-not $uid) { continue }

        if ($writeJob -and $lastCard[$reader] -ne "written:$uid") {
          $err = [BacPcsc]::WriteBacNumber($card, [string]$writeJob.cardNumber)
          $ok = ($null -eq $err)
          $msg = if ($ok) { [string]$writeJob.cardNumber } else { $err }
          Write-Host "$(Get-Date -Format T)  Write $($writeJob.cardNumber): $(if ($ok) { 'OK' } else { $err })"
          try { Post-Json "/nfc/write-result" @{ jobId = $writeJob.id; ok = $ok; message = $msg; cardNumber = [string]$writeJob.cardNumber } | Out-Null } catch {}
          $writeJob = $null
          $lastCard[$reader] = "written:$uid"   # don't read it as a tap until it's lifted off
          continue
        }

        $mem = [BacPcsc]::ReadUserMemory($card, 160)
        $bac = [BacPcsc]::BacNumber($mem)
        $id = if ($bac) { $bac } else { $uid }
        if ($lastCard[$reader] -eq $id -or $lastCard[$reader] -eq "written:$uid") { continue } # same card still on the reader
        $lastCard[$reader] = $id
        try {
          $r = Post-Json "/nfc/tap" @{ uid = $id; device = $Device }
          $who = if ($r.data.registered) { if ($r.data.customer) { $r.data.customer.name } else { "(disabled card)" } } else { "new card" }
          Write-Host "$(Get-Date -Format T)  Card $id -> $who"
        } catch {
          Write-Host "$(Get-Date -Format T)  Card $id read, but the BAC server didn't answer."
        }
      } finally {
        $card.Dispose()
      }
    }
  } catch {
    Write-Host "$(Get-Date -Format T)  Error: $($_.Exception.Message)"
    [BacPcsc]::Reset()
    Start-Sleep -Seconds 2
  }
  Start-Sleep -Milliseconds 250
}
