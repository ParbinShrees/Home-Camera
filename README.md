# ESP32-CAM Cloud NVR & Control Platform

Full-stack ESP32-CAM AI-Thinker platform with:
- **PlatformIO C++ Firmware (`firmware/`)**: Dual-port HTTP server (port 80 control/capture/health, port 81 MJPEG stream), OV2640 sensor tuning, PWM Flash LED, motion detection, and automatic heartbeat registration.
- **Node.js Backend (`backend/`)**: Express + Prisma (SQLite local / AWS RDS PostgreSQL production), AWS S3 storage (with local disk + HTTP 206 Range fallback), MJPEG stream multiplexer, rolling DVR backwards buffer ("see backwards" & "return to live"), `ffmpeg-static` H.264 MP4 recording, HMAC-SHA256 outbound/inbound webhooks, WebSocket live updates, and Windows COM/USB hardware scanner.
- **React Frontend (`frontend/`)**: Vite + Tailwind CSS v4 NVR dashboard with live stream player, interactive DVR backwards scrubber, MP4 recording playback with one-click **Return to Live**, hardware controls, snapshots, webhooks & event logs, and USB/PlatformIO setup guide.

---

## Project Layout

```text
esp32 cam/
├── firmware/                 # PlatformIO C++ project (AI-Thinker ESP32-CAM)
│   ├── platformio.ini
│   ├── include/config.h      # Wi-Fi, Backend URL, GPIO pinout
│   └── src/main.cpp
├── backend/                  # Node.js Express + Prisma + FFmpeg + AWS S3
│   ├── prisma/
│   │   ├── schema.prisma          # Local SQLite schema
│   │   └── schema.postgres.prisma # AWS RDS PostgreSQL schema
│   └── src/
├── frontend/                 # React + Vite + Tailwind CSS UI
│   └── src/
├── infra/aws-s3-policy.json  # IAM policy template for AWS S3
└── docker-compose.yml        # Optional local PostgreSQL + MinIO (S3)
```

---

## Quick Start (Local Development)

### 1. Start the Node.js Backend
```powershell
cd "c:\Users\Predator\Documents\esp32 cam\backend"
npm install
npx prisma generate
npx prisma db push
npm run dev
```
Backend runs at `http://localhost:4000`. It automatically seeds a **Virtual ESP32-CAM Simulator** and a **Local Webhook Test Sink** so you can test live streaming, DVR backwards scrubbing, MP4 recording, snapshots, and signed webhooks even before plugging in physical hardware.

### 2. Start the React Frontend
```powershell
cd "c:\Users\Predator\Documents\esp32 cam\frontend"
npm install
npm run dev
```
Open `http://localhost:5173` in your browser.

---

## Flashing the Physical ESP32-CAM (PlatformIO in VS Code)

1. Edit `firmware/include/config.h` before building. The checked-in values are placeholders, so the board cannot connect until you replace them:
   - Set `WIFI_SSID` and `WIFI_PASSWORD` to the 2.4 GHz Wi-Fi network the ESP32-CAM will use.
   - Set `BACKEND_URL` to the computer's LAN IP (e.g. `http://192.168.1.100:4000`), not `localhost` and not a public cloud URL.
   - Keep the computer and ESP32-CAM on a network where they can reach each other. The backend pulls the MJPEG stream from the camera's private IP, so a backend hosted on Render/Vercel cannot reach a camera behind your home router without a network tunnel or VPN.
2. Connect your ESP32-CAM:
   - **ESP32-CAM-MB USB shield**: Plug directly via USB.
   - **FTDI / CP2102 / CH340 USB-to-TTL**: Wire `5V -> 5V`, `GND -> GND`, `TX -> U0R`, `RX -> U0T`, and jumper **`GPIO 0 -> GND`** while booting into flash mode (remove jumper after flashing and press `RST`).
3. Build & Upload:
```powershell
cd "c:\Users\Predator\Documents\esp32 cam\firmware"
& "$env:USERPROFILE\.platformio\penv\Scripts\pio.exe" run -t upload
& "$env:USERPROFILE\.platformio\penv\Scripts\pio.exe" device monitor -b 115200
```
Once booted on Wi-Fi, the ESP32-CAM sends heartbeats to `/api/devices/heartbeat` and appears online automatically in the React dashboard. Open `http://CAMERA_IP/health` from a device on the same LAN to confirm the board joined Wi-Fi. The stream is at `http://CAMERA_IP:81/stream`.

---

## Hosting in Production (Render Backend + Vercel Frontend)

