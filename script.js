const DAYS = ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"];
const MEALS = ["Lunch","Dinner"];
function getTodayIdx() { return (new Date().getDay() + 6) % 7; }
let todayIdx = getTodayIdx();

// ---- AI settings (Google Gemini) ----
const PROXY_URL = "";

async function geminiFetch(path, init) {
  init = init || {};
  const headers = Object.assign({}, init.headers);
  let url;
  if (PROXY_URL) {
    url = PROXY_URL.replace(/\/+$/, "") + path;
  } else {
    headers["x-goog-api-key"] = getApiKey();
    url = "https://generativelanguage.googleapis.com" + path;
  }
  try {
    return await fetch(url, Object.assign({}, init, { headers }));
  } catch (e) {
    throw new Error("network error: the request could not reach " + (PROXY_URL ? "your proxy (check PROXY_URL)" : "Google") + ". Check your internet connection or any ad/privacy blocker.");
  }
}

const FALLBACK_MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.8-flash", "gemini-2.5-flash-lite"];
let lastModelUsed = "";

const GEMINI_API_KEY = "";
function getApiKey() { return (localStorage.getItem("gemini-key") || GEMINI_API_KEY || "").trim(); }

async function readApiError(res) {
  let msg = "";
  try { const j = await res.json(); msg = (j && j.error && j.error.message) || ""; } catch (e) {}
  return new Error("HTTP " + res.status + (msg ? ": " + msg : "") + hintFor(res.status, msg));
}

function hintFor(status, msg) {
  const m = String(msg || "").toLowerCase();
  if (m.indexOf("leaked") !== -1) return " → Google disabled this key because it was exposed publicly. Create a new key and never put it in a file on GitHub.";
  if (m.indexOf("not valid") !== -1 || m.indexOf("api_key_invalid") !== -1 || m.indexOf("expired") !== -1) return " → The key is not valid or expired. Copy it again with no spaces, or create a new one.";
  if (m.indexOf("referer") !== -1 || m.indexOf("referrer") !== -1 || m.indexOf("restrict") !== -1) return " → The key has restrictions. In Google Cloud Console > APIs & Services > Credentials, remove them or allow this site.";
  if (status === 401 || m.indexOf("access_token_type_unsupported") !== -1 || m.indexOf("authentication credentials") !== -1) return " → Google rejected the key. Create a fresh key at aistudio.google.com/app/apikey.";
  if (status === 403) return " → This key is not allowed to use the Gemini API. Create a new key in AI Studio.";
  return "";
}

function parseJsonLoose(txt) {
  const clean = String(txt).replace(/```json|```/g, "").trim();
  try { return JSON.parse(clean); } catch (e) {}
  const m = clean.match(/\[[\s\S]*\]|\{[\s\S]*\}/);
  if (!m) throw new Error("the AI answer was not valid JSON");
  return JSON.parse(m[0]);
}

async function getModels(key) {
  try {
    const cached = JSON.parse(localStorage.getItem("gemini-models") || "null");
    if (cached && cached.k === (PROXY_URL ? "proxy" : key.slice(-8)) && Date.now() - cached.at < 6 * 3600 * 1000 && cached.list && cached.list.length) return cached.list;
  } catch (e) {}
  let res;
  try { res = await geminiFetch("/v1beta/models?pageSize=200"); } catch (e) { return FALLBACK_MODELS; }
  if (!res.ok) return FALLBACK_MODELS;
  const data = await res.json();
  const bad = /(image|tts|embedding|live|audio|vision|robotics|computer|learnlm|gemma|imagen|veo|aqa|nano|banana|customtools|-pro)/i;
  const score = n => (/lite/.test(n) ? 0 : 2) + (/preview|exp/.test(n) ? 1 : 0);
  let names = (data.models || [])
    .filter(m => (m.supportedGenerationMethods || []).indexOf("generateContent") !== -1)
    .map(m => String(m.name || "").replace(/^models\//, ""))
    .filter(n => /^gemini-/.test(n) && !bad.test(n));
  names.sort((x, y) => score(x) - score(y) || y.localeCompare(x, undefined, { numeric: true }));
  names = names.slice(0, 6);
  if (!names.length) names = FALLBACK_MODELS;
  try { localStorage.setItem("gemini-models", JSON.stringify({ k: (PROXY_URL ? "proxy" : key.slice(-8)), at: Date.now(), list: names })); } catch (e) {}
  return names;
}

async function askGemini(promptText, opts) {
  opts = opts || {};
  const key = getApiKey();
  if (!key && !PROXY_URL) throw new Error("no API key: click the 🔑 API key button at the top and paste your key");
  const models = await getModels(key);
  let lastErr = null;
  for (const model of models) {
    const res = await geminiFetch("/v1beta/models/" + model + ":generateContent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: promptText }] }],
        generationConfig: Object.assign({ responseMimeType: "application/json" }, opts.temperature !== undefined ? { temperature: opts.temperature } : {})
      })
    });
    if (res.status === 404 || res.status === 429 || res.status === 503) { lastErr = await readApiError(res); continue; }
    if (!res.ok) throw await readApiError(res);
    const data = await res.json();
    const parts = (data.candidates && data.candidates[0] && data.candidates[0].content.parts) || [];
    lastModelUsed = model;
    return parseJsonLoose(parts.map(p => p.text || "").join("") || "[]");
  }
  throw lastErr || new Error("HTTP 404: no usable model for this key");
}
// -------------------------------------------------

// ===== STATE =====
let state = {
  profiles: [],
  activeId: null,
  data: {},
  // Shared menus
  sharedMenus: [],        // [{ id, code, name, ownerName, role, lastSynced }]
  activeSharedMenuId: null,  // null = personal menu, else shared menu id
  sharedMenuData: {},     // sharedMenuId -> { week, shopping, mealMeta, members }
  sharedMenuUnsubscribes: {}, // sharedMenuId -> unsubscribe fn
  // Username claim
  claimedUsername: null,      // username this device has claimed
  isClaimingUsername: false,  // in claim flow
  pendingClaimUid: null,      // uid we're trying to claim
  primaryUid: null            // the UID that owns the data we're viewing (for multi-device)
};

function emptyWeek() {
  const m = {};
  DAYS.forEach(d => { m[d] = {}; MEALS.forEach(meal => m[d][meal] = ""); });
  return m;
}
function emptyProfileData() { return { week: emptyWeek(), shopping: [], mealMeta: {} }; }
function makeId() { return Date.now() + "-" + Math.random().toString(36).slice(2, 7); }
function makeShareCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no confusing chars
  let code = "";
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

// Active profile (personal menu)
function activeProfile() { return state.profiles.find(p => p.id === state.activeId); }
function activeProfileName() { return activeProfile()?.name || ""; }

// Active menu data (personal or shared)
function activeMenuData() {
  if (state.activeSharedMenuId) {
    return state.sharedMenuData[state.activeSharedMenuId] || { week: emptyWeek(), shopping: [], mealMeta: {}, members: [] };
  }
  return state.data[state.activeId] || emptyProfileData();
}
function activeMenuName() {
  if (state.activeSharedMenuId) {
    const sm = state.sharedMenus.find(m => m.id === state.activeSharedMenuId);
    return sm ? "👥 " + sm.name : "Shared Menu";
  }
  return activeProfileName();
}
function isOwnerOfActiveSharedMenu() {
  if (!state.activeSharedMenuId) return true;
  const sm = state.sharedMenus.find(m => m.id === state.activeSharedMenuId);
  return sm?.role === "owner";
}
function canEditActiveMenu() {
  // Owner can always edit; members can edit if we allow it (for now, yes)
  return true;
}

// ===== USERNAME CLAIM FLOW =====
const USERNAME_KEY = "menu-claimed-username";
const UID_KEY = "menu-anon-uid";

function getStoredUsername() {
  return localStorage.getItem(USERNAME_KEY);
}

function getStoredUid() {
  return localStorage.getItem(UID_KEY);
}

function setStoredUsername(username) {
  localStorage.setItem(USERNAME_KEY, username);
}

function setStoredUid(uid) {
  localStorage.setItem(UID_KEY, uid);
}

function clearStoredAuth() {
  localStorage.removeItem(USERNAME_KEY);
  localStorage.removeItem(UID_KEY);
}

async function checkUsernameExists(username) {
  if (!db) return null;
  try {
    const usernameRef = window.firebase.doc(db, "usernames", username.toLowerCase());
    const snap = await window.firebase.getDoc(usernameRef);
    if (snap.exists()) {
      return snap.data(); // { uid, claimedAt, lastActive, profileNames, mealCount }
    }
    return null;
  } catch (e) {
    console.error("Check username failed:", e);
    return null;
  }
}

