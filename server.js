
"use strict";

/* =========================================
   BONGSAO AI VIDEO TRANSLATOR PRO
   BACKEND V2.0
   NODE.JS 20+
   ========================================= */

const express = require("express");
const multer = require("multer");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");

const app = express();

const PORT = process.env.PORT || 10000;
const ROOT = __dirname;

const PUBLIC_DIR = path.join(ROOT, "public");
const UPLOAD_DIR = path.join(ROOT, "uploads");
const OUTPUT_DIR = path.join(ROOT, "outputs");
const TEMP_DIR = path.join(ROOT, "temp");

const CONFIG_FILE = path.join(ROOT, "config.json");

// Create required folders
[
  PUBLIC_DIR,
  UPLOAD_DIR,
  OUTPUT_DIR,
  TEMP_DIR
].forEach(dir => {
  fs.mkdirSync(dir, { recursive: true });
});

// Middleware
app.use(express.json({ limit: "30mb" }));
app.use(express.urlencoded({
  extended: true,
  limit: "30mb"
}));

app.use(express.static(PUBLIC_DIR));

// =========================================
// GEMINI CONFIGURATION
// =========================================

const MODEL =
  process.env.GEMINI_MODEL || "gemini-2.5-flash";

const DEFAULT_API_URL =
  `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;

const KEY_NAMES = [
  "GEMINI_API_KEY_1",
  "GEMINI_API_KEY_2",
  "GEMINI_API_KEY_3",
  "GEMINI_API_KEY_4",
  "GEMINI_API_KEY_5",
  "GEMINI_API_KEY_6",
  "GEMINI_API_KEY_7"
];

let activeKeyIndex = 0;

// =========================================
// APPLICATION CONFIG
// =========================================

let appConfig = {
  apiUrl: DEFAULT_API_URL,
  activeKey: 0,
  chunkSeconds: 60,
  videoRatio: "9:16",
  targetLanguage: "Khmer"
};

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const saved = JSON.parse(
        fs.readFileSync(CONFIG_FILE, "utf8")
      );

      appConfig = {
        ...appConfig,
        ...saved,
        apiUrl: saved.apiUrl || DEFAULT_API_URL
      };

      activeKeyIndex =
        Number.isInteger(saved.activeKey) &&
        saved.activeKey >= 0 &&
        saved.activeKey <= 6
          ? saved.activeKey
          : 0;
    }
  } catch (error) {
    console.error("Config load error:", error.message);
  }
}

function saveConfig() {
  try {
    appConfig.activeKey = activeKeyIndex;

    fs.writeFileSync(
      CONFIG_FILE,
      JSON.stringify(appConfig, null, 2),
      { mode: 0o600 }
    );

    return true;
  } catch (error) {
    console.error("Config save error:", error.message);
    return false;
  }
}

loadConfig();

// =========================================
// API KEY MANAGER
// =========================================

function getKeys() {
  return KEY_NAMES.map((name, index) => ({
    index,
    name,
    value: process.env[name] || ""
  }));
}

function getAvailableKeys() {
  return getKeys().filter(key =>
    key.value.trim().length > 0
  );
}

function getKeyStatus() {
  return getKeys().map(key => {
    const configured = Boolean(key.value.trim());

    return {
      number: key.index + 1,

      status: !configured
        ? "Off"
        : key.index === activeKeyIndex
          ? "Active"
          : "Ready",

      configured,

      masked: configured
        ? "••••••••" + key.value.slice(-4)
        : ""
    };
  });
}

// =========================================
// API URL VALIDATION
// =========================================

function getApiUrl() {
  const url = appConfig.apiUrl || DEFAULT_API_URL;

  let parsed;

  try {
    parsed = new URL(url);
  } catch {
    throw new Error("API URL មិនត្រឹមត្រូវ");
  }

  if (
    parsed.protocol !== "https:" ||
    parsed.hostname !== "generativelanguage.googleapis.com"
  ) {
    throw new Error("API URL មិនត្រឹមត្រូវ");
  }

  if (!parsed.pathname.endsWith(":generateContent")) {
    throw new Error("API URL ត្រូវតែប្រើ generateContent");
  }

  return url;
}

// =========================================
// SYSTEM INFORMATION
// =========================================

const SYSTEM_NAME =
  "BONGSAO AI VIDEO TRANSLATOR PRO";

const VERSION = "2.0.0";

console.log("==================================");
console.log(SYSTEM_NAME);
console.log("Version:", VERSION);
console.log("Node:", process.version);
console.log("Model:", MODEL);
console.log("==================================");

// =========================================
// GEMINI AUTO FAILOVER ENGINE
// CHUNK 2
// =========================================

function isKeyFailure(status, message = "") {
  const msg = String(message).toLowerCase();

  return (
    status === 401 ||
    status === 403 ||
    status === 429 ||
    msg.includes("quota") ||
    msg.includes("resource_exhausted") ||
    msg.includes("api key not valid") ||
    msg.includes("invalid api key") ||
    msg.includes("key expired")
  );
}

function makeKeyOrder() {
  const keys = getAvailableKeys();

  const afterActive = keys.filter(
    key => key.index >= activeKeyIndex
  );

  const beforeActive = keys.filter(
    key => key.index < activeKeyIndex
  );

  return [...afterActive, ...beforeActive];
}

// =========================================
// GEMINI REQUEST
// =========================================

async function callGemini(payload, options = {}) {
  const keys = makeKeyOrder();

  if (keys.length === 0) {
    throw new Error(
      "មិនទាន់មាន Gemini API Key ទេ។"
    );
  }

  const timeout = options.timeout || 120000;
  const errors = [];

  for (const key of keys) {
    const controller = new AbortController();

    const timer = setTimeout(
      () => controller.abort(),
      timeout
    );

    try {
      const response = await fetch(getApiUrl(), {
        method: "POST",

        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": key.value
        },

        body: JSON.stringify(payload),

        signal: controller.signal
      });

      const responseText = await response.text();

      let data;

      try {
        data = JSON.parse(responseText);
      } catch {
        data = {
          error: {
            message: responseText.slice(0, 500)
          }
        };
      }

      if (response.ok) {
        activeKeyIndex = key.index;

        saveConfig();

        return {
          success: true,
          data,
          activeKey: key.index + 1
        };
      }

      const message =
        data?.error?.message ||
        `HTTP ${response.status}`;

      errors.push({
        key: key.index + 1,
        status: response.status,
        message
      });

      if (
        isKeyFailure(response.status, message) ||
        response.status >= 500
      ) {
        continue;
      }

      throw new Error(message);

    } catch (error) {
      if (error.name === "AbortError") {
        errors.push({
          key: key.index + 1,
          message: "Request timeout"
        });

        continue;
      }

      if (
        errors.length &&
        errors[errors.length - 1].key === key.index + 1
      ) {
        continue;
      }

      throw error;

    } finally {
      clearTimeout(timer);
    }
  }

  const error = new Error(
    "API Key ទាំងអស់មិនអាចប្រើបាន"
  );

  error.details = errors;

  throw error;
}

// =========================================
// KEY STATUS API
// =========================================

app.get("/api/keys/status", (req, res) => {
  res.json({
    success: true,

    activeKey: activeKeyIndex + 1,

    configuredKeys:
      getAvailableKeys().length,

    keys: getKeyStatus()
  });
});

// =========================================
// TEST ALL API KEYS
// =========================================

app.post("/api/keys/test", async (req, res) => {
  const keys = getAvailableKeys();

  if (!keys.length) {
    return res.status(400).json({
      success: false,
      message: "មិនមាន API Key"
    });
  }

  const results = [];

  for (const key of keys) {
    const controller = new AbortController();

    const timer = setTimeout(
      () => controller.abort(),
      30000
    );

    try {
      const response = await fetch(getApiUrl(), {
        method: "POST",

        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": key.value
        },

        body: JSON.stringify({
          contents: [{
            parts: [{
              text: "Reply with OK."
            }]
          }],
          generationConfig: {
            maxOutputTokens: 10
          }
        }),

        signal: controller.signal
      });

      results.push({
        key: key.index + 1,
        success: response.ok,
        status: response.status
      });

    } catch (error) {
      results.push({
        key: key.index + 1,
        success: false,
        error: error.name === "AbortError"
          ? "Timeout"
          : "Connection error"
      });

    } finally {
      clearTimeout(timer);
    }
  }

  res.json({
    success: results.some(item => item.success),
    results
  });
});

// =========================================
// TEST AUTO SWITCH
// =========================================

app.post("/api/keys/test-switch", async (req, res) => {
  const keys = getAvailableKeys();

  if (keys.length < 2) {
    return res.status(400).json({
      success: false,
      message: "ត្រូវការ API Key យ៉ាងតិច 2 ខ្សែ"
    });
  }

  const previousKey = activeKeyIndex;

  const nextKey =
    keys.find(key => key.index > previousKey) ||
    keys[0];

  activeKeyIndex = nextKey.index;

  try {
    const result = await callGemini({
      contents: [{
        parts: [{
          text: "Reply with OK."
        }]
      }],

      generationConfig: {
        maxOutputTokens: 10
      }
    });

    res.json({
      success: true,
      previousKey: previousKey + 1,
      activeKey: result.activeKey,
      message: "Auto Switch ដំណើរការជោគជ័យ"
    });

  } catch (error) {
    activeKeyIndex = previousKey;
    saveConfig();

    res.status(502).json({
      success: false,
      message: error.message
    });
  }
});

// =========================================
// GEMINI CONNECTION TEST
// =========================================

app.post("/api/gemini/test", async (req, res) => {
  try {
    const result = await callGemini({
      contents: [{
        parts: [{
          text: "Reply with OK."
        }]
      }],

      generationConfig: {
        maxOutputTokens: 10
      }
    });

    res.json({
      success: true,
      activeKey: result.activeKey,
      message: "Gemini API Connected"
    });

  } catch (error) {
    res.status(502).json({
      success: false,
      message: error.message,
      details: error.details || []
    });
  }
});

// =========================================
// END CHUNK 2
// =========================================
