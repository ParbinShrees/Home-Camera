import { useState } from 'react';
import { Camera, Download, Trash2, X } from 'lucide-react';
import { apiUrl, formatBytes } from '../lib/api.js';

export function SnapshotsPanel({ snapshots, onDeleteSnapshot }) {
  const [preview, setPreview] = useState(null);

  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
      <div className="mb-4 flex items-center gap-2">
        <Camera className="h-4 w-4 text-sky-400" />
        <h3 className="text-sm font-semibold text-white">Snapshots ({snapshots.length})</h3>
      </div>

      {snapshots.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-800 py-10 text-center text-xs text-slate-400">
          No snapshots captured yet.
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {snapshots.map((snap) => (
            <div
              key={snap.id}
              className="overflow-hidden rounded-xl border border-slate-800 bg-slate-950/70"
            >
              <button
                type="button"
                onClick={() => setPreview(snap)}
                className="block aspect-video w-full bg-black"
              >
                <img
                  src={apiUrl(`/api/snapshots/${snap.id}/image`)}
                  alt="Snapshot"
                  loading="lazy"
                  decoding="async"
                  className="h-full w-full object-cover transition hover:opacity-90"
                />
              </button>
              <div className="flex items-center justify-between gap-2 p-2.5 text-[11px]">
                <div>
                  <div className="text-slate-200">{new Date(snap.createdAt).toLocaleTimeString()}</div>
                  <div className="text-slate-400">
                    {snap.triggerType} • {formatBytes(snap.sizeBytes)}
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <a
                    href={apiUrl(`/api/snapshots/${snap.id}/image?download=1`)}
                    className="rounded border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700"
                    title="Download"
                  >
                    <Download className="h-3 w-3" />
                  </a>
                  <button
                    type="button"
                    onClick={() => onDeleteSnapshot(snap.id)}
                    className="rounded border border-slate-700 bg-slate-800 p-1.5 text-rose-400 hover:bg-rose-500/20"
                    title="Delete"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {preview && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          onClick={() => setPreview(null)}
        >
          <div
            className="relative max-w-4xl overflow-hidden rounded-2xl border border-slate-700 bg-slate-900"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setPreview(null)}
              className="absolute top-3 right-3 rounded-full bg-black/70 p-1.5 text-white hover:bg-black"
            >
              <X className="h-4 w-4" />
            </button>
            <img
              src={apiUrl(`/api/snapshots/${preview.id}/image`)}
              alt="Snapshot preview"
              className="max-h-[80vh] w-auto object-contain"
            />
          </div>
        </div>
      )}
    </div>
  );
}
