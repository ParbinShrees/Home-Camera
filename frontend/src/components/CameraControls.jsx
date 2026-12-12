import { useEffect, useState } from 'react';
import { RefreshCw, Sliders } from 'lucide-react';

const FRAME_SIZES = [
  { val: 0, label: 'QQVGA (160x120)' },
  { val: 4, label: 'QVGA (320x240)' },
  { val: 5, label: 'CIF (400x296)' },
  { val: 6, label: 'HVGA (480x320)' },
  { val: 7, label: 'VGA (640x480)' },
  { val: 8, label: 'SVGA (800x600)' },
  { val: 9, label: 'XGA (1024x768)' },
  { val: 10, label: 'HD (1280x720)' },
  { val: 11, label: 'SXGA (1280x1024)' },
  { val: 12, label: 'UXGA (1600x1200)' },
];

export function CameraControls({ camera, onControl, onReboot }) {
  const [localSettings, setLocalSettings] = useState(camera?.settings || {});
  const [savingVar, setSavingVar] = useState(null);

  useEffect(() => {
    setLocalSettings(camera?.settings || {});
  }, [camera?.id, camera?.settingsJson]);

  if (!camera) return null;

  const updateControl = async (variable, val) => {
    setLocalSettings((prev) => ({ ...prev, [variable]: val }));
    setSavingVar(variable);
    try {
      await onControl(variable, val);
    } finally {
      setSavingVar(null);
    }
  };

  return (
    <div className="space-y-6 rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Sliders className="h-4 w-4 text-sky-400" />
          <h3 className="text-sm font-semibold text-white">OV2640 Hardware & Sensor Controls</h3>
          {savingVar && <span className="text-xs text-sky-400">Syncing {savingVar}...</span>}
        </div>
        <button
          type="button"
          onClick={onReboot}
          className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-300 transition hover:bg-rose-500/20"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Reboot ESP32-CAM
        </button>
      </div>

      <div className="grid gap-5 md:grid-cols-2">
        <div className="space-y-4 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">Resolution</label>
            <select
              value={localSettings.framesize ?? 8}
              onChange={(e) => updateControl('framesize', Number(e.target.value))}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
            >
              {FRAME_SIZES.map((fs) => (
                <option key={fs.val} value={fs.val}>
                  {fs.label}
                </option>
              ))}
            </select>
          </div>

          <SliderField
            label="JPEG Compression (lower = sharper)"
            min={4}
            max={63}
            value={localSettings.quality ?? 12}
            onChange={(v) => setLocalSettings((p) => ({ ...p, quality: v }))}
            onCommit={(v) => updateControl('quality', v)}
          />

          <SliderField
            label="Brightness"
            min={-2}
            max={2}
            value={localSettings.brightness ?? 0}
            onChange={(v) => setLocalSettings((p) => ({ ...p, brightness: v }))}
            onCommit={(v) => updateControl('brightness', v)}
          />

          <SliderField
            label="Contrast"
            min={-2}
            max={2}
            value={localSettings.contrast ?? 0}
            onChange={(v) => setLocalSettings((p) => ({ ...p, contrast: v }))}
            onCommit={(v) => updateControl('contrast', v)}
          />

          <SliderField
            label="Saturation"
            min={-2}
            max={2}
            value={localSettings.saturation ?? 0}
            onChange={(v) => setLocalSettings((p) => ({ ...p, saturation: v }))}
            onCommit={(v) => updateControl('saturation', v)}
          />
        </div>

        <div className="space-y-4 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
          <SliderField
            label="Onboard Flash LED PWM (GPIO 4)"
            min={0}
            max={255}
            value={localSettings.flash ?? 0}
            onChange={(v) => setLocalSettings((p) => ({ ...p, flash: v }))}
            onCommit={(v) => updateControl('flash', v)}
          />

          <SliderField
            label="Motion Sensitivity Threshold (%)"
            min={5}
            max={80}
            value={localSettings.motion_threshold ?? 22}
            onChange={(v) => setLocalSettings((p) => ({ ...p, motion_threshold: v }))}
            onCommit={(v) => updateControl('motion_threshold', v)}
          />

          <div className="grid grid-cols-2 gap-3 pt-2">
            <ToggleCard
              label="H-Mirror"
              checked={Boolean(localSettings.hmirror)}
              onChange={(checked) => updateControl('hmirror', checked ? 1 : 0)}
            />
            <ToggleCard
              label="V-Flip"
              checked={Boolean(localSettings.vflip)}
              onChange={(checked) => updateControl('vflip', checked ? 1 : 0)}
            />
            <ToggleCard
              label="Auto White Balance"
              checked={Boolean(localSettings.awb ?? 1)}
              onChange={(checked) => updateControl('awb', checked ? 1 : 0)}
            />
            <ToggleCard
              label="Motion Detection"
              checked={Boolean(localSettings.motion_enabled ?? 1)}
              onChange={(checked) => updateControl('motion_enabled', checked ? 1 : 0)}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

function SliderField({ label, min, max, value, onChange, onCommit }) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-xs">
        <span className="text-slate-300">{label}</span>
        <span className="font-mono text-sky-400">{value}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        onMouseUp={(e) => onCommit(Number(e.target.value))}
        onTouchEnd={(e) => onCommit(Number(e.target.value))}
        className="h-1.5 w-full cursor-pointer accent-sky-400"
      />
    </div>
  );
}

function ToggleCard({ label, checked, onChange }) {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs font-medium transition ${
        checked
          ? 'border-sky-500/40 bg-sky-500/15 text-sky-200'
          : 'border-slate-800 bg-slate-900 text-slate-400 hover:bg-slate-800'
      }`}
    >
      <span>{label}</span>
      <span
        className={`h-2.5 w-2.5 rounded-full ${checked ? 'bg-sky-400' : 'bg-slate-600'}`}
      />
    </button>
  );
}