async function claimUsername(username, uid) {
  if (!db) return false;
  try {
    const usernameRef = window.firebase.doc(db, "usernames", username.toLowerCase());
    const userDocRef = window.firebase.doc(db, "users", uid);

    // Use a transaction to atomically claim username and create user doc
    await window.firebase.runTransaction(db, async (transaction) => {
      const usernameSnap = await transaction.get(usernameRef);
      if (usernameSnap.exists()) {
        throw new Error("Username already claimed");
      }

      // Create username mapping
      transaction.set(usernameRef, {
        uid: uid,
        claimedAt: window.firebase.serverTimestamp(),
        lastActive: window.firebase.serverTimestamp(),
        profileNames: ["Luca"],
        mealCount: 0
      });

      // Create initial user document
      const id = makeId();
      transaction.set(userDocRef, {
        profiles: [{ id, name: "Luca" }],
        data: { [id]: emptyProfileData() },
        sharedMenus: [],
        activeId: id,
        activeSharedMenuId: null,
        updatedAt: window.firebase.serverTimestamp()
      });
    });

    setStoredUsername(username);
    setStoredUid(uid);
    state.claimedUsername = username;
    state.primaryUid = uid; // New claim - this device owns the data
    return true;
  } catch (e) {
    console.error("Claim username failed:", e);
    throw e;
  }
}

async function linkToExistingUsername(username, newUid) {
  if (!db) return false;
  try {
    const usernameRef = window.firebase.doc(db, "usernames", username.toLowerCase());
    const usernameSnap = await window.firebase.getDoc(usernameRef);
    if (!usernameSnap.exists()) {
      throw new Error("Username not found");
    }
    const usernameData = usernameSnap.data();
    const targetUid = usernameData.uid;

    if (targetUid === newUid) {
      // Already linked to this device
      setStoredUsername(username);
      setStoredUid(newUid);
      state.claimedUsername = username;
      return true;
    }

    // Link this device's anonymous UID to the existing username
    // We'll store multiple UIDs per username for multi-device support
    await window.firebase.updateDoc(usernameRef, {
      uids: window.firebase.arrayUnion(newUid),
      lastActive: window.firebase.serverTimestamp()
    });

    setStoredUsername(username);
    setStoredUid(newUid);
    state.claimedUsername = username;
    return true;
  } catch (e) {
    console.error("Link username failed:", e);
    throw e;
  }
}

async function getUserDataForUsername(username) {
  if (!db) return null;
  try {
    const usernameRef = window.firebase.doc(db, "usernames", username.toLowerCase());
    const usernameSnap = await window.firebase.getDoc(usernameRef);
    if (!usernameSnap.exists()) return null;

    const usernameData = usernameSnap.data();
    const uid = usernameData.uid; // Primary UID (first device)

    const userDocRef = window.firebase.doc(db, "users", uid);
    const userSnap = await window.firebase.getDoc(userDocRef);
    if (!userSnap.exists()) return null;

    return { uid, usernameData, userData: userSnap.data() };
  } catch (e) {
    console.error("Get user data failed:", e);
    return null;
  }
}

function formatLastActive(timestamp) {
  if (!timestamp) return "Never";
  const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
  const now = new Date();
  const diffMs = now - date;
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
  const diffMins = Math.floor(diffMs / (1000 * 60));

  if (diffDays > 0) return `${diffDays}d ago`;
  if (diffHours > 0) return `${diffHours}h ago`;
  if (diffMins > 0) return `${diffMins}m ago`;
  return "Just now";
}

function buildUsernameProof(usernameData, userData) {
  const profiles = userData?.profiles || [];
  const profileNames = profiles.map(p => p.name).join(", ") || "No profiles";
  const totalMeals = userData?.data ?
    Object.values(userData.data).reduce((sum, d) =>
      sum + Object.values(d.week || {}).flatMap(m => Object.values(m)).filter(Boolean).length, 0) : 0;
  const sharedCount = userData?.sharedMenus?.length || 0;
  const lastActive = formatLastActive(usernameData?.lastActive);

  return {
    profileNames,
    totalMeals,
    sharedCount,
    lastActive
  };
}

function showUsernameEntryModal() {
  state.isClaimingUsername = true;

  const modal = createModal("Welcome to Weekly Menu", `
    <p style="color: var(--muted); margin-bottom: 20px; text-align: left;">
      Enter your username to sync your menu across devices.
    </p>
    <div class="form-group">
      <label class="form-label">Username</label>
      <input type="text" class="form-input" id="usernameInput" placeholder="e.g. luca" autocomplete="username" style="text-transform: lowercase;" maxlength="30">
    </div>
    <p style="font-size: 12px; color: var(--muted); text-align: left; margin-top: 8px;">
      No password needed. If the username exists, we'll show you proof it's yours.
    </p>
  `, [
    { text: "Continue", class: "primary", onclick: async () => handleUsernameSubmit() }
  ]);

  document.body.appendChild(modal);
  requestAnimationFrame(() => {
    modal.classList.add("open");
    document.getElementById("usernameInput").focus();
  });

  // Enter key submits
  document.getElementById("usernameInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") handleUsernameSubmit();
  });
}

async function handleUsernameSubmit() {
  const input = document.getElementById("usernameInput");
  const username = input.value.trim().toLowerCase();
  if (!username) {
    setStatus("Enter a username");
    return;
  }

  if (!/^[a-z0-9_-]{2,30}$/.test(username)) {
    setStatus("Username: 2-30 chars, letters/numbers/_- only");
    return;
  }

  setStatus("Checking username…");
  const existing = await checkUsernameExists(username);

  if (existing) {
    // Username exists - show proof and ask to claim
    const userDataResult = await getUserDataForUsername(username);
    closeModal(document.querySelector(".modal-overlay"));
    showClaimProofModal(username, existing, userDataResult);
  } else {
    // New username - claim it
    closeModal(document.querySelector(".modal-overlay"));
    setStatus("Creating your menu…");
    try {
      await claimUsername(username, currentUser.uid);
      setStatus("Welcome, " + username + "! ✓");
      setupUserDocListener(currentUser.uid);
    } catch (e) {
      setStatus("Failed: " + e.message);
      showUsernameEntryModal(); // retry
    }
  }
}

function showClaimProofModal(username, usernameData, userDataResult) {
  const proof = buildUsernameProof(usernameData, userDataResult?.userData);

  const modal = createModal("Is this your menu?", `
    <p style="color: var(--muted); margin-bottom: 20px; text-align: left;">
      Username: <strong>${username}</strong> already exists. Here's what we found:
    </p>
    <div style="background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 16px; margin-bottom: 20px; text-align: left;">
      <div style="display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px;">
        <div><strong>Profiles</strong><br><span style="color: var(--muted);">${proof.profileNames}</span></div>
        <div><strong>Meals planned</strong><br><span style="color: var(--muted);">${proof.totalMeals}</span></div>
        <div><strong>Shared menus</strong><br><span style="color: var(--muted);">${proof.sharedCount}</span></div>
        <div><strong>Last active</strong><br><span style="color: var(--muted);">${proof.lastActive}</span></div>
      </div>
    </div>
    <p style="color: var(--muted); font-size: 14px; text-align: left;">
      If this looks like your data, click <strong>"Yes, that's me"</strong> to link this device.
    </p>
  `, [
    { text: "No, different username", class: "ghost", onclick: () => {
      closeModal(document.querySelector(".modal-overlay"));
      showUsernameEntryModal();
    }},
    { text: "Yes, that's me", class: "primary", onclick: async () => {
      closeModal(document.querySelector(".modal-overlay"));
      setStatus("Linking your account…");
      try {
        await linkToExistingUsername(username, currentUser.uid);
        setStatus("Linked to " + username + " ✓");
        // Listen to the ORIGINAL user's document (the one that owns the data)
        const userDataResult = await getUserDataForUsername(username);
        if (userDataResult) {
          setupUserDocListener(userDataResult.uid);
        }
      } catch (e) {
        setStatus("Failed: " + e.message);
        showUsernameEntryModal();
      }
    }}
  ]);

  document.body.appendChild(modal);
  requestAnimationFrame(() => modal.classList.add("open"));
}

function showSwitchUserButton() {
  // Add a "Switch User" option in the account menu
  const list = document.getElementById("personList");
  if (!list) return;

  const divider = document.createElement("div");
  divider.className = "divider";
  list.appendChild(divider);

  const switchRow = document.createElement("div");
  switchRow.className = "person";
  switchRow.style.cursor = "pointer";
  switchRow.innerHTML = `<span class="name">👤 Switch user</span>`;
  switchRow.addEventListener("click", () => {
    closeAccountMenu();
    clearStoredAuth();
    state.claimedUsername = null;
    state.pendingClaimUid = null;
    location.reload(); // Full reload to restart claim flow
  });
  list.appendChild(switchRow);
}

// ===== FIREBASE / FIRESTORE =====
let db = null;
let auth = null;
let currentUser = null;
let unsubscribeUserDoc = null;
let isOnline = true;

