import { useState } from 'react';
import { CheckCircle2, Cloud, Cpu, Plus, RefreshCw, Usb, AlertTriangle } from 'lucide-react';

export function HardwareSetupPanel({
  serialStatus,
  health,
  onlinePhysicalCam,
  onRescanSerial,
  onAddCamera,
}) {
  const [deviceId, setDeviceId] = useState('esp32-cam-01');
  const [name, setName] = useState('ESP32-CAM Garage');
  const [ipAddress, setIpAddress] = useState('192.168.1.120');
  const [scanning, setScanning] = useState(false);
  const [adding, setAdding] = useState(false);

  const handleRescan = async () => {
    setScanning(true);
    try {
      await onRescanSerial();
    } finally {
      setScanning(false);
    }
  };

  const handleCreateCamera = async (e) => {
    e.preventDefault();
    if (!deviceId.trim() || !name.trim() || !ipAddress.trim()) return;
    setAdding(true);
    try {
      const ip = ipAddress.trim();
      await onAddCamera({
        deviceId: deviceId.trim(),
        name: name.trim(),
        ipAddress: ip,
        streamUrl: `http://${ip}:81/stream`,
        controlUrl: `http://${ip}`,
        isSimulator: false,
      });
    } finally {
      setAdding(false);
    }
  };

  const detectedEsp32 = Boolean(serialStatus?.detectedEsp32);
  const isCloudHost = Boolean(serialStatus?.platform && serialStatus.platform !== 'win32');

  return (
    <div className="space-y-6">
      {/* USB / COM Port Detection Status */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Usb className="h-5 w-5 text-sky-400" />
            <div>
              <h3 className="text-sm font-semibold text-white">
                ESP32-CAM USB / Serial Hardware Detection
              </h3>
              <p className="text-xs text-slate-400">
                Scans Windows COM ports for CH340, CP210x, FTDI, or native ESP32 USB programmers
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={scanning}
            onClick={handleRescan}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
            Rescan USB / COM Ports
          </button>
        </div>

        <div
          className={`mt-4 flex items-start gap-3 rounded-xl border p-3.5 text-xs ${
            detectedEsp32 || (isCloudHost && onlinePhysicalCam)
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
              : isCloudHost
                ? 'border-sky-500/30 bg-sky-500/10 text-sky-200'
                : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
          }`}
        >
          {detectedEsp32 || (isCloudHost && onlinePhysicalCam) ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
          ) : isCloudHost ? (
            <Cloud className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
          ) : (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          )}
          <div>
            {detectedEsp32 ? (
              <p className="font-semibold">
                ESP32-CAM USB programmer detected on{' '}
                {serialStatus.esp32Ports.map((p) => p.port || p.name).join(', ')}! Ready to flash
                via PlatformIO.
              </p>
            ) : isCloudHost ? (
              <p>
                <strong>
                  {onlinePhysicalCam
                    ? `${onlinePhysicalCam.name} (${onlinePhysicalCam.ipAddress || onlinePhysicalCam.deviceId}) is online via Wi-Fi / Cloud Bridge.`
                    : 'Running on cloud backend.'}
                </strong>{' '}
                USB/COM port scanning only applies when running locally on your Windows PC (
                <code>http://localhost:5173</code>) for flashing firmware.
              </p>
            ) : (
              <p>
                <strong>No ESP32-CAM USB programmer detected right now.</strong> Plug in your
                ESP32-CAM-MB board or FTDI/CP2102/CH340 adapter and click Rescan. Until then, the
                built-in Virtual ESP32-CAM Simulator lets you test live MJPEG, DVR backwards
                scrubbing, MP4 recording, and webhooks immediately.
              </p>
            )}
          </div>
        </div>

        {serialStatus?.ports?.length > 0 && (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2 pr-3">Port</th>
                  <th className="py-2 pr-3">Device Name</th>
                  <th className="py-2">Classification</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {serialStatus.ports.map((p, idx) => (
                  <tr key={`${p.deviceId}-${idx}`}>
                    <td className="py-1.5 pr-3 font-mono text-sky-300">{p.port || '—'}</td>
                    <td className="py-1.5 pr-3 text-slate-200">{p.name}</td>
                    <td className="py-1.5">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                          p.kind === 'esp32_candidate'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {p.kind}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add Physical Camera + PlatformIO Flashing Guide */}
      <div className="grid gap-6 lg:grid-cols-2">
        <form
          onSubmit={handleCreateCamera}
          className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/70 p-5"
        >
          <div className="flex items-center gap-2">
            <Cpu className="h-4 w-4 text-emerald-400" />
            <h3 className="text-sm font-semibold text-white">Register Physical ESP32-CAM</h3>
          </div>
          <p className="text-xs text-slate-400">
            Flashed ESP32-CAM units auto-register via{' '}
            <code className="text-sky-300">POST /api/devices/heartbeat</code>, or you can add one
            manually by LAN IP here.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <input
              type="text"
              required
              value={deviceId}
              onChange={(e) => setDeviceId(e.target.value)}
              placeholder="Device ID (esp32-cam-01)"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
            />
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Camera Name"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
            />
          </div>
          <input
            type="text"
            required
            value={ipAddress}
            onChange={(e) => setIpAddress(e.target.value)}
            placeholder="LAN IP Address (e.g. 192.168.1.120)"
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
          />
          <button
            type="submit"
            disabled={adding}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" /> Add Physical Camera
          </button>
        </form>

        <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
          <div className="flex items-center gap-2">
            <Cloud className="h-4 w-4 text-sky-400" />
            <h3 className="text-sm font-semibold text-white">
              PlatformIO &amp; AWS Cloud Configuration
            </h3>
          </div>
          <div className="space-y-2 text-xs text-slate-300">
            <p>
              <strong>Active Backend Mode:</strong> DB{' '}
              <code className="text-sky-300">{health?.databaseProvider || 'sqlite'}</code> • Storage{' '}
              <code className="text-emerald-300">
                {health?.storage?.label || health?.storage?.driver || 'local'}
              </code>
            </p>
            <p className="text-slate-400">
              1. Edit <code>firmware/include/config.h</code> with your Wi-Fi SSID/password and PC IP.
            </p>
            <p className="text-slate-400">
              2. To flash in VS Code PlatformIO (connect <strong>GPIO 0 → GND</strong> during boot
              if not using ESP32-CAM-MB):
            </p>
            <pre className="overflow-x-auto rounded-lg border border-slate-800 bg-slate-950 p-2.5 text-[11px] text-sky-300">
{`cd firmware
pio run -t upload
pio device monitor -b 115200`}
            </pre>
            <p className="text-slate-400">
              3. <strong>Free Persistent Cloud Storage (no card needed):</strong>
            </p>
            <ul className="list-disc space-y-1 pl-4 text-slate-400">
              <li>
                <strong>Cloudinary CDN:</strong> Set <code>STORAGE_DRIVER=cloudinary</code>,{' '}
                <code>CLOUDINARY_CLOUD_NAME</code>, <code>CLOUDINARY_API_KEY</code>, and{' '}
                <code>CLOUDINARY_API_SECRET</code> on Render.
              </li>
              <li>
                <strong>Supabase (DB + Storage):</strong> Point <code>DATABASE_URL</code> to
                Supabase Postgres, run <code>infra/supabase-setup.sql</code>, and set{' '}
                <code>STORAGE_DRIVER=supabase</code>, <code>SUPABASE_URL</code>,{' '}
                <code>SUPABASE_SERVICE_ROLE_KEY</code>, <code>SUPABASE_STORAGE_BUCKET</code>.
              </li>
              <li>
                <strong>Cloudflare R2 / AWS S3:</strong> Also supported via{' '}
                <code>STORAGE_DRIVER=r2</code> or <code>STORAGE_DRIVER=s3</code>.
              </li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
