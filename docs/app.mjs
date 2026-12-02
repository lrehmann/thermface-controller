import {
  SERVICE, RECEIVE, SEND, STATUS, FIRMWARE, CONTROL, CONFIGURE, LOCK, NAME, CLOCK, RECORDS,
  MIN_RPM, MAX_RPM, PRODUCT_CODE, HEAT_LEVELS, command, speedCommand, heatCommand, runCommand, renameCommand,
  clockCommand, recordCommand, decode, hex, parseHex,
} from "./protocol.mjs";

const $ = id => document.getElementById(id);
const connect = $("connect");
const detail = $("connection-detail");
const state = $("connection-state");
const log = $("log");
const linkedControls = [...document.querySelectorAll("[data-connected]")];
const speedSlider = $("speed");
const heatButtons = [...document.querySelectorAll("[data-heat-level]")];
const displayFields = ["battery", "firmware", "motor", "heat", "device-id", "target-speed", "motor-level",
  "force", "target-time", "faults", "updated", "codes", "attachment"];
const renamedKey = "thermface-advertised-name";
let device;
let link;
let connecting = false;

function setLinkState(kind, message) {
  state.dataset.state = kind;
  state.textContent = { online: "Connected", offline: "Disconnected", pending: "Connecting" }[kind];
  detail.textContent = message;
  connect.textContent = kind === "online" ? "Disconnect" : "Connect";
  renderButtons();
}

function setText(id, value) {
  const node = $(id);
  const next = String(value);
  if (node.textContent !== next) node.textContent = next;
}

function renderButtons() {
  const online = Boolean(link?.verified && link.device.gatt.connected);
  connect.disabled = connecting || !navigator.bluetooth;
  for (const control of linkedControls) {
    const cancelHistory = control.id === "read-history" && link?.readingHistory;
    const requiresHeat = control.dataset.heatLevel !== undefined && link?.status?.heatLevel == null;
    const disabled = !online || requiresHeat || (link.busy && !cancelHistory);
    if (control.disabled !== disabled) control.disabled = disabled;
  }
  setText("read-history", link?.readingHistory ? "Cancel read" : "Read history");
  setText("lock", link?.status?.running === "Locked" ? "Unlock device" : "Lock device");
  setText("resume", link?.status?.running === "Standby" ? "Start" : "Resume");
  for (const button of heatButtons) {
    const pressed = String(link?.status?.heatLevel === Number(button.dataset.heatLevel));
    if (button.getAttribute("aria-pressed") !== pressed) button.setAttribute("aria-pressed", pressed);
  }
}

function message(id, text, error = false) {
  const target = $(id);
  target.textContent = text;
  target.classList.toggle("error", error);
}

function append(kind, text) {
  const entry = document.createElement("li");
  entry.className = kind.toLowerCase();
  entry.textContent = `${new Date().toISOString()}  ${kind}  ${text}`;
  const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 28;
  log.append(entry);
  if (log.children.length > 300) log.firstElementChild.remove();
  if (atEnd) log.scrollTop = log.scrollHeight;
}

function resetMetrics() {
  for (const id of displayFields) $(id).textContent = "—";
  for (const id of ["battery", "firmware", "motor", "heat"]) $(`${id}-detail`).textContent = "";
  $("history").replaceChildren();
  $("history-table").hidden = true;
  message("history-status", "Read sessions stored on the device.");
}

