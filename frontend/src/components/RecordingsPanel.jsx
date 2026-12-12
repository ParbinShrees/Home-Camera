import { Cloud, Download, Film, HardDrive, Play, Trash2 } from 'lucide-react';
import { apiUrl, formatBytes, formatDuration } from '../lib/api.js';

export function RecordingsPanel({
  recordings,
  selectedRecordingId,
  onPlayRecording,
  onDeleteRecording,
}) {
  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Film className="h-4 w-4 text-rose-400" />
          <h3 className="text-sm font-semibold text-white">
            MP4 Recordings ({recordings.length})
          </h3>
        </div>
        <span className="text-xs text-slate-400">
          Click Play to watch in main viewport &amp; Return to Live anytime
        </span>
      </div>

      {recordings.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-800 py-10 text-center text-xs text-slate-400">
          No recordings yet. Click <span className="text-rose-300">Record MP4</span> or{' '}
          <span className="text-amber-300">Simulate Motion</span> above to create one.
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {recordings.map((rec) => {
            const isSelected = rec.id === selectedRecordingId;
            return (
              <div
                key={rec.id}
                className={`overflow-hidden rounded-xl border transition ${
                  isSelected
                    ? 'border-sky-500/60 bg-sky-500/10'
                    : 'border-slate-800 bg-slate-950/70'
                }`}
              >
                <div className="relative aspect-video bg-black">
                  {rec.thumbnailKey ? (
                    <img
                      src={apiUrl(`/api/recordings/${rec.id}/thumbnail`)}
                      alt="Recording thumbnail"
                      loading="lazy"
                      decoding="async"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center text-xs text-slate-500">
                      {rec.status === 'RECORDING' ? 'Recording in progress...' : 'No thumbnail'}
                    </div>
                  )}
                  <span className="absolute right-2 bottom-2 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[11px] text-white">
                    {rec.status === 'RECORDING' ? 'LIVE REC' : formatDuration(rec.durationSec)}
                  </span>
                </div>

                <div className="space-y-2 p-3">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-slate-200">
                      {new Date(rec.startedAt).toLocaleString()}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-300">
                      {['cloudinary', 'supabase', 'r2', 's3'].includes(rec.storageDriver) ? (
                        <Cloud className="h-3 w-3 text-sky-400" />
                      ) : (
                        <HardDrive className="h-3 w-3 text-emerald-400" />
                      )}
                      {rec.storageDriver === 'r2' ? 'R2' : rec.storageDriver}
                    </span>
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span>Trigger: {rec.triggerType}</span>
                    <span>{formatBytes(rec.sizeBytes)}</span>
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={rec.status !== 'COMPLETED'}
                      onClick={() => onPlayRecording(rec)}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-sky-500 disabled:opacity-40"
                    >
                      <Play className="h-3.5 w-3.5" />
                      Play
                    </button>
                    <a
                      href={apiUrl(`/api/recordings/${rec.id}/video?download=1`)}
                      className="inline-flex items-center justify-center rounded-lg border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700"
                      title="Download MP4"
                    >
                      <Download className="h-3.5 w-3.5" />
                    </a>
                    <button
                      type="button"
                      onClick={() => onDeleteRecording(rec.id)}
                      className="inline-flex items-center justify-center rounded-lg border border-slate-700 bg-slate-800 p-1.5 text-rose-400 hover:bg-rose-500/20"
                      title="Delete Recording"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
