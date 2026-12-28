<p align="center"><img src="public/icon.png" width="96" alt="LocalDrop icon"></p>
<h1 align="center">LocalDrop</h1>

<p align="center">
  <img src="https://img.shields.io/badge/version-1.0-0078D4" alt="Version 1.0">
  <img src="https://img.shields.io/badge/Windows-10%20%C2%B7%2011-0078D4" alt="Windows 10 and 11">
  <img src="https://img.shields.io/badge/iPhone%20%C2%B7%20iPad-Safari-555555?logo=apple&logoColor=white" alt="iPhone and iPad, in Safari">
  <img src="https://img.shields.io/badge/C%23%20%C2%B7%20JavaScript-3178C6" alt="C# and JavaScript">
  <br>
  <img src="https://img.shields.io/badge/size-~300%20KB-4C9A2A" alt="About 300 KB">
  <img src="https://img.shields.io/badge/install-not%20needed-7B3FE4" alt="No install needed">
  <img src="https://img.shields.io/badge/no%20account-files%20stay%20on%20your%20Wi--Fi-FF69B4" alt="No account, files stay on your Wi-Fi">
</p>

Share images, videos, and files between your Windows PC and your iPhone/iPad
over your own Wi-Fi — like AirDrop, but for Windows. No cables, no cloud, no
App Store: your Apple devices connect through Safari.

## Screenshots

**On the PC**

<img src="docs/pc.png" width="820" alt="LocalDrop on the PC: send files, shared clipboard, shared folder, and the QR code on the right">

**On the phone**

<p>
  <img src="docs/phone.png" width="300" alt="LocalDrop on a phone">
  &nbsp;
  <img src="docs/phone-viewer.png" width="300" alt="Viewing a video on the phone, with Close and Save buttons">
</p>

## The app: `LocalDrop.exe`

A tiny native Windows app (~300 KB, no installer, no console window, no Node.js
needed). Everything — the web page, icons, and server — is embedded in the exe.

- **Start it** by double-clicking `LocalDrop.exe`, `start.bat`, or the
  **LocalDrop shortcut on your Desktop**.
- A **LocalDrop icon appears in the system tray** (next to the clock).
  - Double-click it (or *Open LocalDrop*) to open the dashboard in your browser.
  - Right-click for: *Open LocalDrop*, *Copy link for phone*,
    *Open shared folder*, *Exit*.
  - Click **Exit** in the tray menu to stop the app completely.
- The dashboard opens automatically on launch and shows a **QR code**
  on the right (below the other cards if the window is narrow).
  The page on the PC signs in automatically; other devices use the QR/link.
- Only one copy runs at a time — launching it again just reopens the dashboard.
- Keep `LocalDrop.exe` in its folder: `shared/`, `config.json` and `.note.txt`
  live next to it (it's portable; move the whole folder if you like).

Requires Windows 10/11 (uses the built-in .NET Framework 4.x — nothing to install).

## Using it from your iPhone/iPad

Both devices must be on the **same Wi-Fi** network.

1. Start LocalDrop on the PC.
2. On the iPhone/iPad, scan the QR code with the Camera app (or type the link
   shown on the PC, e.g. `http://192.168.1.20:5323/#ABC234`). It opens in Safari.
3. Tip: in Safari tap *Share → Add to Home Screen* to get a LocalDrop app icon.
4. From the page you can:
   - **Send** photos, videos and files to the PC (*Photos & Videos* /
     *Browse Files* buttons, with progress bars).
   - **Download** files from the PC (tap the download button, or tap a photo or
     video to view it, then *Save*). Safari puts downloads in the *Files* app;
     to move one to Photos, open it there and use *Share → Save Image/Video*.
   - **Share text/links** both ways with the Shared clipboard box: type and tap
     *Send*; it appears on the other devices within a few seconds.
     Nothing is shared until you press *Send*.
   - **Clear all** under the file list permanently deletes every listed file
     from the `shared/` folder (it asks first).
5. On the PC you can also drag & drop files onto the page, paste with Ctrl+V,
   or drop files straight into the `shared/` folder.

## Where the files are

Everything lives in the `shared/` folder next to `LocalDrop.exe`.
Files sent from the phone land there, and anything you put there appears in
the list on all devices and in the dashboard.

## Configuration

- A 6-character access code is generated once and stored in `config.json`.
  Delete `config.json` to get a new code (devices will need the new link/QR).
- Port defaults to `5323`; if busy the next free port is used and remembered
  in `config.json`. Force one with `LocalDrop.exe --port=8080`.
- Command line flags: `--port=8080`, `--no-open` (don't open the browser),
  `--log` (write `localdrop.log` for troubleshooting).

## First run / firewall

Windows may show a **Windows Security Alert** asking to allow LocalDrop through
the firewall — click **Allow** (Private networks). Without it, the PC page works
but your phone cannot connect. If you missed the prompt, allow `LocalDrop.exe`
in *Windows Defender Firewall → Allow an app through firewall*.

## Security notes

- Access is gated by the code embedded in the link — anyone on your network
  without it gets a code prompt, and the code is only revealed to localhost.
- Traffic is plain HTTP on your LAN, which is fine for home use. Don't expose
  this to the internet or use it on untrusted public Wi-Fi networks.

## Troubleshooting

- **Phone can't connect** — make sure both devices are on the *same* Wi-Fi
  network (not cellular), and the firewall allows `LocalDrop.exe`. Some routers
  have "AP/client isolation" enabled, which blocks devices from seeing each
  other; disable it.
- **Wrong IP in the QR code** — if the PC has several network adapters (VPN,
  virtual machines), pick the right one in the *Network* dropdown above the
  QR code.
- **That access-code screen** — the code is in the link shown on the PC page
  and in `config.json` (`"key"`). On the PC itself the page signs in
  automatically; if not, open `http://localhost:5323`.

## Rebuilding from source

The source is in `windows/` (`Program.cs` = app/tray/config, `Server.cs` =
embedded HTTP server). Web UI source is in `public/` and is embedded into the
exe at build time.

    windows\build.bat

It uses the C# compiler that ships with Windows (`csc.exe` in the .NET
Framework folder) — no Visual Studio needed. `windows\make-ico.js` regenerates
`windows\assets\icon.ico` (Node.js only needed for that; the exe itself does
not use Node.js). `server.js` / `icon.js` are the earlier Node.js prototype,
kept for reference.