function showPacket(active, frame) {
  if (frame.opcode === STATUS && "rpm" in frame) {
    active.status = frame;
    setText("battery", frame.battery === null ? "—" : `${frame.battery}%`);
    setText("battery-detail", frame.charging ? "Charging" : "On battery");
    setText("motor", `${frame.rpm.toLocaleString()} rpm`);
    setText("motor-detail", frame.running);
    setText("heat", frame.heatLevel == null ? "—" : (HEAT_LEVELS[frame.heatLevel] ?? `Level ${frame.heatLevel}`));
    setText("heat-detail", frame.heatLevel == null ? "Heated head unavailable"
      : (["", "42 °C setting", "46 °C setting", "50 °C setting"][frame.heatLevel] ?? ""));
    setText("target-speed", `${frame.setRpm.toLocaleString()} rpm`);
    setText("motor-level", frame.motorLevel ?? "—");
    setText("force", `${frame.force} / ${frame.setForce}`);
    setText("target-time", frame.setTime);
    const faults = [];
    if (frame.errorBits & 1) faults.push("Battery overheat");
    if (frame.errorBits & 2) faults.push("Motor overheat");
    if (frame.errorBits & 64) faults.push("Heated head overheat");
    if (frame.errorBits & ~67) faults.push(`Other (0x${(frame.errorBits & ~67).toString(16)})`);
    setText("faults", faults.join(", ") || "None reported");
    setText("updated", new Date().toLocaleTimeString());
    renderButtons();
  }
  if (frame.opcode === FIRMWARE && "version" in frame) {
    setText("firmware", frame.version);
    setText("codes", [frame.productCode, frame.mcuCode, frame.manufacturerCode]
      .map(code => `0x${code.toString(16).padStart(2, "0")}`).join(" / "));
    setText("attachment", frame.attachmentFirmware
      ? `${frame.attachmentFirmware} · type ${frame.attachmentType}`
      : "—");
  }
}

function settle(active, pending, error, value) {
  if (active.pending !== pending) return;
  clearTimeout(pending.timer);
  active.pending = null;
  if (error) pending.reject(error);
  else pending.resolve(value);
}

function onValue(event) {
  const active = link;
  if (!active || event.target !== active.rx) return;
  const value = active.rx.value;
  const data = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  append("RX", data.length ? hex(data) : "(empty)");
  const frame = decode(data);
  if (!frame) return;
  showPacket(active, frame);
  const pending = active.pending;
  if (pending?.opcode !== frame.opcode) return;
  if (!pending.accept || pending.accept(frame)) settle(active, pending, null, frame);
}

function closeLink(label) {
  const previous = link;
  link = null;
  if (previous) {
    clearInterval(previous.poll);
    previous.rx.removeEventListener("characteristicvaluechanged", onValue);
    if (previous.pending) settle(previous, previous.pending, new Error("Bluetooth disconnected."));
  }
  resetMetrics();
  setLinkState("offline", label);
}

function disconnected(event) {
  if (event.target !== device || !link) return;
  append("BLE", "Disconnected");
  closeLink("Bluetooth link closed. Power on the device to reconnect.");
}

async function send(active, bytes) {
  if (active !== link || !active.device.gatt.connected) throw new Error("Connect the device first.");
  append("TX", hex(bytes));
  await active.tx.writeValueWithoutResponse(bytes);
}

function exchange(active, bytes, { accept, timeout = 2300 } = {}) {
  if (active !== link || !active.device.gatt.connected) return Promise.reject(new Error("Bluetooth disconnected."));
  if (active.pending) return Promise.reject(new Error("A Bluetooth request is already in progress."));
  return new Promise((resolve, reject) => {
    const pending = { opcode: bytes[2], resolve, reject, accept };
    active.pending = pending;
    pending.timer = setTimeout(() => settle(active, pending, new Error("The device did not reply in time.")), timeout);
    send(active, bytes).catch(error => settle(active, pending, error));
  });
}

function readStatus(active) {
  return exchange(active, command(STATUS), { accept: frame => "rpm" in frame });
}

function readFirmware(active) {
  return exchange(active, command(FIRMWARE), { accept: frame => "version" in frame });
}

function rememberedName() {
  try {
    return localStorage.getItem(renamedKey);
  } catch {
    return null;
  }
}