### 1. Deploy Backend on Render (`render.yaml`)
1. Go to [Render Dashboard](https://dashboard.render.com/) → **New** → **Blueprint** and connect `ParbinShrees/Home-Camera`.
2. Render automatically reads `render.yaml`, provisions a managed PostgreSQL database (`home-camera-db`), builds `backend/` with `npm install && npm run build:render`, and starts it with `npm run start:render`.
   - Or if creating a Web Service manually:
     - **Root Directory**: `backend`
     - **Build Command**: `npm install && npm run build:render`
     - **Start Command**: `npm run start:render`
     - **Health Check Path**: `/api/system/health`
3. Note your Render service URL (for example `https://home-camera-backend.onrender.com`).
4. *(Recommended for persistent MP4/JPEG storage across Render restarts)*: set `STORAGE_DRIVER=s3` plus `AWS_REGION`, `AWS_S3_BUCKET`, `AWS_ACCESS_KEY_ID`, and `AWS_SECRET_ACCESS_KEY` in Render Environment Variables.

### 2. Deploy Frontend on Vercel (`vercel.json`)
1. Go to [Vercel Dashboard](https://vercel.com/new) and import `ParbinShrees/Home-Camera`.
   - Works with **Root Directory** left as `/` (uses root `vercel.json`) or set to `frontend` (uses `frontend/vercel.json`).
2. Add the Environment Variable in Vercel:
   - `VITE_API_BASE_URL` = `https://your-render-service.onrender.com` (no trailing slash).
3. Deploy! Once Vercel gives you your frontend URL (e.g. `https://home-camera.vercel.app`), update `CORS_ORIGIN` on Render from `*` to your Vercel URL.

### 3. Stream Local ESP32-CAM to Render & Vercel (`bridge:cloud`)
Because Render cannot directly reach a private home LAN IP like `192.168.1.83`, run the included outbound WebSocket bridge on your PC on the same Wi-Fi:
```powershell
cd "c:\Users\Predator\Documents\esp32 cam\backend"
$env:CAMERA_IP="192.168.1.83"
$env:CLOUD_URL="https://home-camera-backend.onrender.com"
npm run bridge:cloud
```
Your physical ESP32-CAM will immediately appear **ONLINE** on Render and stream live video, backwards DVR, MP4 recordings, snapshots, and Flash/sensor controls to your Vercel URL.

---

## Free Cloud Storage & Database: Supabase + Cloudinary (No Credit Card Required)

### Option A: Cloudinary (Free Global CDN for MP4 Recordings & Snapshots)
In **Render → `home-camera-backend` → Environment**, set:
```env
STORAGE_DRIVER=cloudinary
CLOUDINARY_CLOUD_NAME=your_cloud_name
CLOUDINARY_API_KEY=your_api_key
CLOUDINARY_API_SECRET=your_api_secret
CLOUDINARY_FOLDER=esp32-cam
```
Recordings and snapshots upload to Cloudinary and stream straight from Cloudinary's CDN with instant seeking.

### Option B: Supabase (PostgreSQL Database + 1 GB Free Storage)
1. Set `DATABASE_URL` in Render to your Supabase PostgreSQL pooler connection string, then run `infra/supabase-setup.sql` in the Supabase SQL Editor (enables RLS on public tables and creates the private `esp32-cam-media` bucket).
2. In Render Environment, set:
```env
STORAGE_DRIVER=supabase
SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your_service_role_key
SUPABASE_STORAGE_BUCKET=esp32-cam-media
```

---

## Free Cloud Storage with Cloudflare R2 (10 GB Free, $0 Egress)

Render's free filesystem is ephemeral (files reset on redeploy). To persist all MP4 recordings and snapshots for free on Cloudflare R2:
1. In Cloudflare Dashboard → **R2 Object Storage**, create a bucket (e.g. `esp32-cam-media`) and an **R2 API Token** with **Object Read & Write** permissions.
2. In your **Render** Web Service → **Environment**, set:
```env
STORAGE_DRIVER=r2
R2_ACCOUNT_ID=your_cloudflare_account_id
R2_BUCKET=esp32-cam-media
R2_ACCESS_KEY_ID=your_r2_access_key_id
R2_SECRET_ACCESS_KEY=your_r2_secret_access_key
```
3. Save & redeploy on Render — recordings and snapshots will automatically upload to R2 and stream via presigned URLs.

---

## Switching to AWS S3 & AWS RDS PostgreSQL

1. Create an S3 bucket and attach `infra/aws-s3-policy.json` to your IAM user/role.
2. Update `backend/.env`:
```env
DATABASE_URL="postgresql://USER:PASSWORD@your-rds-endpoint.rds.amazonaws.com:5432/esp32cam?sslmode=require"
STORAGE_DRIVER=s3
AWS_REGION=us-east-1
AWS_S3_BUCKET=your-esp32-cam-bucket
AWS_ACCESS_KEY_ID=AKIA...
AWS_SECRET_ACCESS_KEY=...
```
3. Push the PostgreSQL schema:
```powershell
cd "c:\Users\Predator\Documents\esp32 cam\backend"
npm run db:push:aws
```
(Or run `docker compose up -d` in the root folder to test against local PostgreSQL + MinIO S3 parity.)

---

## Webhook Security (HMAC-SHA256)

Every outbound webhook request includes:
- `X-ESP32Cam-Event`: Event name (e.g. `motion.detected`, `recording.completed`)
- `X-ESP32Cam-Delivery`: Unique delivery UUID
- `X-ESP32Cam-Timestamp`: ISO-8601 timestamp
- `X-ESP32Cam-Signature`: `sha256=<hmac_hex>` computed over the raw JSON request body using the endpoint's secret.
