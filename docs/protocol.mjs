export const SERVICE = 0xffe0;
export const RECEIVE = 0xffe1;
export const SEND = 0xffe2;
export const STATUS = 0x10;
export const FIRMWARE = 0x20;
export const CONTROL = 0x02;
export const CONFIGURE = 0x57;
export const LOCK = 0x56;
export const NAME = 0x24;
export const CLOCK = 0x42;
export const RECORDS = 0x41;

export const MIN_RPM = 1750;
export const MAX_RPM = 2400;
export const PRODUCT_CODE = 0x2b;
export const HEAT_LEVELS = ["Off", "Low", "Medium", "High"];
const RUNNING_STATUS = { 0: "Standby", 1: "Running", 2: "Paused", 4: "Preset running", 5: "Locked" };
const RUN_COMMANDS = { resume: 0xfd, pause: 0xfe, stop: 0xff };

function checksum(bytes) {
  return bytes.reduce((sum, byte) => (sum + byte) & 0xff, 0);
}

function uint16(bytes, offset) {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

export function command(opcode, payload = []) {
  const body = [opcode, payload.length, ...payload];
  return Uint8Array.of(0xaa, checksum(body), ...body);
}

export function speedCommand(rpm, configure = false) {
  if (!Number.isInteger(rpm) || rpm < MIN_RPM || rpm > MAX_RPM) {
    throw new RangeError(`Enter a speed from ${MIN_RPM} to ${MAX_RPM} rpm.`);
  }
  return command(configure ? CONFIGURE : CONTROL, [1, 0, 0, 0, rpm >> 8, rpm & 0xff, 0, 0, 0]);
}

export function heatCommand(level) {
  if (!Number.isInteger(level) || level < 0 || level >= HEAT_LEVELS.length) {
    throw new RangeError("Choose one of the device’s heat levels.");
  }
  return command(CONTROL, [7, 1, 0, 0, 0, level, 0, 0, 0]);
}

export function runCommand(mode) {
  const value = RUN_COMMANDS[mode];
  if (value === undefined) throw new RangeError("Unknown motor command.");
  return command(CONTROL, [0xff, value, 0, 0, 0, 0, 0, 0, 0]);
}

export function renameCommand(name) {
  const bytes = new TextEncoder().encode(name);
  if (!bytes.length || bytes.length > 16 || /[\p{Cc}\p{Cf}]/u.test(name)) {
    throw new RangeError("Use a Bluetooth name that is 1–16 UTF-8 bytes.");
  }
  return command(NAME, [1, ...bytes, 0]);
}

export function clockCommand(milliseconds = Date.now()) {
  const data = new DataView(new ArrayBuffer(4));
  data.setUint32(0, Math.floor(milliseconds / 1000));
  return command(CLOCK, new Uint8Array(data.buffer));
}

export function recordCommand(index = 0) {
  return command(RECORDS, [1, 1, index >> 8, index & 0xff, 0]);
}

function versionString(value) {
  const digits = String(value);
  if (digits.length === 4) return `${digits[0]}.${digits[1]}.${digits.slice(2)}`;
  if (digits.length === 5) return `${digits[0]}.${digits.slice(1, 3)}.${digits.slice(3)}`;
  return [digits[0] ?? "0", digits[1] ?? "0", digits[2] ?? "0"].join(".");
}

function readLevels(bytes, offset) {
  const levels = { motorLevel: null, heatLevel: null };
  for (const byte of bytes.subarray(offset)) {
    if ((byte >> 4) === 1) levels.motorLevel = byte & 0xf;
    if ((byte >> 4) === 7) levels.heatLevel = byte & 0xf;
  }
  return levels;
}

export function decode(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xbb ||
      bytes[3] !== bytes.length - 4 || checksum(bytes.subarray(2)) !== bytes[1]) {
    return null;
  }

  const opcode = bytes[2];
  if (opcode === STATUS && bytes.length >= 20) {
    const battery = bytes[19] & 0x7f;
    return {
      opcode,
      battery: battery <= 100 ? battery : null,
      charging: Boolean(bytes[19] & 0x80),
      rpm: uint16(bytes, 5),
      force: uint16(bytes, 7),
      setRpm: uint16(bytes, 13),
      setForce: uint16(bytes, 15),
      setTime: uint16(bytes, 17),
      running: RUNNING_STATUS[bytes[4]] ?? `Unknown (${bytes[4]})`,
      errorBits: bytes[12],
      ...readLevels(bytes, 25),
    };
  }
  if (opcode === FIRMWARE && bytes.length >= 14) {
    return {
      opcode,
      version: versionString(uint16(bytes, 12)),
      productCode: bytes[9],
      mcuCode: bytes[10],
      manufacturerCode: bytes[8],
      attachmentType: bytes.length >= 23 ? bytes[20] : null,
      attachmentFirmware: bytes.length >= 23 ? versionString(uint16(bytes, 21)) : null,
    };
  }
  if (opcode === RECORDS) {
    if (bytes.length >= 6 && bytes[4] === 0) return { opcode, recordError: true };
    if (bytes.length < 36) return { opcode, recordsEnd: true };
    const id = uint16(bytes, 6);
    const timestamp = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(8);
    if (id === 0 && timestamp === 0) return { opcode, recordsEnd: true };
    const dominantSpeed = uint16(bytes, 24);
    return {
      opcode,
      record: {
        id, timestamp, duration: uint16(bytes, 20), effectiveTime: uint16(bytes, 22),
        rpm: dominantSpeed === 0xffff ? 0 : dominantSpeed,
        averageForce: bytes[26] === 0xff ? 0 : bytes[26],
        ...readLevels(bytes.subarray(0, 36), 29),
      },
    };
  }
  return { opcode, result: bytes.length >= 5 ? bytes[4] : null };
}

export function hex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join(" ").toUpperCase();
}

export function parseHex(text) {
  const clean = text.replace(/[\s,:-]/g, "");
  if (!/^(?:[\da-f]{2}){1,512}$/i.test(clean)) {
    throw new Error("Enter 1–512 complete hexadecimal bytes.");
  }
  return Uint8Array.from(clean.match(/../g), byte => Number.parseInt(byte, 16));
}
