#pragma once

// Keep personal Wi-Fi and LAN settings in the ignored config.local.h file.
#if __has_include("config.local.h")
#include "config.local.h"
#endif

// ============================================================================
// ESP32-CAM AI-Thinker Configuration
// Edit your Wi-Fi credentials and Node.js backend IP before flashing.
// ============================================================================

#ifndef WIFI_SSID
#define WIFI_SSID "YOUR_WIFI_SSID"
#endif
#ifndef WIFI_PASSWORD
#define WIFI_PASSWORD "YOUR_WIFI_PASSWORD"
#endif

// Node.js backend server reachable from your ESP32-CAM on the same LAN
#ifndef BACKEND_URL
#define BACKEND_URL "http://192.168.1.100:4000"
#endif

// Unique device identity & optional shared key (must match backend DEVICE_API_KEY)
#define DEVICE_ID "esp32-cam-01"
#define DEVICE_NAME "ESP32-CAM Main"
#define DEVICE_API_KEY "dev-esp32-secret-key"
#define REQUIRE_API_KEY false

// Telemetry & motion detection timing
#define HEARTBEAT_INTERVAL_MS 15000
#define MOTION_COOLDOWN_MS 10000
#define MOTION_DEFAULT_THRESHOLD 22  // % JPEG size delta over moving average

// AI-Thinker ESP32-CAM OV2640 Pinout
#define PWDN_GPIO_NUM 32
#define RESET_GPIO_NUM -1
#define XCLK_GPIO_NUM 0
#define SIOD_GPIO_NUM 26
#define SIOC_GPIO_NUM 27

#define Y9_GPIO_NUM 35
#define Y8_GPIO_NUM 34
#define Y7_GPIO_NUM 39
#define Y6_GPIO_NUM 36
#define Y5_GPIO_NUM 21
#define Y4_GPIO_NUM 19
#define Y3_GPIO_NUM 18
#define Y2_GPIO_NUM 5
#define VSYNC_GPIO_NUM 25
#define HREF_GPIO_NUM 23
#define PCLK_GPIO_NUM 22

// Onboard Flash LED (high-power white LED on GPIO 4) & Red Status LED (GPIO 33)
#define FLASH_LED_PIN 4
#define FLASH_LEDC_CHANNEL 4
#define STATUS_LED_PIN 33
