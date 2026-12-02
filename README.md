# ThermFace Controller

[Open the Web Bluetooth controller](https://lrehmann.github.io/thermface-controller/) · [Read the hardware and BLE notes](https://lrehmann.github.io/thermface-controller/device.html)

A browser controller for Therabody **ThermFace Massage** (model **TRM**, FCC ID **2AU6T-TRM**, Giteki **211-260815**). The controller runs locally in the browser. The site serves static files and requires no account.

1. Open the controller in Chrome on a Bluetooth-capable computer or Android device.
2. Unplug the ThermFace from charging and power it on.
3. Click **Connect** and select **ThermFace Massage**. Release the speed slider to commit an RPM target, or use **Start** at the selected speed. Either **Stop** button ends the session.

The controller has four heat buttons and shows actual and target RPM, attachment and device firmware, battery and charging status, device errors, stored sessions, and BLE packets. The **Hardware and BLE notes** page has photo references, GATT UUIDs, packet examples, byte offsets, and the bench results.

## Findings

- The public internal photos show a **BM16** radio module with a **Beken BK3432**, a separate main control MCU, and a **7.4 V, 1,400 mAh** lithium-ion pack. [Giteki internal photos](https://fccid.io/giteki/211-260815/211-260815_01_002)
- The FCC grant lists **2.5 mW conducted** across **2402–2480 MHz**. The Giteki listing specifies **2 mW**, **40 channels**, and **2 MHz spacing**. The regulatory test reports cover BLE at **1 Mbps GFSK**. [FCC grant](https://fccid.io/2AU6TTRM), [Giteki certificate](https://fccid.io/giteki/211-260815), [Giteki test report](https://fccid.io/giteki/211-260815/211-260815_02_003)
- A unit on **3.3.2** accepted **1,750**, **1,751**, and **1,800 RPM** targets. It rejected **1,749 RPM** and each lower target tried. Therabody rates the device up to **2,400 RPM**. [Therabody specifications](https://www.therabody.com/products/thermface-facial-massager-with-heat)
- The device exposes one observed BLE service, `FFE0`. Read/notify is on `FFE1`. Commands use writes without response on `FFE2`, with device-level replies arriving on `FFE1`.

## Source layout

- [Controller](docs/index.html) and [browser Bluetooth client](docs/app.mjs)
- [Packet encoder and decoder](docs/protocol.mjs)
- [Hardware and protocol reference](docs/device.html)

Run locally from the repository root with `python3 -m http.server 8000 --bind 127.0.0.1 --directory docs`, then open [localhost:8000](http://127.0.0.1:8000/). GitHub Pages serves `main:/docs`.

Independent interoperability project. Therabody makes the device and publishes its [user manual](https://www.therabody.com/pages/thermface-massage-get-started).
