-- ============================================================================
-- Supabase Setup SQL for ESP32-CAM Cloud NVR
-- Run this in Supabase SQL Editor after pushing Prisma schema (npm run db:push:aws)
-- Follows Supabase Postgres security best practices:
--   1. Enables Row Level Security (RLS) on all public tables so anon/public keys
--      cannot read or mutate tables directly via PostgREST while the Node.js
--      backend connects securely via Postgres / service_role.
--   2. Creates the private 'esp32-cam-media' Storage bucket for MP4 & JPEG files.
-- ============================================================================

alter table if exists public."Camera" enable row level security;
alter table if exists public."Recording" enable row level security;
alter table if exists public."Snapshot" enable row level security;
alter table if exists public."CameraEvent" enable row level security;
alter table if exists public."WebhookEndpoint" enable row level security;
alter table if exists public."WebhookDelivery" enable row level security;

-- Create private media bucket for MP4 recordings & JPEG snapshots
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'esp32-cam-media',
  'esp32-cam-media',
  false,
  104857600, -- 100 MB per object
  array['video/mp4', 'image/jpeg', 'image/png']
)
on conflict (id) do nothing;
