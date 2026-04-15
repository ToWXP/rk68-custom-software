# RK68 Custom Control

Custom RGB control app for the RK68 keyboard (VID: `0c45`, PID: `8008`).

## Disclaimer

This software writes low‑level USB/HID data to your keyboard. Use it at your own risk — it **may malfunction or brick the device**. The author assumes no responsibility for any damage or data loss.

## Features

- Per‑key RGB editing with presets
- Select rows / select all / clear
- Reliable send (the app sends the RGB payload multiple times)

## Requirements

- Windows 10/11
- Node.js LTS (recommended: Node 20)

> For USB control on interface 0, WinUSB/libusbK may be required. If USB access fails, the app falls back to HID.

## Setup

```
npm install
npm start
```

## Usage

1. **CONNECT** — connects the keyboard
2. Click keys to select them
3. Pick color with sliders or presets
4. **Apply to Selected** or **Fill All Keys**
5. **Send to Keyboard**

## Packaging (Windows EXE + installer)

```
npm install
npm run dist
```

The installer will be created in the `dist` folder.

To add a custom app icon, place an `.ico` file and set it in `package.json`:

```json
"build": {
  "appId": "com.rk68.control",
  "productName": "RK68 Control",
  "win": { "icon": "assets/icon.ico" }
}
```

## Troubleshooting

**node-hid build fails (node-gyp / Visual Studio):**
- Install Visual Studio Build Tools
- Enable **Desktop development with C++**
- Ensure **Windows 10/11 SDK** is installed
- Re-run `npm install`

If builds still fail, use **Node 20 LTS**, delete `node_modules` + `package-lock.json`, then reinstall.

## Protocol notes (discovered)

USB HID SetReport (64 bytes) to VID:0c45 PID:8008:
1. Init packet: `00 04 20 00 ... 00 08 00 ...`
2. Key-color packets: `[keycode][R][G][B]` x15 per packet
3. 3x empty packets
4. Commit packet: `00 04 02 00 ...`
