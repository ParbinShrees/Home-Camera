#include <Arduino.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include "esp_camera.h"
#include "esp_http_server.h"
#include "esp_timer.h"
#include "soc/rtc_cntl_reg.h"
#include "soc/soc.h"
#include "config.h"

namespace {

constexpr const char *STREAM_CONTENT_TYPE =
    "multipart/x-mixed-replace;boundary=123456789000000000000987654321";
constexpr const char *STREAM_BOUNDARY =
    "\r\n--123456789000000000000987654321\r\n";
constexpr const char *STREAM_PART =
    "Content-Type: image/jpeg\r\nContent-Length: %u\r\nX-Timestamp: %llu\r\n\r\n";

httpd_handle_t g_controlHttpd = nullptr;
httpd_handle_t g_streamHttpd = nullptr;

uint8_t g_flashIntensity = 0;
bool g_motionEnabled = true;
int g_motionThreshold = MOTION_DEFAULT_THRESHOLD;

volatile bool g_motionPending = false;
volatile uint32_t g_motionDeltaPct = 0;
volatile uint32_t g_motionFrameBytes = 0;
volatile bool g_rebootPending = false;

unsigned long g_lastHeartbeatMs = 0;
unsigned long g_lastMotionAlertMs = 0;
unsigned long g_lastWifiAttemptMs = 0;

void initFlashLed() {
#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcAttach(FLASH_LED_PIN, 5000, 8);
  ledcWrite(FLASH_LED_PIN, 0);
#else
  ledcSetup(FLASH_LEDC_CHANNEL, 5000, 8);
  ledcAttachPin(FLASH_LED_PIN, FLASH_LEDC_CHANNEL);
  ledcWrite(FLASH_LEDC_CHANNEL, 0);
#endif
}

void setFlashLed(uint8_t intensity) {
  g_flashIntensity = intensity;
#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcWrite(FLASH_LED_PIN, intensity);
#else
  ledcWrite(FLASH_LEDC_CHANNEL, intensity);
#endif
}

void setCorsHeaders(httpd_req_t *req) {
  httpd_resp_set_hdr(req, "Access-Control-Allow-Origin", "*");
  httpd_resp_set_hdr(req, "Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  httpd_resp_set_hdr(req, "Access-Control-Allow-Headers", "Content-Type, X-Device-Key");
}

bool authorizeRequest(httpd_req_t *req) {
  if (!REQUIRE_API_KEY) return true;
  char keyBuf[96] = {0};
  if (httpd_req_get_hdr_value_str(req, "X-Device-Key", keyBuf, sizeof(keyBuf)) == ESP_OK) {
    return strcmp(keyBuf, DEVICE_API_KEY) == 0;
  }
  return false;
}

esp_err_t sendJson(httpd_req_t *req, JsonDocument &doc, const char *status = "200 OK") {
  setCorsHeaders(req);
  httpd_resp_set_status(req, status);
  httpd_resp_set_type(req, "application/json");
  String payload;
  serializeJson(doc, payload);
  return httpd_resp_send(req, payload.c_str(), payload.length());
}

esp_err_t optionsHandler(httpd_req_t *req) {
  setCorsHeaders(req);
  httpd_resp_set_status(req, "204 No Content");
  return httpd_resp_send(req, nullptr, 0);
}

void populateSensorJson(JsonDocument &doc) {
  sensor_t *s = esp_camera_sensor_get();
  if (s != nullptr) {
    doc["framesize"] = s->status.framesize;
    doc["quality"] = s->status.quality;
    doc["brightness"] = s->status.brightness;
    doc["contrast"] = s->status.contrast;
    doc["saturation"] = s->status.saturation;
    doc["hmirror"] = s->status.hmirror;
    doc["vflip"] = s->status.vflip;
    doc["awb"] = s->status.awb;
    doc["aec"] = s->status.aec;
  }
  doc["flash"] = g_flashIntensity;
  doc["motion_enabled"] = g_motionEnabled ? 1 : 0;
  doc["motion_threshold"] = g_motionThreshold;
}

esp_err_t healthHandler(httpd_req_t *req) {
  JsonDocument doc;
  doc["ok"] = true;
  doc["deviceId"] = DEVICE_ID;
  doc["name"] = DEVICE_NAME;
  doc["ip"] = WiFi.localIP().toString();
  doc["rssi"] = WiFi.RSSI();
  doc["freeHeap"] = ESP.getFreeHeap();
  doc["psram"] = psramFound();
  doc["uptimeMs"] = millis();
  doc["flashIntensity"] = g_flashIntensity;
  doc["motionEnabled"] = g_motionEnabled;
  doc["motionThreshold"] = g_motionThreshold;
  return sendJson(req, doc);
}

esp_err_t statusHandler(httpd_req_t *req) {
  if (!authorizeRequest(req)) {
    JsonDocument err;
    err["error"] = "Unauthorized";
    return sendJson(req, err, "401 Unauthorized");
  }
  JsonDocument doc;
  populateSensorJson(doc);
  return sendJson(req, doc);
}

esp_err_t captureHandler(httpd_req_t *req) {
  if (!authorizeRequest(req)) {
    JsonDocument err;
    err["error"] = "Unauthorized";
    return sendJson(req, err, "401 Unauthorized");
  }
  camera_fb_t *fb = esp_camera_fb_get();
  if (!fb) {
    httpd_resp_send_500(req);
    return ESP_FAIL;
  }
  setCorsHeaders(req);
  httpd_resp_set_type(req, "image/jpeg");
  httpd_resp_set_hdr(req, "Content-Disposition", "inline; filename=capture.jpg");
  esp_err_t res = httpd_resp_send(req, reinterpret_cast<const char *>(fb->buf), fb->len);
  esp_camera_fb_return(fb);
  return res;
}

esp_err_t controlHandler(httpd_req_t *req) {
  if (!authorizeRequest(req)) {
    JsonDocument err;
    err["error"] = "Unauthorized";
    return sendJson(req, err, "401 Unauthorized");
  }

  char query[160] = {0};
  char variable[32] = {0};
  char valStr[32] = {0};
  if (httpd_req_get_url_query_str(req, query, sizeof(query)) != ESP_OK ||
      httpd_query_key_value(query, "var", variable, sizeof(variable)) != ESP_OK ||
      httpd_query_key_value(query, "val", valStr, sizeof(valStr)) != ESP_OK) {
    JsonDocument err;
    err["error"] = "Missing var or val query parameter";
    return sendJson(req, err, "400 Bad Request");
  }

  int val = atoi(valStr);
  sensor_t *s = esp_camera_sensor_get();
  int rc = 0;

  if (strcmp(variable, "framesize") == 0 && s) {
    rc = s->set_framesize(s, static_cast<framesize_t>(val));
  } else if (strcmp(variable, "quality") == 0 && s) {
    rc = s->set_quality(s, constrain(val, 4, 63));
  } else if (strcmp(variable, "brightness") == 0 && s) {
    rc = s->set_brightness(s, constrain(val, -2, 2));
  } else if (strcmp(variable, "contrast") == 0 && s) {
    rc = s->set_contrast(s, constrain(val, -2, 2));
  } else if (strcmp(variable, "saturation") == 0 && s) {
    rc = s->set_saturation(s, constrain(val, -2, 2));
  } else if (strcmp(variable, "hmirror") == 0 && s) {
    rc = s->set_hmirror(s, val ? 1 : 0);
  } else if (strcmp(variable, "vflip") == 0 && s) {
    rc = s->set_vflip(s, val ? 1 : 0);
  } else if (strcmp(variable, "awb") == 0 && s) {
    rc = s->set_whitebal(s, val ? 1 : 0);
  } else if (strcmp(variable, "aec") == 0 && s) {
    rc = s->set_exposure_ctrl(s, val ? 1 : 0);
  } else if (strcmp(variable, "flash") == 0) {
    setFlashLed(static_cast<uint8_t>(constrain(val, 0, 255)));
  } else if (strcmp(variable, "motion_enabled") == 0) {
    g_motionEnabled = (val != 0);
  } else if (strcmp(variable, "motion_threshold") == 0) {
    g_motionThreshold = constrain(val, 5, 80);
  } else {
    JsonDocument err;
    err["error"] = "Unsupported control variable";
    err["var"] = variable;
    return sendJson(req, err, "400 Bad Request");
  }

  if (rc != 0) {
    JsonDocument err;
    err["error"] = "Sensor rejected setting";
    return sendJson(req, err, "500 Internal Server Error");
  }

  JsonDocument doc;
  doc["ok"] = true;
  doc["var"] = variable;
  doc["val"] = val;
  JsonObject settings = doc["settings"].to<JsonObject>();
  JsonDocument statusDoc;
  populateSensorJson(statusDoc);
  for (JsonPair kv : statusDoc.as<JsonObject>()) {
    settings[kv.key()] = kv.value();
  }
  return sendJson(req, doc);
}

esp_err_t rebootHandler(httpd_req_t *req) {
  if (!authorizeRequest(req)) {
    JsonDocument err;
    err["error"] = "Unauthorized";
    return sendJson(req, err, "401 Unauthorized");
  }
  JsonDocument doc;
  doc["ok"] = true;
  doc["rebooting"] = true;
  esp_err_t res = sendJson(req, doc);
  g_rebootPending = true;
  return res;
}

esp_err_t streamHandler(httpd_req_t *req) {
  setCorsHeaders(req);
  esp_err_t res = httpd_resp_set_type(req, STREAM_CONTENT_TYPE);
  if (res != ESP_OK) return res;
  httpd_resp_set_hdr(req, "X-Framerate", "15");

  char partBuf[128];
  float emaBytes = 0.0f;
  uint32_t frameCounter = 0;

  while (true) {
    camera_fb_t *fb = esp_camera_fb_get();
    if (!fb) {
      Serial.println("[STREAM] Camera capture failed");
      res = ESP_FAIL;
      break;
    }

    // Lightweight JPEG frame-size delta motion detector
    if (g_motionEnabled) {
      frameCounter++;
      if (emaBytes <= 1.0f) {
        emaBytes = static_cast<float>(fb->len);
      } else {
        float diff = fabsf(static_cast<float>(fb->len) - emaBytes);
        float deltaPct = (diff / emaBytes) * 100.0f;
        emaBytes = (emaBytes * 0.90f) + (static_cast<float>(fb->len) * 0.10f);

        unsigned long nowMs = millis();
        if (frameCounter > 15 && deltaPct >= static_cast<float>(g_motionThreshold) &&
            (nowMs - g_lastMotionAlertMs) >= MOTION_COOLDOWN_MS) {
          g_lastMotionAlertMs = nowMs;
          g_motionDeltaPct = static_cast<uint32_t>(deltaPct);
          g_motionFrameBytes = fb->len;
          g_motionPending = true;
        }
      }
    }

    size_t hlen = snprintf(partBuf, sizeof(partBuf), STREAM_PART, fb->len,
                           static_cast<unsigned long long>(esp_timer_get_time() / 1000ULL));

    res = httpd_resp_send_chunk(req, STREAM_BOUNDARY, strlen(STREAM_BOUNDARY));
    if (res == ESP_OK) {
      res = httpd_resp_send_chunk(req, partBuf, hlen);
    }
    if (res == ESP_OK) {
      res = httpd_resp_send_chunk(req, reinterpret_cast<const char *>(fb->buf), fb->len);
    }

    esp_camera_fb_return(fb);
    if (res != ESP_OK) {
      break;
    }
  }
  return res;
}

bool initCamera() {
  camera_config_t config;
  config.ledc_channel = LEDC_CHANNEL_0;
  config.ledc_timer = LEDC_TIMER_0;
  config.pin_d0 = Y2_GPIO_NUM;
  config.pin_d1 = Y3_GPIO_NUM;
  config.pin_d2 = Y4_GPIO_NUM;
  config.pin_d3 = Y5_GPIO_NUM;
  config.pin_d4 = Y6_GPIO_NUM;
  config.pin_d5 = Y7_GPIO_NUM;
  config.pin_d6 = Y8_GPIO_NUM;
  config.pin_d7 = Y9_GPIO_NUM;
  config.pin_xclk = XCLK_GPIO_NUM;
  config.pin_pclk = PCLK_GPIO_NUM;
  config.pin_vsync = VSYNC_GPIO_NUM;
  config.pin_href = HREF_GPIO_NUM;
  config.pin_sccb_sda = SIOD_GPIO_NUM;
  config.pin_sccb_scl = SIOC_GPIO_NUM;
  config.pin_pwdn = PWDN_GPIO_NUM;
  config.pin_reset = RESET_GPIO_NUM;
  config.xclk_freq_hz = 20000000;
  config.pixel_format = PIXFORMAT_JPEG;
  config.grab_mode = CAMERA_GRAB_LATEST;

  if (psramFound()) {
    config.frame_size = FRAMESIZE_SVGA;
    config.jpeg_quality = 12;
    config.fb_count = 2;
    config.fb_location = CAMERA_FB_IN_PSRAM;
  } else {
    config.frame_size = FRAMESIZE_VGA;
    config.jpeg_quality = 14;
    config.fb_count = 1;
    config.fb_location = CAMERA_FB_IN_DRAM;
  }

  esp_err_t err = esp_camera_init(&config);
  if (err != ESP_OK) {
    Serial.printf("[CAM] esp_camera_init failed: 0x%x\n", err);
    return false;
  }

  sensor_t *s = esp_camera_sensor_get();
  if (s != nullptr) {
    s->set_brightness(s, 0);
    s->set_contrast(s, 0);
    s->set_saturation(s, 0);
    s->set_whitebal(s, 1);
    s->set_exposure_ctrl(s, 1);
  }
  return true;
}

void startHttpServers() {
  httpd_config_t controlCfg = HTTPD_DEFAULT_CONFIG();
  controlCfg.server_port = 80;
  controlCfg.ctrl_port = 32768;
  controlCfg.max_uri_handlers = 12;

  if (httpd_start(&g_controlHttpd, &controlCfg) == ESP_OK) {
    const httpd_uri_t routes[] = {
        {"/health", HTTP_GET, healthHandler, nullptr},
        {"/status", HTTP_GET, statusHandler, nullptr},
        {"/capture", HTTP_GET, captureHandler, nullptr},
        {"/control", HTTP_GET, controlHandler, nullptr},
        {"/reboot", HTTP_POST, rebootHandler, nullptr},
        {"/control", HTTP_OPTIONS, optionsHandler, nullptr},
        {"/reboot", HTTP_OPTIONS, optionsHandler, nullptr},
    };
    for (const auto &r : routes) {
      httpd_register_uri_handler(g_controlHttpd, &r);
    }
    Serial.println("[HTTP] Control server listening on port 80");
  }

  httpd_config_t streamCfg = HTTPD_DEFAULT_CONFIG();
  streamCfg.server_port = 81;
  streamCfg.ctrl_port = 32769;
  streamCfg.max_uri_handlers = 4;

  if (httpd_start(&g_streamHttpd, &streamCfg) == ESP_OK) {
    httpd_uri_t streamUri = {"/stream", HTTP_GET, streamHandler, nullptr};
    httpd_register_uri_handler(g_streamHttpd, &streamUri);
    Serial.println("[HTTP] MJPEG stream server listening on port 81");
  }
}

void connectWifi() {
  if (WiFi.status() == WL_CONNECTED) return;
  unsigned long nowMs = millis();
  if (g_lastWifiAttemptMs != 0 && (nowMs - g_lastWifiAttemptMs) < 10000) return;
  g_lastWifiAttemptMs = nowMs;

  Serial.printf("[WIFI] Connecting to %s...\n", WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  unsigned long waitStart = millis();
  while (WiFi.status() != WL_CONNECTED && (millis() - waitStart) < 12000) {
    delay(250);
    Serial.print(".");
  }
  Serial.println();

  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("[WIFI] Connected! IP=%s RSSI=%d dBm\n",
                  WiFi.localIP().toString().c_str(), WiFi.RSSI());
    digitalWrite(STATUS_LED_PIN, LOW);  // Active low onboard red LED ON
  } else {
    Serial.println("[WIFI] Connection attempt timed out, will retry.");
    digitalWrite(STATUS_LED_PIN, HIGH);
  }
}

void postBackendJson(const String &path, JsonDocument &doc) {
  if (WiFi.status() != WL_CONNECTED) return;
  HTTPClient http;
  String url = String(BACKEND_URL) + path;
  http.setTimeout(4000);
  if (!http.begin(url)) return;

  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-Key", DEVICE_API_KEY);

  String body;
  serializeJson(doc, body);
  int code = http.POST(body);
  if (code > 0) {
    Serial.printf("[SYNC] POST %s -> %d\n", path.c_str(), code);
  } else {
    Serial.printf("[SYNC] POST %s failed: %s\n", path.c_str(), http.errorToString(code).c_str());
  }
  http.end();
}

void sendHeartbeat() {
  String ip = WiFi.localIP().toString();
  JsonDocument doc;
  doc["deviceId"] = DEVICE_ID;
  doc["name"] = DEVICE_NAME;
  doc["ipAddress"] = ip;
  doc["streamUrl"] = "http://" + ip + ":81/stream";
  doc["controlUrl"] = "http://" + ip;
  doc["rssi"] = WiFi.RSSI();
  doc["freeHeap"] = ESP.getFreeHeap();
  doc["uptimeMs"] = millis();

  JsonObject settings = doc["settings"].to<JsonObject>();
  JsonDocument sDoc;
  populateSensorJson(sDoc);
  for (JsonPair kv : sDoc.as<JsonObject>()) {
    settings[kv.key()] = kv.value();
  }

  postBackendJson("/api/devices/heartbeat", doc);
}

void sendMotionEvent() {
  JsonDocument doc;
  doc["deviceId"] = DEVICE_ID;
  doc["type"] = "motion.detected";
  JsonObject payload = doc["payload"].to<JsonObject>();
  payload["deltaPercent"] = g_motionDeltaPct;
  payload["frameBytes"] = g_motionFrameBytes;
  payload["threshold"] = g_motionThreshold;
  payload["uptimeMs"] = millis();

  postBackendJson("/api/events/ingest", doc);
}

}  // namespace

void setup() {
  WRITE_PERI_REG(RTC_CNTL_BROWN_OUT_REG, 0);  // Prevent brownout false-trips on Wi-Fi init
  Serial.begin(115200);
  Serial.setDebugOutput(false);
  Serial.println("\n[BOOT] ESP32-CAM AI-Thinker Firmware starting...");

  pinMode(STATUS_LED_PIN, OUTPUT);
  digitalWrite(STATUS_LED_PIN, HIGH);
  initFlashLed();

  if (!initCamera()) {
    Serial.println("[BOOT] Camera init failed! Restarting in 5 seconds...");
    delay(5000);
    ESP.restart();
  }

  connectWifi();
  startHttpServers();

  if (WiFi.status() == WL_CONNECTED) {
    sendHeartbeat();
    g_lastHeartbeatMs = millis();
  }
}

void loop() {
  if (g_rebootPending) {
    delay(400);
    ESP.restart();
  }

  connectWifi();

  unsigned long nowMs = millis();
  if (WiFi.status() == WL_CONNECTED && (nowMs - g_lastHeartbeatMs) >= HEARTBEAT_INTERVAL_MS) {
    g_lastHeartbeatMs = nowMs;
    sendHeartbeat();
  }

  if (g_motionPending) {
    g_motionPending = false;
    sendMotionEvent();
  }

  delay(50);
}
