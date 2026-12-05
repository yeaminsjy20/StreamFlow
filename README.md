# StreamFlow — Bufferless YouTube Live Extension

A lightweight, cross-browser **Manifest V3** extension that delivers smooth, uninterrupted **YouTube Live** playback across **Brave, Chrome, Edge, Opera, Vivaldi, and Firefox (128+)**.

---

## Features

- **Zero-Repeat Buffer Cushioning** — Gently adjusts playback pacing (`0.94x`, pitch-preserved) when your buffer dips low so it refills smoothly before stalling, without ever seeking backwards or repeating video frames.
- **Forward-Only MSE Gap Recovery** — Automatically steps past tiny blank Media Source Extensions (MSE) buffer gaps that otherwise freeze live playback.
- **Wi-Fi Drop Auto-Resume** — Automatically resumes stalled playback the moment your connection recovers.
- **Hardware-Accelerated Decoding** — Blocks software-decoded AV1 (and optionally prefers H.264 in Weak Wi-Fi mode) to eliminate CPU spikes and dropped frames.
- **Zero-Jank Player Relief** — Disables YouTube's GPU-heavy Ambient Mode glow, isolates live chat repaints, and prevents background tab throttling.
- **Access Key Gate** — Requires your provided access key inside the popup to activate the extension.

---

## Quick Start

### 1. Download
Clone the repository or click **Code → Download ZIP** and extract it:

```bash
git clone https://github.com/yeaminsjy20/StreamFlow.git
```

### 2. Install in Your Browser

#### Brave, Chrome, Edge, Opera, Vivaldi
1. Open your browser's extensions page (`brave://extensions`, `chrome://extensions`, `edge://extensions`, `opera://extensions`, or `vivaldi://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the `StreamFlow` folder.

#### Firefox (128+)
1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on...** and select `manifest.json`.

### 3. Activate
1. Click the **StreamFlow** icon in your browser toolbar.
2. Enter the access key / password: **`streamflow99`** and click **Unlock Extension**.
3. Choose your preferred mode (**Smooth**, **Weak Wi-Fi**, or **Low Delay**) and refresh any open YouTube Live tab once.

---

## Project Structure

```text
StreamFlow/
├── manifest.json               # Manifest V3 cross-browser config
├── shared/
│   └── config.js               # Modes, defaults & SHA-256 access key verification
├── background/
│   └── service-worker.js       # Storage initialization & live badge indicator
├── content/
│   ├── bridge.js               # Isolated-world settings & telemetry bridge
│   ├── page-engine.js          # Main-world anti-buffer, codec & gap recovery engine
│   └── styles.css              # GPU Ambient Mode & live chat paint relief
├── popup/
│   ├── popup.html              # Access key gate & minimal 1-click dashboard
│   ├── popup.css               # Dark UI theme
│   └── popup.js                # Unlock controller & live telemetry
└── icons/                      # Extension icons (16, 32, 48, 128px)
```

## Branches

- `main` — Stable, release-ready extension (`v1.1.0`)
- `dev` — Active development branch
