import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import {
  getDatabase,
  ref,
  get,
  onValue,
  set
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-database.js";
import { firebaseConfig } from "./firebase-config.js";

const $ = (id) => document.getElementById(id);
const loginScreen = $("loginScreen");
const dashboardScreen = $("dashboardScreen");
const loginForm = $("loginForm");
const loginButton = $("loginButton");
const loginMessage = $("loginMessage");
const toast = $("toast");

const LOG_KEY = "smartpark_activity_log_v1";
const MAX_LOGS = 60;
const ONLINE_LIMIT_MS = 12000;

let auth = null;
let database = null;
let activeRole = null;
let currentUser = null;
let stopStatusListener = null;
let toastTimer = null;
let connectionTimer = null;
let lastDataUpdatedAt = 0;
let lastStatusSnapshot = null;
let commandInProgress = false;
let pendingLoginMessage = "";

function isConfigured() {
  const values = [firebaseConfig.apiKey, firebaseConfig.authDomain,
    firebaseConfig.databaseURL, firebaseConfig.projectId, firebaseConfig.appId];
  return values.every((value) => typeof value === "string" && value.trim() &&
    !value.startsWith("ISI_") && !value.includes("GANTI_"));
}

function showToast(message, type = "info") {
  toast.textContent = message;
  toast.className = `toast show ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 3500);
}

function showLogin(message = "", adminMode = Boolean(message)) {
  loginScreen.classList.remove("hidden");
  dashboardScreen.classList.add("hidden");
  $("accessChoicePanel").classList.toggle("hidden", adminMode);
  $("adminLoginPanel").classList.toggle("hidden", !adminMode);
  loginMessage.textContent = message;
}

function showDashboard(user, role) {
  currentUser = user;
  activeRole = role;
  loginScreen.classList.add("hidden");
  dashboardScreen.classList.remove("hidden");

  const email = user?.email || "Pengunjung";
  $("userEmailLabel").textContent = email;
  $("userAvatar").textContent = role === "guest" ? "U" : email.charAt(0).toUpperCase();
  $("userRoleLabel").textContent = role === "admin" ? "Administrator" : "User / Tamu";
  $("roleChip").textContent = role === "admin" ? "ADMIN" : "USER";
  $("adminControls").classList.toggle("hidden", role !== "admin");
  $("userControlNote").classList.toggle("hidden", role === "admin");
  $("firebaseProjectLabel").textContent = firebaseConfig.projectId;
  $("databaseHostLabel").textContent = getDatabaseHost(firebaseConfig.databaseURL);

  startStatusListener();
  renderActivityLog();
  startConnectionTimer();
}

function getDatabaseHost(url) {
  try { return new URL(url).host; }
  catch { return "URL belum valid"; }
}

function formatDateTime(value) {
  if (!value) return "Belum ada data";
  return new Date(value).toLocaleString("id-ID", {
    day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", second: "2-digit"
  });
}

function updateConnectionUI() {
  const isOnline = lastDataUpdatedAt > 0 && (Date.now() - lastDataUpdatedAt) < ONLINE_LIMIT_MS;
  $("deviceDot").classList.toggle("online", isOnline);
  $("sidebarDeviceDot").classList.toggle("online", isOnline);
  $("deviceStatusText").textContent = isOnline ? "ESP32 terhubung" : "ESP32 offline";
  $("sidebarDeviceText").textContent = isOnline ? "Terhubung ke Firebase" : "Menunggu data terbaru";
  $("systemState").textContent = isOnline ? "ONLINE" : "OFFLINE";
  $("systemState").classList.toggle("online", isOnline);
  $("systemHint").textContent = isOnline ? "Data diterima dari ESP32" : "Menunggu koneksi ESP32";
  $("openEntryButton").disabled = !(isOnline && activeRole === "admin") || commandInProgress;
  $("openExitButton").disabled = !(isOnline && activeRole === "admin") || commandInProgress;
  if (!isOnline) {
    renderSlot("slotA1", null, false);
    renderSlot("slotA2", null, false);
    renderGate("entryGateState", false, false);
    renderGate("exitGateState", false, false);
    $("availableCount").textContent = "--";
    $("occupiedCount").textContent = "--";
    $("mapAvailable").textContent = "--";
    $("mapOccupied").textContent = "--";
    renderDistance("entry", null, false);
    renderDistance("exit", null, false);
    renderIR("A1", null, false);
    renderIR("A2", null, false);
  }
}

function renderSlot(id, occupied, online) {
  const card = $(`${id}Card`);
  card.classList.toggle("slot-occupied", online && Boolean(occupied));
  card.classList.toggle("slot-free", online && !occupied);
  card.classList.toggle("slot-offline", !online);
  if (!online || occupied === null) {
    $(`${id}Title`).textContent = "DATA BELUM TERSEDIA";
    $(`${id}Description`).textContent = "Menunggu koneksi ESP32";
  } else {
    $(`${id}Title`).textContent = occupied ? "TERISI" : "KOSONG";
    $(`${id}Description`).textContent = occupied ? "Kendaraan terdeteksi" : "Slot siap digunakan";
  }
}

function renderGate(elementId, isOpen, online) {
  const el = $(elementId);
  el.classList.toggle("gate-open", online && Boolean(isOpen));
  el.classList.toggle("gate-closed", !online || !isOpen);
  el.textContent = !online ? "TIDAK DIKETAHUI" : (isOpen ? "TERBUKA" : "TERTUTUP");
}

function renderDistance(prefix, rawValue, online) {
  const valueEl = $(`${prefix}Distance`);
  const stateEl = $(`${prefix}DistanceState`);
  const barEl = $(`${prefix}DistanceBar`);
  const badgeEl = $(`${prefix}SensorBadge`);
  badgeEl.textContent = online ? "ONLINE" : "OFFLINE";
  badgeEl.classList.toggle("online", online);
  if (!online || rawValue === null || rawValue === undefined || !Number.isFinite(Number(rawValue))) {
    valueEl.textContent = "--";
    stateEl.textContent = "Menunggu data";
    barEl.style.width = "0%";
    return;
  }
  const value = Number(rawValue);
  if (value < 0) {
    valueEl.textContent = "--";
    stateEl.textContent = "Tidak ada pantulan";
    barEl.style.width = "0%";
    return;
  }
  valueEl.textContent = value.toFixed(1);
  stateEl.textContent = value <= 15 ? "Objek dekat" : value <= 60 ? "Objek terdeteksi" : "Area relatif kosong";
  barEl.style.width = `${Math.max(2, Math.min(100, value / 200 * 100))}%`;
}

function renderIR(slot, occupied, online) {
  const state = $(`ir${slot}Status`);
  const detail = $(`ir${slot}Detail`);
  state.className = "ir-state";
  if (!online || occupied === null || occupied === undefined) {
    state.classList.add("unknown");
    state.textContent = "UNKNOWN";
    detail.textContent = "Menunggu pembacaan";
    return;
  }
  state.classList.add(occupied ? "full" : "free");
  state.textContent = occupied ? "TERISI" : "KOSONG";
  detail.textContent = occupied ? "IR aktif · kendaraan terdeteksi" : "IR tidak aktif · slot tersedia";
}

function getLogs() {
  try {
    const data = JSON.parse(localStorage.getItem(LOG_KEY) || "[]");
    return Array.isArray(data) ? data : [];
  } catch { return []; }
}

function addLog(type, message, status = "Tercatat") {
  const logs = getLogs();
  logs.unshift({ time: Date.now(), type, message, status });
  localStorage.setItem(LOG_KEY, JSON.stringify(logs.slice(0, MAX_LOGS)));
  renderActivityLog();
}

function renderActivityLog() {
  const logs = getLogs();
  $("logCount").textContent = `${logs.length} EVENT`;
  const body = $("activityBody");
  body.replaceChildren();
  if (!logs.length) {
    const row = document.createElement("tr");
    row.className = "empty-row";
    const cell = document.createElement("td");
    cell.colSpan = 4;
    cell.textContent = "Belum ada aktivitas. Data akan muncul setelah ESP32 terhubung.";
    row.appendChild(cell);
    body.appendChild(row);
    return;
  }
  for (const item of logs) {
    const row = document.createElement("tr");
    const values = [formatDateTime(item.time), item.type, item.message, item.status];
    values.forEach((value, index) => {
      const cell = document.createElement("td");
      if (index === 1) {
        const tag = document.createElement("span");
        tag.className = "event-type";
        tag.textContent = value;
        cell.appendChild(tag);
      } else {
        cell.textContent = value;
        if (index === 3) cell.className = "event-status";
      }
      row.appendChild(cell);
    });
    body.appendChild(row);
  }
}

function logStatusChanges(data, isOnline) {
  if (!lastStatusSnapshot) {
    addLog("SISTEM", isOnline ? "Data pertama diterima dari ESP32" : "Menunggu status perangkat", isOnline ? "Online" : "Menunggu");
    lastStatusSnapshot = { ...data };
    return;
  }
  const previous = lastStatusSnapshot;
  const keys = [
    ["slotA1Occupied", "SLOT A1", "Slot A1"],
    ["slotA2Occupied", "SLOT A2", "Slot A2"],
    ["gateEntryOpen", "GERBANG", "Gerbang masuk"],
    ["gateExitOpen", "GERBANG", "Gerbang keluar"]
  ];
  for (const [key, type, label] of keys) {
    if (Boolean(previous[key]) !== Boolean(data[key])) {
      const isOpenOrOccupied = Boolean(data[key]);
      const stateText = key.startsWith("slot")
        ? (isOpenOrOccupied ? "terisi" : "kosong")
        : (isOpenOrOccupied ? "terbuka" : "tertutup");
      addLog(type, `${label} berubah menjadi ${stateText}`, "Diperbarui");
    }
  }
  lastStatusSnapshot = { ...data };
}

function startStatusListener() {
  if (stopStatusListener) stopStatusListener();
  stopStatusListener = onValue(ref(database, "parking/status"), (snapshot) => {
    const data = snapshot.val();
    if (!data) {
      lastDataUpdatedAt = 0;
      updateConnectionUI();
      return;
    }

    const updatedAt = Number(data.updatedAt || 0);
    lastDataUpdatedAt = updatedAt;
    const isOnline = updatedAt > 0 && (Date.now() - updatedAt) < ONLINE_LIMIT_MS;
    $("lastUpdate").textContent = formatDateTime(updatedAt);

    const a1 = Boolean(data.slotA1Occupied);
    const a2 = Boolean(data.slotA2Occupied);
    const occupied = Number.isFinite(Number(data.occupiedSlots)) ? Number(data.occupiedSlots) : Number(a1) + Number(a2);
    const available = Number.isFinite(Number(data.availableSlots)) ? Number(data.availableSlots) : 2 - occupied;

    updateConnectionUI();
    if (isOnline) {
      renderSlot("slotA1", a1, true);
      renderSlot("slotA2", a2, true);
      renderGate("entryGateState", Boolean(data.gateEntryOpen), true);
      renderGate("exitGateState", Boolean(data.gateExitOpen), true);
      $("availableCount").textContent = String(available);
      $("occupiedCount").textContent = String(occupied);
      $("mapAvailable").textContent = String(available);
      $("mapOccupied").textContent = String(occupied);
      renderDistance("entry", data.entryDistanceCm, true);
      renderDistance("exit", data.exitDistanceCm, true);
      renderIR("A1", a1, true);
      renderIR("A2", a2, true);
    }
    logStatusChanges(data, isOnline);
  }, (error) => {
    showToast(`Gagal membaca Realtime Database: ${error.message}`, "error");
  });
}

function startConnectionTimer() {
  if (connectionTimer) clearInterval(connectionTimer);
  connectionTimer = setInterval(updateConnectionUI, 2500);
}

async function sendGateCommand(path, gateName) {
  if (activeRole !== "admin") {
    showToast("Hanya Admin yang dapat mengontrol gerbang.", "error");
    return;
  }
  const isOnline = lastDataUpdatedAt > 0 && (Date.now() - lastDataUpdatedAt) < ONLINE_LIMIT_MS;
  if (!isOnline) {
    showToast("ESP32 sedang offline. Perintah tidak dikirim.", "error");
    updateConnectionUI();
    return;
  }
  if (commandInProgress) return;
  if (!window.confirm(`Kirim perintah buka ${gateName}?`)) return;

  commandInProgress = true;
  updateConnectionUI();
  try {
    const commandId = `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
    await set(ref(database, `parking/commands/${path}`), commandId);
    addLog("PERINTAH ADMIN", `Perintah buka ${gateName} dikirim ke ESP32`, "Terkirim");
    showToast(`Perintah buka ${gateName} berhasil dikirim.` , "success");
  } catch (error) {
    showToast(`Perintah gagal dikirim: ${error.message}`, "error");
  } finally {
    commandInProgress = false;
    updateConnectionUI();
  }
}

