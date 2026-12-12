import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const ESP32_CHIP_PATTERNS = [
  /CH340/i,
  /CH341/i,
  /CH9102/i,
  /CP210/i,
  /Silicon Labs/i,
  /FTDI/i,
  /USB-SERIAL/i,
  /USB Serial/i,
  /ESP32/i,
  /VID_1A86/i,
  /VID_10C4/i,
  /VID_0403/i,
  /VID_303A/i,
];

function classifyPort(name, deviceId) {
  const combined = `${name} ${deviceId}`;
  if (/Bluetooth/i.test(combined) || /BTHENUM/i.test(combined)) {
    return 'bluetooth';
  }
  if (ESP32_CHIP_PATTERNS.some((re) => re.test(combined))) {
    return 'esp32_candidate';
  }
  return 'other';
}

export async function scanSerialPorts() {
  const checkedAt = new Date().toISOString();
  if (process.platform !== 'win32') {
    return {
      platform: process.platform,
      detectedEsp32: false,
      esp32Ports: [],
      ports: [],
      checkedAt,
      note: 'Windows PnP scanner is only active on win32 hosts.',
    };
  }

  try {
    const psScript =
      "Get-CimInstance Win32_PnPEntity | Where-Object { $_.Name -match 'COM\\d+|CH340|CP210|FTDI|ESP32|USB.*Serial' } | Select-Object Name, DeviceID, Status | ConvertTo-Json -Compress";
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      { timeout: 6000 }
    );

    const trimmed = stdout.trim();
    const rawItems = trimmed
      ? Array.isArray(JSON.parse(trimmed))
        ? JSON.parse(trimmed)
        : [JSON.parse(trimmed)]
      : [];

    const ports = rawItems.map((item) => {
      const name = String(item.Name || '');
      const deviceId = String(item.DeviceID || '');
      const comMatch = name.match(/\((COM\d+)\)/i);
      const kind = classifyPort(name, deviceId);
      return {
        port: comMatch ? comMatch[1] : null,
        name,
        deviceId,
        status: item.Status || 'OK',
        kind,
      };
    });

    const esp32Ports = ports.filter((p) => p.kind === 'esp32_candidate');
    return {
      platform: process.platform,
      detectedEsp32: esp32Ports.length > 0,
      esp32Ports,
      ports,
      checkedAt,
    };
  } catch (err) {
    return {
      platform: process.platform,
      detectedEsp32: false,
      esp32Ports: [],
      ports: [],
      checkedAt,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