async function initFirebase() {
  if (!window.firebase) {
    console.warn("Firebase SDK not loaded");
    return false;
  }
  try {
    const config = window.FIREBASE_CONFIG;
    if (!config) {
      console.warn("FIREBASE_CONFIG not found");
      return false;
    }
    const app = window.firebase.initializeApp(config);
    auth = window.firebase.getAuth(app);
    db = window.firebase.getFirestore(app);

    await window.firebase.signInAnonymously(auth);
    currentUser = auth.currentUser;

    // Check if this device has a claimed username
    const storedUsername = getStoredUsername();
    const storedUid = getStoredUid();

    if (storedUsername && storedUid === currentUser.uid) {
      // Same device, same username - restore session
      state.claimedUsername = storedUsername;
      const userDataResult = await getUserDataForUsername(storedUsername);
      if (userDataResult) {
        setupUserDocListener(userDataResult.uid);
      } else {
        // Username mapping exists but user data gone - clear and restart
        clearStoredAuth();
        state.claimedUsername = null;
        showUsernameEntryModal();
      }
    } else if (storedUsername && storedUid !== currentUser.uid) {
      // Different device (or cleared storage) - need to re-link
      state.claimedUsername = null;
      showUsernameEntryModal();
    } else {
      // First time - no username claimed yet
      showUsernameEntryModal();
    }

    window.firebase.onAuthStateChanged(auth, (user) => {
      currentUser = user;
      if (!user) {
        teardownUserDocListener();
        teardownAllSharedMenuListeners();
        loadFromLocal();
        renderAll();
      }
    });

    window.addEventListener("online", () => { isOnline = true; syncAll(); });
    window.addEventListener("offline", () => { isOnline = false; });

    return true;
  } catch (e) {
    console.error("Firebase init failed:", e);
    return false;
  }
}

function setupUserDocListener(uid) {
  teardownUserDocListener();
  const userDocRef = window.firebase.doc(db, "users", uid);

  unsubscribeUserDoc = window.firebase.onSnapshot(userDocRef, (docSnap) => {
    if (docSnap.exists()) {
      const data = docSnap.data();
      if (data.profiles && data.profiles.length) {
        state.profiles = data.profiles;
        state.data = data.data || {};
        state.sharedMenus = data.sharedMenus || [];
        state.activeId = data.activeId && state.data[data.activeId] ? data.activeId : state.profiles[0].id;
        state.activeSharedMenuId = data.activeSharedMenuId || null;
        state.profiles.forEach(p => { if (!state.data[p.id]) state.data[p.id] = emptyProfileData(); });
      } else {
        const id = makeId();
        state.profiles = [{ id, name: "Luca" }];
        state.data = { [id]: emptyProfileData() };
        state.sharedMenus = [];
        state.activeId = id;
        state.activeSharedMenuId = null;
      }
    } else {
      const id = makeId();
      state.profiles = [{ id, name: "Luca" }];
      state.data = { [id]: emptyProfileData() };
      state.sharedMenus = [];
      state.activeId = id;
      state.activeSharedMenuId = null;
      saveUserDoc();
    }
    // Subscribe to active shared menu if any
    if (state.activeSharedMenuId) {
      subscribeToSharedMenu(state.activeSharedMenuId);
    }
    renderAll();
    setStatus("Synced with cloud ✓");
  }, (error) => {
    console.error("User doc listener error:", error);
    setStatus("Cloud sync error, using local data");
    loadFromLocal();
    renderAll();
  });
}

function teardownUserDocListener() {
  if (unsubscribeUserDoc) {
    unsubscribeUserDoc();
    unsubscribeUserDoc = null;
  }
}

function teardownAllSharedMenuListeners() {
  Object.values(state.sharedMenuUnsubscribes).forEach(fn => fn());
  state.sharedMenuUnsubscribes = {};
}

async function saveUserDoc() {
  if (!db) return false;
  // Use primaryUid if set (for multi-device), otherwise currentUser.uid
  const saveUid = state.primaryUid || currentUser?.uid;
  if (!saveUid) return false;

  try {
    const userDocRef = window.firebase.doc(db, "users", saveUid);
    await window.firebase.setDoc(userDocRef, {
      profiles: state.profiles,
      data: state.data,
      sharedMenus: state.sharedMenus,
      activeId: state.activeId,
      activeSharedMenuId: state.activeSharedMenuId,
      updatedAt: window.firebase.serverTimestamp()
    });

    // Also update username mapping with lastActive and profile names
    if (state.claimedUsername) {
      const usernameRef = window.firebase.doc(db, "usernames", state.claimedUsername.toLowerCase());
      const profileNames = state.profiles.map(p => p.name);
      const mealCount = Object.values(state.data || {}).reduce((sum, d) =>
        sum + Object.values(d.week || {}).flatMap(m => Object.values(m)).filter(Boolean).length, 0);
      await window.firebase.updateDoc(usernameRef, {
        lastActive: window.firebase.serverTimestamp(),
        profileNames: profileNames,
        mealCount: mealCount
      }).catch(() => {}); // Ignore if username doc doesn't exist yet
    }

    saveToLocal();
    return true;
  } catch (e) {
    console.error("User doc save failed:", e);
    saveToLocal();
    return false;
  }
}

function saveToLocal() {
  try {
    localStorage.setItem("uni-menu-data", JSON.stringify({
      profiles: state.profiles,
      data: state.data,
      sharedMenus: state.sharedMenus,
      activeId: state.activeId,
      activeSharedMenuId: state.activeSharedMenuId
    }));
    return true;
  } catch (e) { return false; }
}

function loadFromLocal() {
  try {
    const raw = localStorage.getItem("uni-menu-data");
    if (!raw) return null;
    const loaded = JSON.parse(raw);
    state.profiles = loaded.profiles || [];
    state.data = loaded.data || {};
    state.sharedMenus = loaded.sharedMenus || [];
    state.activeId = loaded.activeId;
    state.activeSharedMenuId = loaded.activeSharedMenuId || null;
    state.profiles.forEach(p => { if (!state.data[p.id]) state.data[p.id] = emptyProfileData(); });
    return loaded;
  } catch (e) { return null; }
}

async function syncAll() {
  await saveUserDoc();
  // Also push active shared menu if any
  if (state.activeSharedMenuId) {
    await saveSharedMenu(state.activeSharedMenuId);
  }
}

// ===== SHARED MENU FIRESTORE =====
async function createSharedMenu(name) {
  if (!db || !currentUser) return null;
  const code = makeShareCode();
  const menuId = "menu_" + code.toLowerCase();
  const ownerName = activeProfileName() || "Someone";

  const menuData = {
    id: menuId,
    code: code,
    name: name,
    ownerUid: currentUser.uid,
    ownerName: ownerName,
    members: [{ uid: currentUser.uid, name: ownerName, role: "owner", joinedAt: Date.now() }],
    week: emptyWeek(),
    shopping: [],
    mealMeta: {},
    createdAt: window.firebase.serverTimestamp(),
    updatedAt: window.firebase.serverTimestamp()
  };

  try {
    const menuRef = window.firebase.doc(db, "sharedMenus", menuId);
    await window.firebase.setDoc(menuRef, menuData);

    // Add to user's sharedMenus list
    state.sharedMenus.push({
      id: menuId,
      code: code,
      name: name,
      ownerName: ownerName,
      role: "owner",
      lastSynced: Date.now()
    });
    state.activeSharedMenuId = menuId;
    state.sharedMenuData[menuId] = { week: emptyWeek(), shopping: [], mealMeta: {}, members: menuData.members };
    await saveUserDoc();
    subscribeToSharedMenu(menuId);
    return { menuId, code };
  } catch (e) {
    console.error("Create shared menu failed:", e);
    throw e;
  }
}

async function joinSharedMenu(code) {
  if (!db || !currentUser) return null;
  const menuId = "menu_" + code.toUpperCase();

  try {
    const menuRef = window.firebase.doc(db, "sharedMenus", menuId);
    const snap = await window.firebase.getDoc(menuRef);
    if (!snap.exists()) throw new Error("Menu not found. Check the code.");

    const menuData = snap.data();
    const myProfileName = activeProfileName() || "Someone";

    // Check if already a member
    const existingMember = menuData.members?.find(m => m.uid === currentUser.uid);
    if (existingMember) {
      // Already a member - just activate
      state.activeSharedMenuId = menuId;
      await saveUserDoc();
      subscribeToSharedMenu(menuId);
      return { menuId, code: menuData.code };
    }

    // Add as member
    const newMember = { uid: currentUser.uid, name: myProfileName, role: "member", joinedAt: Date.now() };
    const updatedMembers = [...(menuData.members || []), newMember];

    await window.firebase.updateDoc(menuRef, {
      members: updatedMembers,
      updatedAt: window.firebase.serverTimestamp()
    });

    // Add to user's sharedMenus list
    state.sharedMenus.push({
      id: menuId,
      code: menuData.code,
      name: menuData.name,
      ownerName: menuData.ownerName,
      role: "member",
      lastSynced: Date.now()
    });
    state.activeSharedMenuId = menuId;
    state.sharedMenuData[menuId] = { week: menuData.week || emptyWeek(), shopping: menuData.shopping || [], mealMeta: menuData.mealMeta || {}, members: updatedMembers };
    await saveUserDoc();
    subscribeToSharedMenu(menuId);
    return { menuId, code: menuData.code };
  } catch (e) {
    console.error("Join shared menu failed:", e);
    throw e;
  }
}