$("userAccessButton").addEventListener("click", () => {
  if (!isConfigured()) {
    showLogin("Konfigurasi Firebase belum lengkap. Periksa file firebase-config.js.");
    return;
  }
  showDashboard(null, "guest");
  addLog("AKSES", "Pengunjung membuka dashboard sebagai User", "Tanpa login");
});

$("adminAccessButton").addEventListener("click", () => {
  showLogin("", true);
  $("emailInput").focus();
});

$("backAccessButton").addEventListener("click", () => {
  loginForm.reset();
  showLogin("", false);
});

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const email = $("emailInput").value.trim();
  const password = $("passwordInput").value;
  loginButton.disabled = true;
  loginButton.innerHTML = "<span>Memeriksa akun...</span><span>…</span>";
  loginMessage.textContent = "";
  try {
    await signInWithEmailAndPassword(auth, email, password);
  } catch (error) {
    const messages = {
      "auth/invalid-credential": "Email atau password tidak sesuai.",
      "auth/user-not-found": "Akun tidak ditemukan. Buat akun melalui Firebase Authentication.",
      "auth/wrong-password": "Password tidak sesuai.",
      "auth/too-many-requests": "Terlalu banyak percobaan. Coba lagi nanti."
    };
    loginMessage.textContent = messages[error.code] || `Login gagal: ${error.message}`;
  } finally {
    loginButton.disabled = false;
    loginButton.innerHTML = "<span>Masuk ke Dashboard</span><span aria-hidden=\"true\">→</span>";
  }
});

