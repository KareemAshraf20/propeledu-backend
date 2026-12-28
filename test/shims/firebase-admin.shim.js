// TEST-ONLY shim, loaded instead of the real "firebase-admin" package via
// the "#firebase-admin" subpath import when running with
// `node --conditions=test`.
//
// Test tokens use "email|uid|unverified" for unverified email;
// omit the third field for verified tokens. E.g.
// "parent@example.com|uid-parent1" — see requireAuth/optionalAuth usage
// in test/integration.test.mjs.
function verifyIdToken(token) {
  const [email, uid, verification] = String(token).split('|');
  if (!email) return Promise.reject(new Error('invalid test token'));
  return Promise.resolve({ uid: uid || `uid-${email}`, email, email_verified: verification !== 'unverified' });
}

const managedUsers = new Map();
let nextManagedId = 0;
const authApi = {
  verifyIdToken,
  async getUserByEmail(email) {
    const user = managedUsers.get(email);
    if (!user) throw Object.assign(new Error('User not found'), { code: 'auth/user-not-found' });
    return { ...user };
  },
  async createUser({ email, emailVerified, disabled }) {
    if (managedUsers.has(email)) throw Object.assign(new Error('Duplicate email'), { code: 'auth/email-already-exists' });
    const user = { uid: `test-managed-${++nextManagedId}-${email}`, email, emailVerified, disabled };
    managedUsers.set(email, user);
    return { ...user };
  },
  async deleteUser(uid) {
    for (const [email, user] of managedUsers) if (user.uid === uid) managedUsers.delete(email);
  },
};
const admin = {
  initializeApp: () => ({}),
  credential: { applicationDefault: () => ({}) },
  auth: () => authApi,
};

export default admin;