async function connectDevice() {
  if (link?.device.gatt.connected) {
    device.gatt.disconnect();
    closeLink("Bluetooth link closed.");
    return;
  }

  connecting = true;
  setLinkState("pending", "Choose ThermFace Massage in the Bluetooth picker.");
  message("action-status", "");
  message("settings-status", "");
  try {
    const alternate = rememberedName();
    const filters = [{ namePrefix: "ThermFace Massage" }];
    if (alternate) filters.push({ name: alternate });
    const selected = await navigator.bluetooth.requestDevice({ filters, optionalServices: [SERVICE] });
    device?.removeEventListener("gattserverdisconnected", disconnected);
    device = selected;
    device.addEventListener("gattserverdisconnected", disconnected);
    detail.textContent = "Opening the Bluetooth connection…";
    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(SERVICE);
    const rx = await service.getCharacteristic(RECEIVE);
    const tx = await service.getCharacteristic(SEND);
    await rx.startNotifications();
    const active = { device, rx, tx, pending: null, poll: null, pollRead: null, busy: false, verified: false, status: null };
    link = active;
    rx.addEventListener("characteristicvaluechanged", onValue);
    append("BLE", "Connected · FFE0 / FFE1 / FFE2");
    const firmware = await readFirmware(active);
    if (firmware.productCode !== PRODUCT_CODE) throw new Error("The selected device did not identify as ThermFace Massage.");
    active.verified = true;
    $("device-id").textContent = device.id;
    $("device-name").value = device.name || "";
    setLinkState("online", device.name || "ThermFace Massage");
    await run(active, async () => {
      const status = await readStatus(active);
      if (status.setRpm >= MIN_RPM && status.setRpm <= MAX_RPM) {
        speedSlider.valueAsNumber = status.setRpm;
        showSelectedSpeed();
      }
    });
    if (link === active) {
      active.poll = setInterval(() => {
        if (document.hidden || active.busy || active.pollRead || active.pending) return;
        active.pollRead = readStatus(active)
          .catch(error => append("Error", `Status update: ${error.message}`))
          .finally(() => { active.pollRead = null; });
      }, 3000);
    }
  } catch (error) {
    const label = error.name === "NotFoundError" && detail.textContent.startsWith("Choose")
      ? "No device selected. Power on ThermFace Massage and try again."
      : error.message;
    closeLink(label);
    if (device?.gatt.connected) device.gatt.disconnect();
    append("Error", label);
  } finally {
    connecting = false;
    renderButtons();
  }
}

async function run(active, task, target = "action-status") {
  if (!active?.verified || active !== link || active.busy) return;
  active.busy = true;
  renderButtons();
  message(target, "");
  try {
    await active.pollRead;
    if (active !== link) return;
    const text = await task(active);
    if (text && link === active) message(target, text);
  } catch (error) {
    message(target, error.message, true);
    append("Error", error.message);
  } finally {
    active.busy = false;
    renderButtons();
  }
}

function confirmed(reply) {
  if (reply.result !== 1) throw new Error(`The device didn’t accept the command (reply ${reply.result ?? "unknown"}).`);
}

async function applyControl(active, bytes, summarize) {
  const reply = await exchange(active, bytes);
  if (bytes[2] === CONTROL || bytes[2] === CONFIGURE) confirmed(reply);
  const status = await readStatus(active);
  return summarize(status);
}

function showSelectedSpeed() {
  const label = `${speedSlider.valueAsNumber.toLocaleString()} rpm`;
  setText("speed-value", label);
  speedSlider.setAttribute("aria-valuetext", label);
}

function applySelectedSpeed() {
  const rpm = speedSlider.valueAsNumber;
  return run(link, active => applyControl(active, speedCommand(rpm), status =>
    status.rpm ? `Device reports ${status.rpm.toLocaleString()} rpm.`
      : `Target ${status.setRpm.toLocaleString()} rpm. Device is ${status.running.toLowerCase()}.`));
}

function showRecord(record) {
  const row = document.createElement("tr");
  const fields = [record.id, record.timestamp ? new Date(record.timestamp * 1000).toLocaleString() : "—",
    record.duration, record.effectiveTime, record.rpm, record.averageForce,
    record.motorLevel ?? "—", HEAT_LEVELS[record.heatLevel] ?? record.heatLevel ?? "—"];
  for (const value of fields) row.insertCell().textContent = value;
  $("history").append(row);
  $("history-table").hidden = false;
}