$("logoutButton").addEventListener("click", async () => {
  const wasGuest = activeRole === "guest";
  if (stopStatusListener) stopStatusListener();
  stopStatusListener = null;
  if (connectionTimer) clearInterval(connectionTimer);
  connectionTimer = null;
  lastDataUpdatedAt = 0;
  lastStatusSnapshot = null;
  activeRole = null;
  currentUser = null;
  if (wasGuest) {
    showLogin();
    return;
  }
  await signOut(auth);
});

$("openEntryButton").addEventListener("click", () => sendGateCommand("entryRequest", "gerbang masuk"));
$("openExitButton").addEventListener("click", () => sendGateCommand("exitRequest", "gerbang keluar"));
$("clearLogButton").addEventListener("click", () => {
  if (!window.confirm("Hapus log aktivitas yang tersimpan di browser ini?")) return;
  localStorage.removeItem(LOG_KEY);
  renderActivityLog();
  showToast("Log aktivitas lokal berhasil dibersihkan.", "success");
});

$("togglePassword").addEventListener("click", () => {
  const input = $("passwordInput");
  const show = input.type === "password";
  input.type = show ? "text" : "password";
  $("togglePassword").textContent = show ? "Sembunyi" : "Lihat";
});

function closeMobileSidebar() {
  $("sidebar").classList.remove("open");
  $("sidebarOverlay").classList.remove("show");
}
$("menuButton").addEventListener("click", () => {
  $("sidebar").classList.add("open");
  $("sidebarOverlay").classList.add("show");
});
$("closeSidebar").addEventListener("click", closeMobileSidebar);
$("sidebarOverlay").addEventListener("click", closeMobileSidebar);
document.querySelectorAll(".nav-link").forEach((link) => {
  link.addEventListener("click", () => {
    document.querySelectorAll(".nav-link").forEach((item) => item.classList.remove("active"));
    link.classList.add("active");
    closeMobileSidebar();
  });
});

