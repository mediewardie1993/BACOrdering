# BAC – Testing Guide (PC + S22 over hotspot)

## 1. Install on the PC
1. Run **BAC-Setup-0.3.2.exe** → Next → keep "Start automatically" ticked → Install.
   (Windows SmartScreen may warn "unknown publisher": click *More info → Run anyway*.)
2. Tick **Start the BAC server now** on the last page. A black "BAC Cafe Server" window opens –
   leave it open. It shows the addresses to use.

## 1b. USB card reader on the PC (ACR122U etc.)
- Plug it in before starting the server. Starting **BAC Server** also starts a small minimised
  window "BAC Card Reader" – it must stay open. It shows each card it reads.
- Open `http://localhost:3000/points.html` and put a card on the reader: the customer (or
  "New card") appears. "✍️ Write a test card" also works with the USB reader.
- If nothing happens: open the "BAC Card Reader" window and read the message, or use
  Start menu → BAC Cafe → **BAC Card Reader (restart)**.

## 2. Connect the S22
1. On the S22 turn on **Mobile Hotspot**. Connect the PC to that hotspot.
2. If Windows asks "allow on this network?", say Yes.
3. Install the apps on the S22: copy **BAC-Points.apk** and **BAC-Points-Admin.apk** to the phone
   (or open `http://<PC address>:3000/` in Chrome on the phone and tap Download).
   Allow "Install unknown apps" when asked.
4. Open **BAC Points** → it searches for the PC automatically → done.
   (If not found: type the address shown in the server window, e.g. `192.168.43.20`.)
5. Turn on **NFC** in the phone settings.

## 3. Try it
- **Write a test card (optional):** in BAC Points → "✍️ Write a test card" → Write to card →
  hold a blank NTAG card/sticker on the phone. Press "New number" and write again to make the
  same sticker a different test customer.
- **Tap any NFC card** on the back of the S22 → "New card" → enter a name → Register.
- On the PC open `http://localhost:3000/points.html` – tap the card again on the phone:
  the customer appears on the PC too.
- **Add points:** Add points tab → type an amount (₱100 = 1 point) or pick a paid order.
- **Redeem:** Rewards tab → Redeem.
- **Orders:** phone Chrome → `http://<PC address>:3000/mobile.html` → place an order.
  On the PC `staff.html` → **Mark Paid**. Then in BAC Points tap the card → Add points → the order.
- **Admin app** (PIN **1234** – change it in Settings): edit rewards, ₱ per point, tiers,
  customers, adjust points, backups.

## Where the data is
`C:\ProgramData\BAC Cafe\data\bac.db` (+ daily backups in `backups\`).
Uninstalling keeps this data.