function subscribeToSharedMenu(menuId) {
  if (state.sharedMenuUnsubscribes[menuId]) return; // already subscribed
  if (!db) return;

  const menuRef = window.firebase.doc(db, "sharedMenus", menuId);
  const unsubscribe = window.firebase.onSnapshot(menuRef, (docSnap) => {
    if (docSnap.exists()) {
      const data = docSnap.data();
      state.sharedMenuData[menuId] = {
        week: data.week || emptyWeek(),
        shopping: data.shopping || [],
        mealMeta: data.mealMeta || {},
        members: data.members || []
      };
      // Update sharedMenus list with latest info
      const idx = state.sharedMenus.findIndex(m => m.id === menuId);
      if (idx !== -1) {
        state.sharedMenus[idx] = {
          ...state.sharedMenus[idx],
          name: data.name,
          ownerName: data.ownerName,
          lastSynced: Date.now()
        };
      }
      if (state.activeSharedMenuId === menuId) {
        renderAll();
      }
    } else {
      // Menu was deleted
      leaveSharedMenu(menuId);
    }
  }, (error) => {
    console.error("Shared menu listener error:", error);
  });

  state.sharedMenuUnsubscribes[menuId] = unsubscribe;
}

function unsubscribeFromSharedMenu(menuId) {
  if (state.sharedMenuUnsubscribes[menuId]) {
    state.sharedMenuUnsubscribes[menuId]();
    delete state.sharedMenuUnsubscribes[menuId];
  }
}

async function saveSharedMenu(menuId) {
  if (!db || !currentUser) return false;
  const menuData = state.sharedMenuData[menuId];
  if (!menuData) return false;

  try {
    const menuRef = window.firebase.doc(db, "sharedMenus", menuId);
    await window.firebase.updateDoc(menuRef, {
      week: menuData.week,
      shopping: menuData.shopping,
      mealMeta: menuData.mealMeta,
      updatedAt: window.firebase.serverTimestamp()
    });
    // Update lastSynced in user's list
    const idx = state.sharedMenus.findIndex(m => m.id === menuId);
    if (idx !== -1) {
      state.sharedMenus[idx].lastSynced = Date.now();
    }
    await saveUserDoc();
    return true;
  } catch (e) {
    console.error("Save shared menu failed:", e);
    return false;
  }
}

function leaveSharedMenu(menuId) {
  unsubscribeFromSharedMenu(menuId);
  delete state.sharedMenuData[menuId];
  state.sharedMenus = state.sharedMenus.filter(m => m.id !== menuId);
  if (state.activeSharedMenuId === menuId) {
    state.activeSharedMenuId = null;
  }
  saveUserDoc();
  renderAll();
}

function switchToPersonalMenu() {
  if (state.activeSharedMenuId) {
    unsubscribeFromSharedMenu(state.activeSharedMenuId);
    state.activeSharedMenuId = null;
    saveUserDoc();
    renderAll();
    setStatus("Back to your personal menu");
  }
}

function switchToSharedMenu(menuId) {
  if (state.activeSharedMenuId === menuId) return;
  if (state.activeSharedMenuId) {
    unsubscribeFromSharedMenu(state.activeSharedMenuId);
  }
  state.activeSharedMenuId = menuId;
  subscribeToSharedMenu(menuId);
  saveUserDoc();
  renderAll();
  const sm = state.sharedMenus.find(m => m.id === menuId);
  setStatus("Switched to " + (sm?.name || "shared menu"));
}

// ===== UI HELPERS =====
function renderAll() {
  refreshWhoUI();
  buildPersonList();
  buildGrid();
  buildShopList();
  buildSharedMenusUI();
}

function refreshWhoUI() {
  const label = document.getElementById("whoamiLabel");
  if (state.activeSharedMenuId) {
    const sm = state.sharedMenus.find(m => m.id === state.activeSharedMenuId);
    label.textContent = "👥 " + (sm?.name || "Shared Menu");
  } else {
    label.textContent = "👤 " + (activeProfileName() || "…");
  }
  document.getElementById("menuWho").textContent = "· " + activeMenuName();
  document.getElementById("shopWho").textContent = "· " + activeMenuName();
}

function buildPersonList() {
  const list = document.getElementById("personList");
  list.innerHTML = "";

  // Personal profiles
  state.profiles.forEach(p => {
    const row = document.createElement("div");
    row.className = "person" + (!state.activeSharedMenuId && p.id === state.activeId ? " active" : "");
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = p.name + (state.activeSharedMenuId ? "" : " (yours)");
    row.appendChild(name);
    if (state.profiles.length > 1 && !state.activeSharedMenuId) {
      const del = document.createElement("button");
      del.type = "button";
      del.className = "del-person";
      del.textContent = "✕";
      del.title = "Remove person";
      del.addEventListener("click", (e) => { e.stopPropagation(); removeProfile(p.id); });
      row.appendChild(del);
    }
    row.addEventListener("click", () => {
      if (state.activeSharedMenuId) {
        switchToPersonalMenu();
        setTimeout(() => switchProfile(p.id), 0);
      } else {
        switchProfile(p.id);
      }
    });
    list.appendChild(row);
  });

  // Divider if we have shared menus
  if (state.sharedMenus.length > 0) {
    const divider = document.createElement("div");
    divider.className = "divider";
    list.appendChild(divider);

    // Shared menus section header
    const header = document.createElement("div");
    header.style.cssText = "padding: 8px 12px 4px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: var(--accent);";
    header.textContent = "Shared Menus";
    list.appendChild(header);

    // Shared menus
    state.sharedMenus.forEach(sm => {
      const row = document.createElement("div");
      row.className = "person" + (state.activeSharedMenuId === sm.id ? " active" : "");
      row.style.cssText = "display: flex; align-items: center; gap: 10px; padding: 12px; border-radius: 10px; cursor: pointer; min-height: 44px;";

      const icon = document.createElement("span");
      icon.textContent = sm.role === "owner" ? "👑" : "👥";
      icon.style.fontSize = "18px";
      row.appendChild(icon);

      const info = document.createElement("div");
      info.style.flex = "1";
      info.style.minWidth = "0";

      const name = document.createElement("div");
      name.className = "name";
      name.style.fontWeight = "600";
      name.textContent = sm.name;
      info.appendChild(name);

      const meta = document.createElement("div");
      meta.style.fontSize = "12px";
      meta.style.color = "var(--muted)";
      meta.textContent = sm.role === "owner" ? "Owner" : "Member • " + sm.ownerName;
      info.appendChild(meta);

      row.appendChild(info);

      if (state.activeSharedMenuId !== sm.id) {
        const switchBtn = document.createElement("button");
        switchBtn.type = "button";
        switchBtn.className = "ghost";
        switchBtn.style.cssText = "font-size: 12px; padding: 6px 10px; min-height: 32px;";
        switchBtn.textContent = "Switch";
        switchBtn.addEventListener("click", (e) => { e.stopPropagation(); switchToSharedMenu(sm.id); });
        row.appendChild(switchBtn);
      }

      const leaveBtn = document.createElement("button");
      leaveBtn.type = "button";
      leaveBtn.className = "del-person";
      leaveBtn.textContent = "✕";
      leaveBtn.title = sm.role === "owner" ? "Delete shared menu" : "Leave shared menu";
      leaveBtn.addEventListener("click", (e) => { e.stopPropagation(); leaveSharedMenu(sm.id); });
      row.appendChild(leaveBtn);

      row.addEventListener("click", () => switchToSharedMenu(sm.id));
      list.appendChild(row);
    });
  }

  // Switch user button (only in personal mode)
  if (!state.activeSharedMenuId) {
    const divider = document.createElement("div");
    divider.className = "divider";
    list.appendChild(divider);

    const switchRow = document.createElement("div");
    switchRow.className = "person";
    switchRow.style.cursor = "pointer";
    switchRow.innerHTML = `<span class="name">👤 Switch user</span>`;
    switchRow.addEventListener("click", () => {
      closeAccountMenu();
      clearStoredAuth();
      state.claimedUsername = null;
      state.pendingClaimUid = null;
      location.reload();
    });
    list.appendChild(switchRow);
  }

  // Add person form (only show in personal mode)
  if (!state.activeSharedMenuId) {
    const form = document.getElementById("addPersonForm");
    form.style.display = "flex";
  } else {
    const form = document.getElementById("addPersonForm");
    form.style.display = "none";
  }
}