if (!isConfigured()) {
  showLogin("Konfigurasi Firebase belum diisi. Lengkapi file firebase-config.js terlebih dahulu.", true);
  loginButton.disabled = true;
} else {
  const firebaseApp = initializeApp(firebaseConfig);
  auth = getAuth(firebaseApp);
  database = getDatabase(firebaseApp);

  onAuthStateChanged(auth, async (user) => {
    if (!user) {
      activeRole = null;
      currentUser = null;
      if (stopStatusListener) stopStatusListener();
      stopStatusListener = null;
      if (connectionTimer) clearInterval(connectionTimer);
      connectionTimer = null;
      lastStatusSnapshot = null;
      showLogin(pendingLoginMessage);
      pendingLoginMessage = "";
      return;
    }

    try {
      const roleSnapshot = await get(ref(database, `roles/${user.uid}`));
      const role = roleSnapshot.val();
      if (role !== "admin" && role !== "user") {
        pendingLoginMessage = "Akun belum memiliki role admin atau user. Minta pengelola Firebase menambahkan UID ke node roles.";
        await signOut(auth);
        return;
      }
      showDashboard(user, role);
    } catch (error) {
      pendingLoginMessage = `Tidak dapat memeriksa role akun. Periksa Realtime Database Rules. (${error.message})`;
      await signOut(auth);
    }
  });
}
