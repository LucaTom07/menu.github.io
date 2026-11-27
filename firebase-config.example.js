// This example file is kept for reference.
// The shared firebase-config.js is now committed to the repo for zero-setup local development.
//
// Firebase API keys are designed to be public — security is enforced via:
//   • Firestore security rules (restrict to your app's domain)
//   • Authorized domains in Firebase Console
//   • App Check (optional but recommended)
//   • Budget alerts on the Firebase project
//
// If you want to use your own Firebase project instead:
// 1. Create a firebase-config.js file (it's gitignored locally)
// 2. Add your config from Firebase Console > Project Settings > General > Your apps > Web app
// 3. The local file will override the committed one

// Example structure (DO NOT USE THESE VALUES):
const firebaseConfig = {
  apiKey: "YOUR_API_KEY",
  authDomain: "YOUR_PROJECT.firebaseapp.com",
  databaseURL: "https://YOUR_PROJECT-default-rtdb.REGION.firebasedatabase.app",
  projectId: "YOUR_PROJECT_ID",
  storageBucket: "YOUR_PROJECT.appspot.com",
  messagingSenderId: "YOUR_SENDER_ID",
  appId: "1:YOUR_SENDER_ID:web:YOUR_APP_ID",
  measurementId: "G-XXXXXXXXXX"
};

// Export for use in index.html
window.FIREBASE_CONFIG = firebaseConfig;