function openAccountMenu() {
  document.getElementById("accountMenu").classList.add("open");
  document.getElementById("accountBtn").setAttribute("aria-expanded", "true");
}
function closeAccountMenu() {
  document.getElementById("accountMenu").classList.remove("open");
  document.getElementById("accountBtn").setAttribute("aria-expanded", "false");
}

function switchProfile(id) {
  if (id === state.activeId && !state.activeSharedMenuId) { closeAccountMenu(); return; }
  state.activeId = id;
  refreshWhoUI();
  buildPersonList();
  buildGrid();
  buildShopList();
  closeAccountMenu();
  setStatus("You're now viewing " + activeProfileName() + "'s menu.");
}

function addProfile(name) {
  const id = makeId();
  state.profiles.push({ id, name });
  state.data[id] = emptyProfileData();
  state.activeId = id;
  refreshWhoUI();
  buildPersonList();
  buildGrid();
  buildShopList();
  closeAccountMenu();
  setStatus("Person added.");
  saveUserDoc();
}

function removeProfile(id) {
  if (state.profiles.length <= 1) return;
  state.profiles = state.profiles.filter(p => p.id !== id);
  delete state.data[id];
  if (state.activeId === id) state.activeId = state.profiles[0].id;
  refreshWhoUI();
  buildPersonList();
  buildGrid();
  buildShopList();
  setStatus("Person removed.");
  saveUserDoc();
}

// ===== SHARED MENU UI =====
function buildSharedMenusUI() {
  // Add share/join buttons to header if not already there
  let headerActions = document.querySelector(".header-actions");
  if (!headerActions) {
    headerActions = document.createElement("div");
    headerActions.className = "header-actions";
    const header = document.querySelector("header");
    header.appendChild(headerActions);

    // Share button (only in personal mode)
    const shareBtn = document.createElement("button");
    shareBtn.type = "button";
    shareBtn.className = "header-btn ghost";
    shareBtn.id = "shareMenuBtn";
    shareBtn.innerHTML = "🔗 Share";
    shareBtn.addEventListener("click", showShareModal);
    headerActions.appendChild(shareBtn);

    // Join button
    const joinBtn = document.createElement("button");
    joinBtn.type = "button";
    joinBtn.className = "header-btn primary";
    joinBtn.id = "joinMenuBtn";
    joinBtn.innerHTML = "🔗 Join";
    joinBtn.addEventListener("click", showJoinModal);
    headerActions.appendChild(joinBtn);
  }

  // Show/hide share button based on mode
  const shareBtn = document.getElementById("shareMenuBtn");
  if (shareBtn) shareBtn.style.display = state.activeSharedMenuId ? "none" : "inline-flex";
}

function showShareModal() {
  closeAccountMenu();
  if (state.activeSharedMenuId) return;

  const sm = state.sharedMenus.find(m => m.id === state.activeSharedMenuId);
  // Actually, we're in personal mode, so check if this personal profile already has a shared menu
  // For simplicity, allow creating new shared menu from current personal menu

  const modal = createModal("Share Menu", `
    <p style="color: var(--muted); margin-bottom: 20px;">Create a share code so others can join this menu. They'll see the same meals and shopping list.</p>
    <div class="form-group">
      <label class="form-label">Menu name</label>
      <input type="text" class="form-input" id="shareMenuName" placeholder="e.g. Flatmates, Family, Trip" value="Shared Menu">
    </div>
    <div class="form-group" style="margin-bottom: 0;">
      <label class="form-label">Your name (shown to others)</label>
      <input type="text" class="form-input" id="shareYourName" placeholder="Your name" value="${activeProfileName()}">
    </div>
  `, [
    { text: "Cancel", class: "ghost", onclick: () => closeModal(modal) },
    { text: "Create Share Code", class: "primary", onclick: async () => {
      const name = document.getElementById("shareMenuName").value.trim() || "Shared Menu";
      const yourName = document.getElementById("shareYourName").value.trim() || activeProfileName();
      closeModal(modal);
      setStatus("Creating share code…");
      try {
        const result = await createSharedMenu(name);
        if (result) {
          setStatus("Share code created: " + result.code + " — send this to others!");
          showShareCodeModal(result.code, name, yourName);
        }
      } catch (e) {
        setStatus("Failed: " + e.message);
      }
    }}
  ]);
  document.body.appendChild(modal);
  requestAnimationFrame(() => modal.classList.add("open"));
  document.getElementById("shareMenuName").focus();
}

function showShareCodeModal(code, menuName, yourName) {
  const modal = createModal("Share Code: " + code, `
    <div class="share-code">
      <span class="share-code-value" id="shareCodeValue">${code}</span>
      <button type="button" class="header-btn ghost" onclick="copyToClipboard('${code}')" style="min-width: auto;">Copy</button>
    </div>
    <p class="share-link">Give this 6-character code to anyone. They tap <strong>Join</strong> and enter it.</p>
    <p style="font-size: 13px; color: var(--muted); margin-top: 12px;">Menu: <strong>${menuName}</strong> • You: <strong>${yourName}</strong></p>
  `, [
    { text: "Done", class: "primary", onclick: () => closeModal(modal) }
  ]);
  document.body.appendChild(modal);
  requestAnimationFrame(() => modal.classList.add("open"));
}

function showJoinModal() {
  closeAccountMenu();

  const modal = createModal("Join Shared Menu", `
    <p style="color: var(--muted); margin-bottom: 20px;">Enter the 6-character code someone shared with you.</p>
    <div class="form-group">
      <label class="form-label">Share code</label>
      <input type="text" class="form-input" id="joinCodeInput" placeholder="ABC123" style="text-transform: uppercase; letter-spacing: 2px;" maxlength="6">
    </div>
    <div class="form-group" style="margin-bottom: 0;">
      <label class="form-label">Your name (shown to others)</label>
      <input type="text" class="form-input" id="joinYourName" placeholder="Your name" value="${activeProfileName()}">
    </div>
  `, [
    { text: "Cancel", class: "ghost", onclick: () => closeModal(modal) },
    { text: "Join Menu", class: "primary", onclick: async () => {
      const code = document.getElementById("joinCodeInput").value.trim().toUpperCase();
      const yourName = document.getElementById("joinYourName").value.trim() || activeProfileName();
      if (code.length !== 6) {
        setStatus("Code must be 6 characters");
        return;
      }
      closeModal(modal);
      setStatus("Joining menu…");
      try {
        const result = await joinSharedMenu(code);
        if (result) {
          setStatus("Joined " + result.code + " ✓");
        }
      } catch (e) {
        setStatus("Failed: " + e.message);
      }
    }}
  ]);
  document.body.appendChild(modal);
  requestAnimationFrame(() => modal.classList.add("open"));
  document.getElementById("joinCodeInput").focus();
  document.getElementById("joinCodeInput").addEventListener("input", (e) => {
    e.target.value = e.target.value.toUpperCase();
  });
}

function createModal(title, bodyHtml, buttons) {
  const overlay = document.createElement("div");
  overlay.className = "modal-overlay";
  overlay.innerHTML = `
    <div class="modal">
      <div class="modal-header">
        <h3 class="modal-title">${title}</h3>
        <button type="button" class="modal-close" aria-label="Close">✕</button>
      </div>
      <div class="modal-body">${bodyHtml}</div>
      <div class="modal-footer"></div>
    </div>
  `;

  const footer = overlay.querySelector(".modal-footer");
  buttons.forEach(btn => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "header-btn " + (btn.class || "ghost");
    b.textContent = btn.text;
    b.addEventListener("click", btn.onclick);
    footer.appendChild(b);
  });

  overlay.querySelector(".modal-close").addEventListener("click", () => closeModal(overlay));
  overlay.addEventListener("click", (e) => { if (e.target === overlay) closeModal(overlay); });

  return overlay;
}

function closeModal(modal) {
  modal.classList.add("hiding");
  setTimeout(() => modal.remove(), 200);
}

function copyToClipboard(text) {
  navigator.clipboard.writeText(text).then(() => {
    setStatus("Copied to clipboard ✓");
  }).catch(() => {
    setStatus("Copy failed");
  });
}

