# Begin Again Cafe – ordering + NFC points (runs on one PC)

Everything runs on one Windows PC in the cafe. No internet or cloud.

| Screen | URL | Who |
|---|---|---|
| Home (links + phone app downloads) | `/` | anyone |
| Ordering | `/mobile.html` | customers on cafe Wi-Fi |
| Staff board (orders, Mark Paid) | `/staff.html` | staff |
| Points (tap card, add/redeem, write test cards) | `/points.html` | staff (BAC Points app) |
| Points admin (rules, rewards, customers, backups) | `/admin.html` | owner (BAC Admin app, PIN) |

- `server.js`, `lib/` – local server + SQLite (`node:sqlite`, Node 22.13+). Data in `data/bac.db`
  (installed: `C:\ProgramData\BAC Cafe\data`). Daily backups in `backups/`.
- `android/` – BAC Points / BAC Admin apps (`./gradlew assembleRelease`). Built APKs in `downloads/`.
- `installer/` – Windows installer (`installer/build.sh`, needs NSIS) with Node.js bundled.

See **TESTING-GUIDE.md** to try it with a PC and an Android phone hotspot.

Run from source: `npm start`, then open `http://localhost:3000/`.
