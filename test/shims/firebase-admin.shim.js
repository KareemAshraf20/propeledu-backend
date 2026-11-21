// TEST-ONLY shim, loaded instead of the real "firebase-admin" package via
// the "#firebase-admin" subpath import when running with
// `node --conditions=test`.
//
// Test tokens use the format "email|uid" (uid optional), e.g.
// "parent@example.com|uid-parent1" — see requireAuth/optionalAuth usage
// in test/integration.test.mjs.
function verifyIdToken(token) {
  const [email, uid] = String(token).split('|');
  if (!email) return Promise.reject(new Error('invalid test token'));
  return Promise.resolve({ uid: uid || `uid-${email}`, email, email_verified: true });
}

const authApi = { verifyIdToken };
const admin = {
  initializeApp: () => ({}),
  credential: { applicationDefault: () => ({}) },
  auth: () => authApi,
};

export default admin;