// ===== MENU GRID =====
function buildGrid() {
  const table = document.getElementById("grid");
  table.innerHTML = "";
  const headRow = document.createElement("tr");
  headRow.appendChild(document.createElement("th"));
  DAYS.forEach((d, i) => {
    const th = document.createElement("th");
    th.textContent = d;
    if (i === todayIdx) th.classList.add("today-col");
    headRow.appendChild(th);
  });
  table.appendChild(headRow);

  MEALS.forEach(meal => {
    const row = document.createElement("tr");
    const label = document.createElement("td");
    label.className = "meal-label meal-label-cell";
    label.textContent = meal;
    row.appendChild(label);
    DAYS.forEach((d, i) => {
      const cell = document.createElement("td");
      cell.className = "day-cell" + (i === todayIdx ? " today-cell" : "");
      const box = document.createElement("div");
      box.className = "day-box";
      const ta = document.createElement("textarea");
      ta.placeholder = "…";
      const menuData = activeMenuData();
      ta.value = (menuData.week[d] && menuData.week[d][meal]) || "";
      let typingTimer = null;
      ta.addEventListener("input", () => {
        if (!menuData.week[d]) menuData.week[d] = {};
        menuData.week[d][meal] = ta.value;
        clearTimeout(typingTimer);
        typingTimer = setTimeout(() => handleMealBlur(d, meal, ta.value), 3000);
      });
      ta.addEventListener("blur", () => { clearTimeout(typingTimer); handleMealBlur(d, meal, ta.value); });
      box.appendChild(ta);
      cell.appendChild(box);
      row.appendChild(cell);
    });
    table.appendChild(row);
  });
}

// ===== SHOPPING LIST =====
function buildShopList() {
  renderCost();
  const container = document.getElementById("shopList");
  container.innerHTML = "";
  const menuData = activeMenuData();
  const shopping = menuData.shopping || [];

  if (!shopping.length) {
    const div = document.createElement("div");
    div.className = "empty-hint";
    div.textContent = "The list is empty. Add something to buy.";
    container.appendChild(div);
    return;
  }

  function renderGroup(label, items) {
    const group = document.createElement("div");
    group.className = "shop-group";
    const heading = document.createElement("div");
    heading.className = "group-label ui";
    heading.textContent = label;
    group.appendChild(heading);
    const ul = document.createElement("ul");
    items.forEach(item => ul.appendChild(renderItem(item)));
    group.appendChild(ul);
    container.appendChild(group);
  }

  function renderItem(item) {
    const li = document.createElement("li");
    if (item.done) li.classList.add("done");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = !!item.done;
    cb.addEventListener("change", () => {
      item.done = cb.checked;
      li.classList.toggle("done", cb.checked);
      renderCost();
      scheduleCostUpdate();
      saveCurrentMenu();
    });
    const span = document.createElement("span");
    span.className = "item-text";
    span.textContent = item.text;
    const del = document.createElement("button");
    del.type = "button";
    del.className = "del";
    del.textContent = "✕";
    del.addEventListener("click", () => {
      menuData.shopping = menuData.shopping.filter(i => i.id !== item.id);
      buildShopList();
      scheduleCostUpdate();
      saveCurrentMenu();
    });
    li.appendChild(cb);
    li.appendChild(span);
    li.appendChild(del);
    return li;
  }

  let anyGroup = false;
  DAYS.forEach(day => {
    MEALS.forEach(meal => {
      const key = day + "|" + meal;
      const items = shopping.filter(i => i.source === key);
      if (items.length) {
        renderGroup(day + " · " + meal, items);
        anyGroup = true;
      }
    });
  });

  const other = shopping.filter(i => !i.source);
  if (other.length) {
    renderGroup("Other", other);
    anyGroup = true;
  }

  if (!anyGroup) {
    const div = document.createElement("div");
    div.className = "empty-hint";
    div.textContent = "The list is empty. Add something to buy.";
    container.appendChild(div);
  }
}

function saveCurrentMenu() {
  if (state.activeSharedMenuId) {
    saveSharedMenu(state.activeSharedMenuId);
  } else {
    saveUserDoc();
  }
}

// ===== INGREDIENT GENERATION =====
let genQueue = Promise.resolve();
const mealRetries = {};

function handleMealBlur(day, meal, rawText, profArg) {
  const menuData = activeMenuData();
  genQueue = genQueue.then(() => generateForMeal(menuData, day, meal, rawText)).catch(() => {});
  return genQueue;
}

async function generateForMeal(menuData, day, meal, rawText) {
  const text = rawText.trim();
  const key = day + "|" + meal;
  const meta = menuData.mealMeta?.[key];
  const isActive = () => menuData === activeMenuData();

  if (!text) {
    if (meta) {
      menuData.shopping = menuData.shopping.filter(i => i.source !== key);
      delete menuData.mealMeta[key];
      if (isActive()) { buildShopList(); scheduleCostUpdate(); }
    }
    return;
  }

  if (meta && meta.text === text) return;

  setStatus("Generating ingredients for " + day + "'s " + meal.toLowerCase() + "…");
  try {
    const prompt = "Analyze this meal and return ONLY a JSON array of the ingredients needed to make it, for one person, with realistic quantities. Exact format: [{\"name\":\"...\",\"quantity\":\"...\"}]. Don't include water, salt, or basic seasonings unless they are central to the recipe. If the text doesn't describe food, return []. Meal: \"" + text + "\"";
    const result = await askGemini(prompt);
    const ingredients = Array.isArray(result) ? result : (Array.isArray(result && result.ingredients) ? result.ingredients : []);

    const nowText = (((menuData.week[day] || {})[meal]) || "").trim();
    if (nowText !== text) return;

    menuData.shopping = menuData.shopping.filter(i => i.source !== key);

    const newIds = [];
    ingredients.forEach(ing => {
      const name = (ing && (ing.name || ing.nome || "")).toString().trim();
      if (!name) return;
      const quantity = (ing.quantity || ing.quantita || "").toString().trim();
      const id = makeId();
      newIds.push(id);
      menuData.shopping.push({
        id,
        text: quantity ? (name + " — " + quantity) : name,
        done: false,
        source: key
      });
    });

    if (!menuData.mealMeta) menuData.mealMeta = {};
    menuData.mealMeta[key] = { text, itemIds: newIds };
    mealRetries[key] = 0;
    if (isActive()) { buildShopList(); scheduleCostUpdate(); }
    setStatus(newIds.length ? "Ingredients added to the list ✓" : "No ingredients recognized.");
    saveCurrentMenu();
  } catch (e) {
    if (String(e.message).indexOf("429") !== -1) {
      if ((mealRetries[key] || 0) < 2) {
        mealRetries[key] = (mealRetries[key] || 0) + 1;
        setStatus("Gemini's free request limit was reached. Retrying the ingredients in 1 minute…");
        setTimeout(() => handleMealBlur(day, meal, (((menuData.week[day] || {})[meal]) || ""), menuData), 60000);
      } else {
        setStatus("Gemini's free request limit was reached (HTTP 429). Wait a few minutes, then click out of the meal cell again.");
      }
    } else {
      setStatus("Couldn't generate the ingredients (" + e.message + "). Click 🔑 API key at the top to check your key.");
    }
  }
}

// ===== COST ESTIMATE =====
const STORE_NAME = "Aldi";
const STORE_COUNTRY = "United Kingdom";
const CURRENCY = "GBP";
const SYMBOLS = { EUR: "€", GBP: "£", USD: "$" };
function money(n) { return (SYMBOLS[CURRENCY] || CURRENCY + " ") + n.toFixed(2); }

function shoppingSignature() {
  const menuData = activeMenuData();
  return (menuData.shopping || []).map(i => (i.done ? "x" : "o") + i.text).sort().join("|");
}

async function askGeminiGrounded(promptText) {
  const key = getApiKey();
  if (!key && !PROXY_URL) throw new Error("no API key: click the 🔑 API key button at the top and paste your key");
  const models = await getModels(key);
  let lastErr = null;
  for (const model of models) {
    const res = await geminiFetch("/v1beta/models/" + model + ":generateContent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: promptText }] }],
        tools: [{ google_search: {} }],
        generationConfig: { temperature: 0 }
      })
    });
    if (res.status === 404 || res.status === 429 || res.status === 503) { lastErr = await readApiError(res); continue; }
    if (!res.ok) throw await readApiError(res);
    const data = await res.json();
    const parts = (data.candidates && data.candidates[0] && data.candidates[0].content.parts) || [];
    const txt = parts.map(p => p.text || "").join("");
    const m = txt.match(/\[[\s\S]*\]/);
    if (!m) throw new Error("no price list in the answer");
    return JSON.parse(m[0]);
  }
  throw lastErr || new Error("HTTP 404: no usable model for this key");
}