async function readHistory(active) {
  $("history").replaceChildren();
  $("history-table").hidden = true;
  active.readingHistory = true;
  active.cancelHistory = false;
  renderButtons();
  let count = 0;
  const seen = new Set();
  try {
    for (let index = 0; index <= 0xffff && !active.cancelHistory; index++) {
      message("history-status", count ? `Reading stored sessions… ${count} received` : "Reading stored sessions…");
      const frame = await exchange(active, recordCommand(index));
      if (frame.recordsEnd) break;
      if (frame.recordError || !frame.record) {
        if (count) return `Received ${count} stored sessions. The device declined the next index.`;
        throw new Error("The device declined the history request.");
      }
      const key = `${frame.record.id}:${frame.record.timestamp}`;
      if (seen.has(key)) break;
      seen.add(key);
      showRecord(frame.record);
      count++;
    }
  } catch (error) {
    if (!count || active !== link) throw error;
    return `Received ${count} sessions before the device stopped replying.`;
  } finally {
    active.readingHistory = false;
    renderButtons();
  }
  if (active.cancelHistory) return `Read canceled after ${count} sessions.`;
  return count ? `Received ${count} stored sessions.` : "No stored sessions reported.";
}

connect.addEventListener("click", connectDevice);
$("refresh").addEventListener("click", () => run(link, async active => {
  await readStatus(active);
  await readFirmware(active);
  return "Device status refreshed.";
}));
speedSlider.addEventListener("input", showSelectedSpeed);
speedSlider.addEventListener("change", applySelectedSpeed);
for (const button of heatButtons) {
  button.addEventListener("click", () => {
    const level = Number(button.dataset.heatLevel);
    return run(link, active => applyControl(active, heatCommand(level), status => status.heatLevel == null
      ? "The device didn’t report a heated head."
      : `Device reports heat: ${HEAT_LEVELS[status.heatLevel] ?? status.heatLevel}.`));
  });
}
for (const button of document.querySelectorAll("[data-session-command]")) {
  const mode = button.dataset.sessionCommand;
  button.addEventListener("click", () => {
    if (mode === "resume" && link?.status?.running === "Standby") return applySelectedSpeed();
    return run(link, active =>
      applyControl(active, runCommand(mode), status => `Device reports ${status.running.toLowerCase()}.`));
  });
}
$("configure").addEventListener("click", () => run(link, active =>
  applyControl(active, speedCommand(speedSlider.valueAsNumber, true), status => `Device target is ${status.setRpm.toLocaleString()} rpm.`),
  "settings-status"));
$("lock").addEventListener("click", () => run(link, active => {
  const locking = active.status?.running !== "Locked";
  return applyControl(active, command(LOCK, [Number(locking)]), status => `Device reports ${status.running.toLowerCase()}.`);
}, "settings-status"));
$("clock").addEventListener("click", () => run(link, async active => {
  const reply = await exchange(active, clockCommand());
  if (reply.result !== 1) throw new Error("The device didn’t confirm the clock update.");
  return "Device clock synced.";
}, "settings-status"));
$("rename-form").addEventListener("submit", event => {
  event.preventDefault();
  void run(link, async active => {
    const name = $("device-name").value.trim();
    await exchange(active, renameCommand(name));
    try {
      localStorage.setItem(renamedKey, name);
    } catch {
      // The device can still be renamed when browser storage is unavailable.
    }
    return "The device replied. Its Bluetooth name will refresh on reconnect.";
  }, "settings-status");
});
$("read-history").addEventListener("click", () => {
  if (link?.readingHistory) {
    link.cancelHistory = true;
    return;
  }
  void run(link, readHistory, "history-status");
});
$("read").addEventListener("click", () => run(link, async active => {
  const value = await active.rx.readValue();
  if (!value.byteLength) message("action-status", "FFE1 returned an empty value. Live replies use notifications.");
}));
$("clear-log").addEventListener("click", () => log.replaceChildren());
$("export-log").addEventListener("click", () => {
  const data = [...log.children].map(entry => entry.textContent).join("\n");
  const url = URL.createObjectURL(new Blob([data + "\n"], { type: "text/plain" }));
  const download = document.createElement("a");
  download.href = url;
  download.download = "thermface-bluetooth.txt";
  download.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
$("raw-form").addEventListener("submit", event => {
  event.preventDefault();
  void run(link, async active => {
    await send(active, parseHex($("raw-input").value));
    return "Packet written. Device replies appear in the log.";
  });
});
if (!navigator.bluetooth) {
  setLinkState("offline", "Open this page in Chrome on a Bluetooth-enabled computer or Android device.");
}
