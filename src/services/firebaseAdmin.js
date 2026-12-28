import admin from "#firebase-admin";
import { config } from "../config.js";

let app = null;

function getApp() {
  if (app) return app;

  app = admin.initializeApp({
    credential: admin.credential.applicationDefault(),
    projectId: config.firebaseProjectId,
  });

  return app;
}

function firebaseAuth() {
  return admin.auth(getApp());
}

export async function verifyIdToken(idToken) {
  const decoded = await firebaseAuth().verifyIdToken(idToken);

  return {
    uid: decoded.uid,
    email: decoded.email ?? null,
    emailVerified: decoded.email_verified === true,
  };
}

export async function getAuthUserByEmail(email) {
  try {
    return await firebaseAuth().getUserByEmail(email);
  } catch (error) {
    if (error?.code === "auth/user-not-found") return null;
    throw error;
  }
}

export async function createManagedAuthUser({ email, password }) {
  return firebaseAuth().createUser({
    email,
    password,
    emailVerified: false,
    disabled: false,
  });
}

export async function deleteManagedAuthUser(uid) {
  return firebaseAuth().deleteUser(uid);
}