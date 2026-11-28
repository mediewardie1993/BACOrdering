# Begin Again Cafe – Ordering App (local)

Everything runs on one Windows PC in the cafe. No internet or cloud service needed.

- `mobile.html` – customer ordering page (phones on the cafe Wi-Fi, or the APK)
- `staff.html` – staff order board
- `server.js` – local server + database (`data/bac.db`, created automatically)

## Run

1. Install **Node.js 22.13 or newer** (LTS from https://nodejs.org).
2. Double-click **`Start BAC Server.bat`** (or run `npm start`).
3. The window prints the addresses to use, for example:
   - On the PC: `http://localhost:3000/staff.html`
   - On phones (same Wi-Fi): `http://192.168.1.10:3000/mobile.html`

If phones can't connect, allow Node.js through Windows Firewall on **Private** networks
(Windows usually asks the first time you start the server).

## Data

All orders, menu prices and settings are stored in `data/bac.db`.
**Back up this file** – copy it while the server is stopped.
It is never served to phones and is not committed to git.