function renderCostBase() {
  const totalEl = document.getElementById("costTotal");
  const noteEl = document.getElementById("costNote");
  const detailEl = document.getElementById("costDetail");
  const btn = document.getElementById("costBtn");
  if (!totalEl) return;
  const menuData = activeMenuData();
  const est = menuData.estimate;
  detailEl.innerHTML = "";
  const defaultNote = "Updates by itself. Counts only the ingredients you haven't ticked, whole packs, " + STORE_NAME + " prices.";

  if (!est || !est.lines || !est.lines.length) {
    totalEl.textContent = "—";
    noteEl.textContent = defaultNote;
    btn.textContent = "Estimate cost";
    return;
  }

  const fromStore = est.lines.filter(l => l.source === "store").length;
  totalEl.textContent = money(est.total);
  btn.textContent = "Update estimate";
  noteEl.textContent = est.sig !== shoppingSignature()
    ? "The list changed since this estimate. Press Update."
    : STORE_NAME + " price found for " + fromStore + " of " + est.lines.length + " items; the rest are estimates.";

  const details = document.createElement("details");
  const sum = document.createElement("summary");
  sum.textContent = "See breakdown";
  details.appendChild(sum);
  est.lines.forEach(l => {
    const row = document.createElement("div");
    row.className = "cost-line";
    const a = document.createElement("span"); a.className = "c-item"; a.textContent = l.item;
    const tag = document.createElement("span");
    tag.className = "c-src" + (l.source === "store" ? "" : " est");
    tag.textContent = l.source === "store" ? STORE_NAME : "est.";
    a.appendChild(tag);
    const b = document.createElement("span"); b.className = "c-buy"; b.textContent = l.buy;
    const c = document.createElement("span"); c.className = "c-price"; c.textContent = money(l.price);
    row.appendChild(a); row.appendChild(b); row.appendChild(c);
    details.appendChild(row);
  });
  detailEl.appendChild(details);
}

let costBusy = false, costTimer = null, costCooldownUntil = 0, costRetries = 0;
function renderCost() {
  renderCostBase();
  const btn = document.getElementById("costBtn");
  if (!btn) return;
  btn.disabled = costBusy;
  if (costBusy) {
    btn.textContent = "Looking up prices…";
    document.getElementById("costNote").textContent = "Looking up prices…";
  } else if (activeMenuData().estimate) {
    btn.textContent = "Refresh";
  }
}

function scheduleCostUpdate() {
  clearTimeout(costTimer);
  const delay = Math.max(3000, costCooldownUntil - Date.now());
  costTimer = setTimeout(() => {
    if (costBusy) { scheduleCostUpdate(); return; }
    estimateCost(true);
  }, delay);
}

function parseLines(list, forcedSource) {
  return (Array.isArray(list) ? list : [])
    .map(l => ({
      item: String((l && l.item) || "").trim(),
      buy: String((l && l.buy) || "").trim(),
      price: Number(String(l && l.price).replace(",", ".")),
      source: forcedSource || ((l && String(l.source).toLowerCase() === "aldi") ? "store" : "estimate")
    }))
    .filter(l => l.item && isFinite(l.price) && l.price >= 0);
}

async function estimateCost(auto) {
  const menuData = activeMenuData();
  const items = (menuData.shopping || []).filter(i => !i.done).map(i => i.text);
  const sigNow = shoppingSignature();

  if (!items.length) {
    menuData.estimate = null;
    renderCost();
    if (!auto) setStatus((menuData.shopping?.length ? "Everything is ticked (already have it), nothing to buy." : "Add some ingredients to the shopping list first."));
    return;
  }
  const old = menuData.estimate;
  if (old && old.sig === sigNow && old.lines.some(l => l.source === "store")) {
    if (!auto) setStatus("Prices are already up to date for this list.");
    renderCost();
    return;
  }
  if (costBusy) return;
  costBusy = true;
  renderCost();

  const listText = "\n- " + items.join("\n- ");
  const prevLines = (old && old.lines ? old.lines : []).filter(l => l.source === "store");
  const prevText = prevLines.length
    ? "\n\nPrices you already found earlier. Keep the SAME product and the SAME price for an item when it still applies; only look up items that are new or whose needed quantity changed:\n" + prevLines.map(l => l.item + " | " + l.buy + " | " + l.price).join("\n")
    : "";

  const groundedPrompt = `Use Google Search to find the CURRENT shelf prices at ${STORE_NAME} in ${STORE_COUNTRY} (prices in ${CURRENCY}) for the groceries below. Quantities are per meal for the whole week, so the same ingredient may appear several times.

For each ingredient: merge duplicates and add up the weekly quantity; the student cannot buy part of a package, so round UP to the smallest real ${STORE_NAME} pack size (or number of packs) that covers it; then look up the real price of that ${STORE_NAME} product. If you cannot find the real ${STORE_NAME} price, give your best estimate and set source to "estimate".

Return ONLY a JSON array, no other text, in this format: [{"item":"Pasta","buy":"${STORE_NAME} Spaghetti 500 g x1","price":0.69,"source":"aldi"}]
"price" is a number: the total for everything bought of that item. "source" is "aldi" ONLY if the price came from ${STORE_NAME}'s website or an ${STORE_NAME} price listing, otherwise "estimate".

Shopping list:${listText}${prevText}`;

  const fallbackPrompt = `Estimate the grocery bill for a student shopping at a budget supermarket in ${STORE_COUNTRY}. Quantities are per meal for the whole week, so the same ingredient may appear several times. Merge duplicates, add up the weekly quantity, round UP to the smallest real supermarket pack that covers it (no partial packs) and give a typical price in ${CURRENCY}. Return ONLY a JSON array: [{"item":"Pasta","buy":"1 x 500 g pack","price":0.7}] where price is a number (total for that item).

Shopping list:${listText}`;

  let lines = [];
  let usedFallback = false;
  let reason = "";
  try {
    lines = parseLines(await askGeminiGrounded(groundedPrompt));
    if (!lines.length) throw new Error("empty answer");
  } catch (e) {
    reason = e.message;
    usedFallback = true;
    if (reason.indexOf("429") !== -1) {
      costCooldownUntil = Date.now() + 60000;
    } else {
      try {
        lines = parseLines(await askGemini(fallbackPrompt, { temperature: 0 }), "estimate");
      } catch (e2) {
        lines = [];
        reason = e2.message;
        if (reason.indexOf("429") !== -1) costCooldownUntil = Date.now() + 60000;
      }
    }
  }

  if (lines.length) {
    const total = Math.round(lines.reduce((sum, l) => sum + l.price, 0) * 100) / 100;
    menuData.estimate = { total, lines, sig: sigNow };
    costRetries = 0;
    setStatus(usedFallback
      ? "Couldn't look up " + STORE_NAME + " prices (" + reason + "), so these are estimates."
      : "Prices updated.");
  } else {
    setStatus(reason.indexOf("429") !== -1
      ? "Gemini's free request limit was reached (HTTP 429). Retrying the price automatically in a minute, or press Refresh."
      : "Couldn't estimate the cost (" + reason + "). Press Refresh to try again.");
  }
  costBusy = false;
  renderCost();
  if (!lines.length && reason.indexOf("429") !== -1 && costRetries < 2) { costRetries++; scheduleCostUpdate(); }
  if (activeMenuData() === menuData && menuData.estimate && shoppingSignature() !== menuData.estimate.sig) scheduleCostUpdate();
  saveCurrentMenu();
}
document.getElementById("costBtn").addEventListener("click", () => estimateCost(false));

// ===== SUGGESTIONS =====
let seenSuggestions = [];

async function loadSuggestions() {
  const btn = document.getElementById("suggBtn");
  const grid = document.getElementById("suggGrid");
  btn.disabled = true;
  btn.textContent = "Thinking…";
  try {
    const avoid = seenSuggestions.slice(-20).join(", ");
    const promptText = "Suggest 6 dishes for a university student cooking alone. Rules: very cheap (about 1-3 euros per serving), easy to make (max 30 minutes, only basic kitchen equipment, no special skills), and at most 6 simple ingredients each. Every ingredient must be a string that includes a realistic quantity for ONE person, for example \"100 g pasta\" or \"2 eggs\". Vary the dishes (pasta, rice, eggs, legumes, vegetables, etc.). The student has VERY LITTLE FRIDGE SPACE: strongly prefer ingredients that keep at room temperature or in the freezer (pasta, rice, couscous, oats, bread, canned or dried legumes, canned tomatoes, canned tuna or sardines, frozen chicken or minced meat, frozen fish, potatoes, onions, garlic, frozen vegetables). Use at most 1 or 2 ingredients that need refrigeration, avoid bulky perishable ones (large amounts of fresh vegetables, lots of dairy, fresh herbs), and avoid dishes that produce leftovers needing fridge storage. IMPORTANT: at least 3 of the 6 dishes MUST contain meat or fish, using cheap, freezer-friendly or shelf-stable options (frozen chicken, frozen minced meat, sausages, bacon or pancetta, canned tuna, sardines, frozen fish); the rest can be vegetarian. " + (avoid ? "Do NOT repeat these: " + avoid + ". " : "") + "Return ONLY a JSON array in this exact format: [{\"name\":\"...\",\"minutes\":20,\"cost\":\"~2 EUR\",\"fridge\":\"No fridge needed\",\"ingredients\":[\"...\",\"...\"]}]";
    const list = await askGemini(promptText);
    if (!Array.isArray(list) || !list.length) throw new Error("empty answer");
    grid.innerHTML = "";
    list.forEach(d => {
      if (!d || !d.name) return;
      seenSuggestions.push(d.name);
      grid.appendChild(renderSuggestion(d));
    });
  } catch (e) {
    grid.innerHTML = "";
    const err = document.createElement("div");
    err.className = "empty-hint";
    err.style.gridColumn = "1 / -1";
    err.textContent = "Couldn't get suggestions (" + e.message + "). Click 🔑 API key at the top to check your key.";
    grid.appendChild(err);
  }
  btn.disabled = false;
  btn.textContent = "New ideas";
}

