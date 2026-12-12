import { useState } from 'react';
import { Bell, CheckCircle2, Plus, Send, Trash2, Webhook, XCircle } from 'lucide-react';
import { API_BASE } from '../lib/api.js';

const AVAILABLE_EVENTS = [
  '*',
  'motion.detected',
  'recording.started',
  'recording.completed',
  'snapshot.captured',
  'camera.online',
  'camera.offline',
];

export function WebhooksPanel({
  webhooks,
  deliveries,
  events,
  onCreateWebhook,
  onToggleWebhook,
  onDeleteWebhook,
  onTestWebhook,
}) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [secret, setSecret] = useState('');
  const [selectedEvents, setSelectedEvents] = useState(['*']);
  const [submitting, setSubmitting] = useState(false);

  const toggleEvent = (ev) => {
    if (ev === '*') {
      setSelectedEvents(['*']);
      return;
    }
    setSelectedEvents((prev) => {
      const withoutStar = prev.filter((item) => item !== '*');
      if (withoutStar.includes(ev)) {
        const next = withoutStar.filter((item) => item !== ev);
        return next.length === 0 ? ['*'] : next;
      }
      return [...withoutStar, ev];
    });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!name.trim() || !url.trim()) return;
    setSubmitting(true);
    try {
      await onCreateWebhook({
        name: name.trim(),
        url: url.trim(),
        secret: secret.trim() || undefined,
        events: selectedEvents,
      });
      setName('');
      setUrl('');
      setSecret('');
      setSelectedEvents(['*']);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Create Outbound Webhook */}
      <div className="grid gap-6 lg:grid-cols-2">
        <form
          onSubmit={handleSubmit}
          className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/70 p-5"
        >
          <div className="flex items-center gap-2">
            <Webhook className="h-4 w-4 text-sky-400" />
            <h3 className="text-sm font-semibold text-white">Add Outbound Webhook</h3>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <input
              type="text"
              required
              placeholder="Webhook Name (e.g. Discord / AWS Lambda)"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder-slate-500"
            />
            <input
              type="url"
              required
              placeholder="https://your-endpoint.example/webhook"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder-slate-500"
            />
          </div>

          <input
            type="text"
            placeholder="HMAC Signing Secret (leave blank to auto-generate)"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder-slate-500"
          />

          <div className="flex flex-wrap gap-1.5">
            {AVAILABLE_EVENTS.map((ev) => {
              const active = selectedEvents.includes(ev);
              return (
                <button
                  type="button"
                  key={ev}
                  onClick={() => toggleEvent(ev)}
                  className={`rounded-md border px-2 py-1 text-[11px] font-medium transition ${
                    active
                      ? 'border-sky-500/50 bg-sky-500/20 text-sky-200'
                      : 'border-slate-700 bg-slate-950 text-slate-400 hover:bg-slate-800'
                  }`}
                >
                  {ev}
                </button>
              );
            })}
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            Save Webhook Endpoint
          </button>
        </form>

        {/* Inbound Webhook API Reference */}
        <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
          <div className="flex items-center gap-2">
            <Bell className="h-4 w-4 text-amber-400" />
            <h3 className="text-sm font-semibold text-white">Inbound Control Webhook</h3>
          </div>
          <p className="text-xs text-slate-400">
            External services (AWS EventBridge, Home Assistant, n8n) can remotely trigger recording
            or snapshots by calling <code className="text-sky-300">POST /api/webhooks/inbound</code>{' '}
            with <code className="text-sky-300">X-Webhook-Secret</code> or{' '}
            <code className="text-sky-300">X-ESP32Cam-Signature</code>:
          </p>
          <pre className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950 p-3 text-[11px] text-emerald-300">
{`curl -X POST ${API_BASE || 'http://localhost:4000'}/api/webhooks/inbound \\
  -H "Content-Type: application/json" \\
  -H "X-Webhook-Secret: dev-inbound-secret" \\
  -d '{"action":"start_recording","durationSec":20}'`}
          </pre>
          <p className="text-[11px] text-slate-400">
            Supported actions: <code>start_recording</code>, <code>stop_recording</code>,{' '}
            <code>capture_snapshot</code>, <code>set_flash</code>.
          </p>
        </div>
      </div>

      {/* Configured Outbound Endpoints */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
        <h3 className="mb-3 text-sm font-semibold text-white">
          Configured Webhook Endpoints ({webhooks.length})
        </h3>
        <div className="space-y-2.5">
          {webhooks.map((wh) => (
            <div
              key={wh.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs"
            >
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-white">{wh.name}</span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      wh.enabled
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {wh.enabled ? 'ENABLED' : 'DISABLED'}
                  </span>
                </div>
                <div className="font-mono text-[11px] text-slate-400">{wh.url}</div>
                <div className="text-[11px] text-slate-500">
                  Events: {(wh.events || ['*']).join(', ')} • Secret:{' '}
                  <code className="text-slate-300">{wh.secret.slice(0, 8)}...</code>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onTestWebhook(wh.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-sky-500/30 bg-sky-500/15 px-2.5 py-1.5 font-medium text-sky-300 hover:bg-sky-500/25"
                >
                  <Send className="h-3 w-3" /> Send Test
                </button>
                <button
                  type="button"
                  onClick={() => onToggleWebhook(wh)}
                  className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-slate-200 hover:bg-slate-700"
                >
                  {wh.enabled ? 'Disable' : 'Enable'}
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteWebhook(wh.id)}
                  className="rounded-lg border border-slate-700 bg-slate-800 p-1.5 text-rose-400 hover:bg-rose-500/20"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Delivery Logs + Camera Events */}
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
          <h3 className="mb-3 text-sm font-semibold text-white">
            Webhook Delivery Logs ({deliveries.length})
          </h3>
          <div className="max-h-72 space-y-2 overflow-y-auto pr-1 text-xs">
            {deliveries.length === 0 ? (
              <p className="text-slate-400">No webhook deliveries yet. Click "Send Test" above.</p>
            ) : (
              deliveries.map((d) => (
                <div
                  key={d.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2"
                >
                  <div className="flex items-center gap-2">
                    {d.success ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                    ) : (
                      <XCircle className="h-4 w-4 shrink-0 text-rose-400" />
                    )}
                    <div>
                      <div className="font-medium text-slate-200">
                        {d.eventType} → {d.webhook?.name || 'Webhook'}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {new Date(d.createdAt).toLocaleTimeString()} • {d.attempts} attempt(s)
                        {d.latencyMs != null ? ` • ${d.latencyMs}ms` : ''}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`rounded px-2 py-0.5 font-mono text-[11px] ${
                      d.success
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-rose-500/15 text-rose-300'
                    }`}
                  >
                    {d.statusCode || 'ERR'}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
          <h3 className="mb-3 text-sm font-semibold text-white">
            Camera Event Feed ({events.length})
          </h3>
          <div className="max-h-72 space-y-2 overflow-y-auto pr-1 text-xs">
            {events.length === 0 ? (
              <p className="text-slate-400">No camera events recorded yet.</p>
            ) : (
              events.map((ev) => (
                <div
                  key={ev.id}
                  className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-sky-300">{ev.type}</span>
                    <span className="text-[11px] text-slate-400">
                      {new Date(ev.createdAt).toLocaleTimeString()}
                    </span>
                  </div>
                  <div className="mt-1 truncate font-mono text-[11px] text-slate-400">
                    {ev.payloadJson}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
