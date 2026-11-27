// SHARED FIREBASE CONFIG — Committed for zero-setup local development
// This config is used by everyone. Firebase API keys are public; security via Firestore rules.
// For production deployment, GitHub Actions overwrites this with FIREBASE_CONFIG_JSON secret.
const firebaseConfig = {
  apiKey: "AIzaSyB6R6q-S6XYbwhRu-k1qpbz9iCPhRxexPs",
  authDomain: "menu-a8be0.firebaseapp.com",
  databaseURL: "https://menu-a8be0-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "menu-a8be0",
  storageBucket: "menu-a8be0.firebasestorage.app",
  messagingSenderId: "979205116592",
  appId: "1:979205116592:web:84ce90f97842dcfd80e175",
  measurementId: "G-Y63QHPMJ0S"
};

// Export for use in index.html
window.FIREBASE_CONFIG = firebaseConfig;