function renderSuggestion(d) {
  const card = document.createElement("div");
  card.className = "sugg-card";

  const h = document.createElement("h3");
  h.textContent = d.name;
  card.appendChild(h);

  const chips = document.createElement("div");
  chips.className = "chips";
  if (d.minutes) {
    const c = document.createElement("span");
    c.className = "chip ui";
    c.textContent = d.minutes + " min";
    chips.appendChild(c);
  }
  if (d.cost) {
    const c = document.createElement("span");
    c.className = "chip cost ui";
    c.textContent = d.cost;
    chips.appendChild(c);
  }
  if (d.fridge) {
    const c = document.createElement("span");
    c.className = "chip ui";
    c.textContent = "❄ " + d.fridge;
    chips.appendChild(c);
  }
  card.appendChild(chips);

  const ing = document.createElement("div");
  ing.className = "sugg-ing ui";
  ing.textContent = Array.isArray(d.ingredients) ? d.ingredients.join(", ") : "";
  card.appendChild(ing);

  const row = document.createElement("div");
  row.className = "sugg-add ui";
  const daySel = document.createElement("select");
  daySel.setAttribute("aria-label", "Select day");
  DAYS.forEach((day, i) => {
    const o = document.createElement("option");
    o.value = day; o.textContent = day;
    if (i === todayIdx) o.selected = true;
    daySel.appendChild(o);
  });
  const mealSel = document.createElement("select");
  mealSel.setAttribute("aria-label", "Select meal");
  MEALS.forEach(m => {
    const o = document.createElement("option");
    o.value = m; o.textContent = m;
    mealSel.appendChild(o);
  });
  const add = document.createElement("button");
  add.type = "button";
  add.textContent = "Add";
  add.addEventListener("click", () => {
    const day = daySel.value, meal = mealSel.value;
    const menuData = activeMenuData();
    if (!menuData.week[day]) menuData.week[day] = {};
    const current = (menuData.week[day][meal] || "").trim();
    menuData.week[day][meal] = current ? current + ", " + d.name : d.name;
    const ings = (Array.isArray(d.ingredients) ? d.ingredients : [])
      .map(i => typeof i === "string" ? i : [i && i.name, i && i.quantity].filter(Boolean).join(" — "))
      .map(t => t.trim())
      .filter(Boolean);
    const key = day + "|" + meal;
    const ids = [];
    ings.forEach(t => {
      const id = makeId();
      ids.push(id);
      menuData.shopping.push({ id, text: t, done: false, source: key });
    });
    const prev = menuData.mealMeta?.[key];
    if (!menuData.mealMeta) menuData.mealMeta = {};
    menuData.mealMeta[key] = { text: menuData.week[day][meal].trim(), itemIds: (prev ? prev.itemIds : []).concat(ids) };
    buildGrid();
    buildShopList();
    scheduleCostUpdate();
    setStatus("Added " + d.name + " and its ingredients.");
    saveCurrentMenu();
  });
  row.appendChild(daySel);
  row.appendChild(mealSel);
  row.appendChild(add);
  card.appendChild(row);
  return card;
}

document.getElementById("suggBtn").addEventListener("click", loadSuggestions);

// ===== EVENT LISTENERS =====
document.getElementById("accountBtn").addEventListener("click", (e) => {
  e.stopPropagation();
  openAccountMenu();
});
document.addEventListener("click", (e) => {
  const wrap = document.querySelector(".whoami-wrap");
  if (wrap && !wrap.contains(e.target)) closeAccountMenu();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeAccountMenu();
});
document.getElementById("addPersonForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = document.getElementById("personInput");
  const name = input.value.trim();
  if (!name) return;
  addProfile(name);
  input.value = "";
});

document.getElementById("addForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = document.getElementById("itemInput");
  const text = input.value.trim();
  if (!text) return;
  const menuData = activeMenuData();
  menuData.shopping.push({ id: makeId(), text, done: false });
  input.value = "";
  buildShopList();
  scheduleCostUpdate();
  saveCurrentMenu();
});

document.getElementById("saveBtn").addEventListener("click", async () => {
  setStatus("Saving…");
  const ok = state.activeSharedMenuId ? await saveSharedMenu(state.activeSharedMenuId) : await saveUserDoc();
  setStatus(ok ? "All saved ✓" : "Save failed, please try again.");
});

document.getElementById("clearShopBtn").addEventListener("click", () => {
  const menuData = activeMenuData();
  menuData.shopping = [];
  menuData.mealMeta = {};
  buildShopList();
  scheduleCostUpdate();
  setStatus("Shopping list cleared.");
  saveCurrentMenu();
});

document.getElementById("clearBtn").addEventListener("click", () => {
  const menuData = activeMenuData();
  menuData.week = emptyWeek();
  buildGrid();
  setStatus("Week cleared.");
  saveCurrentMenu();
});

// ===== API KEY UI =====
function refreshKeyState() {
  document.getElementById("keyState").textContent = getApiKey() ? "· saved" : "· missing";
}
document.getElementById("keySave").addEventListener("click", async () => {
  const input = document.getElementById("keyInput");
  const msg = document.getElementById("keyMsg");
  const v = input.value.trim();
  if (!v) { msg.textContent = "Paste a key first."; return; }
  localStorage.setItem("gemini-key", v);
  localStorage.removeItem("gemini-models");
  msg.textContent = "Testing the key…";
  try {
    await askGemini('Reply with the JSON array ["ok"].', { temperature: 0 });
    msg.textContent = "The key works ✓ (model: " + lastModelUsed + ")";
    input.value = "";
  } catch (e) {
    msg.textContent = "Problem with the key: " + e.message;
  }
  refreshKeyState();
});
document.getElementById("keyRemove").addEventListener("click", () => {
  localStorage.removeItem("gemini-key");
  localStorage.removeItem("gemini-models");
  document.getElementById("keyMsg").textContent = "Key removed from this browser.";
  refreshKeyState();
});
refreshKeyState();
if (PROXY_URL) {
  document.getElementById("keyBox").style.display = "none";
} else if (!getApiKey()) {
  document.getElementById("keyBox").open = true;
  document.getElementById("keyMsg").textContent = "Paste your free Gemini key to enable ingredients, suggestions and prices.";
}

// ===== INIT =====
async function init() {
  state = {
    profiles: [], activeId: null, data: {},
    sharedMenus: [], activeSharedMenuId: null, sharedMenuData: {}, sharedMenuUnsubscribes: {},
    claimedUsername: null, isClaimingUsername: false, pendingClaimUid: null
  };

  // Firebase config is injected at build time from GitHub Secrets
  const firebaseReady = await initFirebase();

  if (!firebaseReady) {
    applyLoadedOrDefault(loadFromLocal(), "Luca");
    setStatus("Data is saved in this browser (offline mode).");
    renderAll();
  }

  window.addEventListener("beforeunload", saveCurrentMenu);
}

setInterval(() => {
  const fresh = getTodayIdx();
  if (fresh !== todayIdx) {
    todayIdx = fresh;
    buildGrid();
  }
}, 60000);

// Helper for offline fallback
function applyLoadedOrDefault(loaded, defaultName) {
  if (loaded && Array.isArray(loaded.profiles) && loaded.profiles.length) {
    state.profiles = loaded.profiles;
    state.data = loaded.data || {};
    state.sharedMenus = loaded.sharedMenus || [];
    state.activeId = loaded.activeId && state.data[loaded.activeId] ? loaded.activeId : state.profiles[0].id;
    state.activeSharedMenuId = loaded.activeSharedMenuId || null;
    state.profiles.forEach(p => { if (!state.data[p.id]) state.data[p.id] = emptyProfileData(); });
  } else {
    const id = makeId();
    state.profiles = [{ id, name: defaultName }];
    state.data = { [id]: emptyProfileData() };
    state.sharedMenus = [];
    state.activeId = id;
    state.activeSharedMenuId = null;
  }
}

function setStatus(text) {
  document.getElementById("status").textContent = text;
  const el = document.getElementById("shopStatus");
  if (el) el.textContent = text;
}
function showNotice(html) {
  const n = document.getElementById("notice");
  n.style.display = "block";
  n.innerHTML = html;
}

// Auto-init if not loaded via setup screen (e.g. direct access with config already present)
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}