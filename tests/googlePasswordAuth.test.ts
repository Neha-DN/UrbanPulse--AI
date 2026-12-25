import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  hashPassword,
  signAccessToken,
  verifyAccessToken,
  verifyPassword,
} from '../server/lib/authCrypto.ts';
import type { VerifiedFirebaseIdentity } from '../server/lib/firebaseAdmin.ts';
import {
  buildGoogleNoPasswordLoginPayload,
  setPasswordForAuthenticatedGoogleUser,
  setPasswordForGoogleAccount,
  type AuthAccountRecord,
  type GooglePasswordDeps,
  type GooglePasswordStore,
} from '../server/services/googlePasswordService.ts';

interface InMemoryHarness {
  users: AuthAccountRecord[];
  sessions: Array<{ jti: string; userId: number; revoked: boolean }>;
  unusedResetTokens: Array<{ userId: number; used: boolean }>;
  audits: Array<{ actorUserId: number; actorRole: string; action: string; entityId: string }>;
  deps: GooglePasswordDeps;
  simulateRaceCondition?: boolean;
}

function createHarness(
  initialUsers: AuthAccountRecord[],
  tokenMap: Record<string, VerifiedFirebaseIdentity | Error>
): InMemoryHarness {
  const harness: InMemoryHarness = {
    users: initialUsers.map((u) => ({ ...u })),
    sessions: initialUsers.map((u) => ({ jti: `old-jti-${u.id}`, userId: u.id, revoked: false })),
    unusedResetTokens: initialUsers.map((u) => ({ userId: u.id, used: false })),
    audits: [],
    deps: {
      getFirebaseProjectId: () => 'urbanpulse-test-proj',
      hashPassword,
      signAccessToken,
      verifyFirebaseIdToken: async (token) => {
        const entry = tokenMap[token];
        if (!entry) {
          const err = new Error('Invalid token');
          (err as Error & { code?: string }).code = 'auth/invalid-id-token';
          throw err;
        }
        if (entry instanceof Error) throw entry;
        return entry;
      },
      runInTransaction: async (fn) => {
        const store: GooglePasswordStore = {
          findByFirebaseUid: async (uid) =>
            harness.users.find((u) => u.firebaseUid === uid) ?? null,
          findByEmail: async (email) =>
            harness.users.find((u) => u.email.toLowerCase() === email.toLowerCase()) ?? null,
          findById: async (id) => harness.users.find((u) => u.id === id) ?? null,
          setInitialPasswordAtomic: async (input) => {
            if (harness.simulateRaceCondition) return false;
            const user = harness.users.find(
              (u) =>
                u.id === input.userId &&
                u.passwordHash === '' &&
                (u.firebaseUid === null || u.firebaseUid === input.firebaseUid)
            );
            if (!user) return false;
            user.firebaseUid = input.firebaseUid;
            user.passwordHash = input.passwordHash;
            user.tokenVersion = input.nextTokenVersion;
            user.emailVerified = input.emailVerified;
            return true;
          },
          revokeAllUserSessions: async (userId) => {
            for (const s of harness.sessions) {
              if (s.userId === userId) s.revoked = true;
            }
          },
          invalidateUnusedResetTokens: async (userId) => {
            for (const t of harness.unusedResetTokens) {
              if (t.userId === userId) t.used = true;
            }
          },
          createSession: async (input) => {
            harness.sessions.push({ jti: input.jti, userId: input.userId, revoked: false });
          },
          writeAuditLog: async (input) => {
            harness.audits.push({
              actorUserId: input.actorUserId,
              actorRole: input.actorRole,
              action: input.action,
              entityId: input.entityId,
            });
          },
        };
        return fn(store);
      },
    },
  };
  return harness;
}

describe('buildGoogleNoPasswordLoginPayload', () => {
  it('returns GOOGLE_ACCOUNT_NO_PASSWORD with safe metadata only', () => {
    const payload = buildGoogleNoPasswordLoginPayload(true);
    assert.equal(payload.error, 'GOOGLE_ACCOUNT_NO_PASSWORD');
    assert.equal(payload.canSetPassword, true);
    assert.equal(payload.authProvider, 'GOOGLE');
    assert.ok(payload.message.includes('Create Password'));
    assert.equal('firebaseUid' in payload, false);
    assert.equal('role' in payload, false);
    assert.equal('passwordHash' in payload, false);
  });
});

describe('setPasswordForGoogleAccount', () => {
  it('sets bcrypt password, preserves id/role/firebaseUid, revokes old sessions, and enables dual login', async () => {
    const harness = createHarness(
      [
        {
          id: 42,
          firebaseUid: 'fb-uid-42',
          email: 'citizen@example.com',
          passwordHash: '',
          tokenVersion: 1,
          role: 'CITIZEN',
          isActive: true,
          emailVerified: true,
        },
      ],
      {
        'valid-google-token': {
          uid: 'fb-uid-42',
          email: 'Citizen@Example.com',
          emailVerified: true,
          name: 'Asha',
          picture: null,
          signInProvider: 'google.com',
        },
      }
    );

    const res = await setPasswordForGoogleAccount(harness.deps, {
      idToken: 'valid-google-token',
      newPassword: 'StrongPassword!99',
      expectedRole: 'CITIZEN',
      expectedEmail: 'citizen@example.com',
      userAgent: 'node-test',
      ipAddress: '127.0.0.1',
    });

    assert.equal(res.ok, true);
    if (!res.ok) return;

    assert.equal(res.userId, 42);
    assert.equal(res.role, 'CITIZEN');
    assert.equal(res.linkedGoogleAccount, false);
    assert.equal(harness.users.length, 1);

    const updated = harness.users[0];
    assert.equal(updated.id, 42);
    assert.equal(updated.role, 'CITIZEN');
    assert.equal(updated.firebaseUid, 'fb-uid-42');
    assert.equal(updated.tokenVersion, 2);
    assert.notEqual(updated.passwordHash, 'StrongPassword!99');
    assert.ok(updated.passwordHash.startsWith('$2'));

    // Email/password login succeeds on the same account
    assert.equal(await verifyPassword('StrongPassword!99', updated.passwordHash), true);
    assert.equal(await verifyPassword('WrongPassword!11', updated.passwordHash), false);

    // JWT reflects updated tokenVersion and exact role/id
    const decoded = verifyAccessToken(res.token);
    assert.equal(decoded.sub, '42');
    assert.equal(decoded.role, 'CITIZEN');
    assert.equal(decoded.tv, 2);

    // Old session revoked, new session active, unused reset token invalidated, audit written
    assert.equal(harness.sessions[0].revoked, true);
    assert.equal(harness.sessions[1].revoked, false);
    assert.equal(harness.unusedResetTokens[0].used, true);
    assert.equal(harness.audits[0].action, 'GOOGLE_PASSWORD_CREATED');
  });

  it('rejects email-only password setup without a Firebase ID token', async () => {
    const harness = createHarness(
      [
        {
          id: 1,
          firebaseUid: 'fb-1',
          email: 'user@example.com',
          passwordHash: '',
          tokenVersion: 0,
          role: 'CITIZEN',
          isActive: true,
          emailVerified: true,
        },
      ],
      {}
    );

    const res = await setPasswordForGoogleAccount(harness.deps, {
      idToken: '   ',
      newPassword: 'StrongPassword!99',
      expectedEmail: 'user@example.com',
      userAgent: null,
      ipAddress: null,
    });

    assert.equal(res.ok, false);
    if (res.ok) return;
    assert.equal(res.status, 401);
    assert.equal(res.error, 'MISSING_FIREBASE_TOKEN');
    assert.equal(harness.users[0].passwordHash, '');
  });

  it('rejects unverified Google email claims', async () => {
    const harness = createHarness(
      [
        {
          id: 1,
          firebaseUid: null,
          email: 'user@example.com',
          passwordHash: '',
          tokenVersion: 0,
          role: 'CITIZEN',
          isActive: true,
          emailVerified: false,
        },
      ],
      {
        'unverified-token': {
          uid: 'fb-new',
          email: 'user@example.com',
          emailVerified: false,
          name: 'Unverified',
          picture: null,
          signInProvider: 'google.com',
        },
      }
    );

    const res = await setPasswordForGoogleAccount(harness.deps, {
      idToken: 'unverified-token',
      newPassword: 'StrongPassword!99',
      userAgent: null,
      ipAddress: null,
    });

    assert.equal(res.ok, false);
    if (res.ok) return;
    assert.equal(res.status, 403);
    assert.equal(res.error, 'UNVERIFIED_GOOGLE_EMAIL');
    assert.equal(harness.users[0].firebaseUid, null);
    assert.equal(harness.users[0].passwordHash, '');
  });

  it('rejects GOOGLE_EMAIL_MISMATCH when verified Google account differs from entered email', async () => {
    const harness = createHarness(
      [
        {
          id: 1,
          firebaseUid: 'fb-a',
          email: 'alice@example.com',
          passwordHash: '',
          tokenVersion: 0,
          role: 'CITIZEN',
          isActive: true,
          emailVerified: true,
        },
      ],
      {
        'bob-token': {
          uid: 'fb-b',
          email: 'bob@example.com',
          emailVerified: true,
          name: 'Bob',
          picture: null,
          signInProvider: 'google.com',
        },
      }
    );

    const res = await setPasswordForGoogleAccount(harness.deps, {
      idToken: 'bob-token',
      newPassword: 'StrongPassword!99',
      expectedEmail: 'alice@example.com',
      userAgent: null,
      ipAddress: null,
    });

    assert.equal(res.ok, false);
    if (res.ok) return;
    assert.equal(res.status, 409);
    assert.equal(res.error, 'GOOGLE_EMAIL_MISMATCH');
  });

  it('links an unlinked passwordless account by verified email and prevents conflicting UID takeover', async () => {
    const harness = createHarness(
      [
        {
          id: 10,
          firebaseUid: null,
          email: 'existing@example.com',
          passwordHash: '',
          tokenVersion: 0,
          role: 'WORKER',
          isActive: true,
          emailVerified: false,
        },
      ],
      {
        'good-token': {
          uid: 'fb-10',
          email: 'existing@example.com',
          emailVerified: true,
          name: 'Worker',
          picture: null,
          signInProvider: 'google.com',
        },
      }
    );

    const linked = await setPasswordForGoogleAccount(harness.deps, {
      idToken: 'good-token',
      newPassword: 'WorkerPassword!1',
      expectedRole: 'WORKER',
      userAgent: null,
      ipAddress: null,
    });
    assert.equal(linked.ok, true);
    if (!linked.ok) return;
    assert.equal(linked.linkedGoogleAccount, true);
    assert.equal(linked.role, 'WORKER');
    assert.equal(harness.users[0].firebaseUid, 'fb-10');
    assert.equal(harness.audits[0].action, 'GOOGLE_LINKED_AND_PASSWORD_CREATED');

    // Conflicting UID takeover attempt on another account
    const conflictHarness = createHarness(
      [
        {
          id: 11,
          firebaseUid: 'fb-owner',
          email: 'victim@example.com',
          passwordHash: '',
          tokenVersion: 0,
          role: 'CITIZEN',
          isActive: true,
          emailVerified: true,
        },
      ],
      {
        'attacker-token': {
          uid: 'fb-attacker',
          email: 'victim@example.com',
          emailVerified: true,
          name: 'Attacker',
          picture: null,
          signInProvider: 'google.com',
        },
      }
    );
    const conflict = await setPasswordForGoogleAccount(conflictHarness.deps, {
      idToken: 'attacker-token',
      newPassword: 'AttackPassword!1',
      userAgent: null,
      ipAddress: null,
    });
    assert.equal(conflict.ok, false);
    if (conflict.ok) return;
    assert.equal(conflict.status, 409);
    assert.equal(conflict.error, 'ACCOUNT_LINK_CONFLICT');
    assert.equal(conflictHarness.users[0].passwordHash, '');
  });

  it('prevents overwriting an existing password and blocks concurrent race conditions', async () => {
    const existingHash = await hashPassword('OriginalPass!123');
    const harness = createHarness(
      [
        {
          id: 7,
          firebaseUid: 'fb-7',
          email: 'haspass@example.com',
          passwordHash: existingHash,
          tokenVersion: 1,
          role: 'CITIZEN',
          isActive: true,
          emailVerified: true,
        },
      ],
      {
        'tok-7': {
          uid: 'fb-7',
          email: 'haspass@example.com',
          emailVerified: true,
          name: 'Has Pass',
          picture: null,
          signInProvider: 'google.com',
        },
      }
    );

    const overwrite = await setPasswordForGoogleAccount(harness.deps, {
      idToken: 'tok-7',
      newPassword: 'NewOverwritePass!1',
      userAgent: null,
      ipAddress: null,
    });
    assert.equal(overwrite.ok, false);
    if (overwrite.ok) return;
    assert.equal(overwrite.status, 409);
    assert.equal(overwrite.error, 'PASSWORD_ALREADY_SET');
    assert.equal(await verifyPassword('OriginalPass!123', harness.users[0].passwordHash), true);

    const raceHarness = createHarness(
      [
        {
          id: 8,
          firebaseUid: 'fb-8',
          email: 'race@example.com',
          passwordHash: '',
          tokenVersion: 0,
          role: 'CITIZEN',
          isActive: true,
          emailVerified: true,
        },
      ],
      {
        'tok-8': {
          uid: 'fb-8',
          email: 'race@example.com',
          emailVerified: true,
          name: 'Race',
          picture: null,
          signInProvider: 'google.com',
        },
      }
    );
    raceHarness.simulateRaceCondition = true;
    const race = await setPasswordForGoogleAccount(raceHarness.deps, {
      idToken: 'tok-8',
      newPassword: 'RacePassword!1',
      userAgent: null,
      ipAddress: null,
    });
    assert.equal(race.ok, false);
    if (race.ok) return;
    assert.equal(race.status, 409);
    assert.equal(race.error, 'PASSWORD_ALREADY_SET');
  });

  it('never creates new accounts (blocks public admin/worker registration and duplicate accounts)', async () => {
    const harness = createHarness([], {
      'unknown-admin-token': {
        uid: 'fb-unknown',
        email: 'stranger@municipality.gov',
        emailVerified: true,
        name: 'Stranger',
        picture: null,
        signInProvider: 'google.com',
      },
    });

    const res = await setPasswordForGoogleAccount(harness.deps, {
      idToken: 'unknown-admin-token',
      newPassword: 'StrongPassword!99',
      expectedRole: 'ADMINISTRATOR',
      userAgent: null,
      ipAddress: null,
    });

    assert.equal(res.ok, false);
    if (res.ok) return;
    assert.equal(res.status, 404);
    assert.equal(res.error, 'ACCOUNT_NOT_FOUND');
    assert.equal(harness.users.length, 0);
  });

  it('rejects disabled accounts and role mismatches', async () => {
    const harness = createHarness(
      [
        {
          id: 21,
          firebaseUid: 'fb-21',
          email: 'disabled@example.com',
          passwordHash: '',
          tokenVersion: 0,
          role: 'CITIZEN',
          isActive: false,
          emailVerified: true,
        },
        {
          id: 22,
          firebaseUid: 'fb-22',
          email: 'citizen22@example.com',
          passwordHash: '',
          tokenVersion: 0,
          role: 'CITIZEN',
          isActive: true,
          emailVerified: true,
        },
      ],
      {
        'tok-21': {
          uid: 'fb-21',
          email: 'disabled@example.com',
          emailVerified: true,
          name: 'Disabled',
          picture: null,
          signInProvider: 'google.com',
        },
        'tok-22': {
          uid: 'fb-22',
          email: 'citizen22@example.com',
          emailVerified: true,
          name: 'Citizen 22',
          picture: null,
          signInProvider: 'google.com',
        },
      }
    );

    const disabledRes = await setPasswordForGoogleAccount(harness.deps, {
      idToken: 'tok-21',
      newPassword: 'StrongPassword!99',
      userAgent: null,
      ipAddress: null,
    });
    assert.equal(disabledRes.ok, false);
    if (!disabledRes.ok) {
      assert.equal(disabledRes.status, 403);
      assert.equal(disabledRes.error, 'ACCOUNT_DISABLED');
    }

    const roleRes = await setPasswordForGoogleAccount(harness.deps, {
      idToken: 'tok-22',
      newPassword: 'StrongPassword!99',
      expectedRole: 'ADMINISTRATOR',
      userAgent: null,
      ipAddress: null,
    });
    assert.equal(roleRes.ok, false);
    if (!roleRes.ok) {
      assert.equal(roleRes.status, 403);
      assert.equal(roleRes.error, 'ROLE_MISMATCH');
      assert.equal(roleRes.actualRole, 'CITIZEN');
    }
  });
});

describe('setPasswordForAuthenticatedGoogleUser', () => {
  it('enforces exact Google account ownership for signed-in users and sets password safely', async () => {
    const harness = createHarness(
      [
        {
          id: 50,
          firebaseUid: 'fb-50',
          email: 'admin50@municipality.gov',
          passwordHash: '',
          tokenVersion: 3,
          role: 'ADMINISTRATOR',
          isActive: true,
          emailVerified: true,
        },
      ],
      {
        'wrong-uid-token': {
          uid: 'fb-other',
          email: 'other@example.com',
          emailVerified: true,
          name: 'Other',
          picture: null,
          signInProvider: 'google.com',
        },
        'owner-token': {
          uid: 'fb-50',
          email: 'admin50@municipality.gov',
          emailVerified: true,
          name: 'Admin 50',
          picture: null,
          signInProvider: 'google.com',
        },
      }
    );

    const mismatch = await setPasswordForAuthenticatedGoogleUser(harness.deps, {
      authenticatedUserId: 50,
      idToken: 'wrong-uid-token',
      newPassword: 'AdminPassword!50',
      userAgent: null,
      ipAddress: null,
    });
    assert.equal(mismatch.ok, false);
    if (!mismatch.ok) {
      assert.equal(mismatch.status, 403);
      assert.equal(mismatch.error, 'GOOGLE_ACCOUNT_MISMATCH');
    }

    const ok = await setPasswordForAuthenticatedGoogleUser(harness.deps, {
      authenticatedUserId: 50,
      idToken: 'owner-token',
      newPassword: 'AdminPassword!50',
      userAgent: 'node-test',
      ipAddress: '127.0.0.1',
    });
    assert.equal(ok.ok, true);
    if (!ok.ok) return;
    assert.equal(ok.userId, 50);
    assert.equal(ok.role, 'ADMINISTRATOR');
    assert.equal(harness.users[0].tokenVersion, 4);
    assert.equal(await verifyPassword('AdminPassword!50', harness.users[0].passwordHash), true);
  });

  it('rejects expired Firebase ID tokens cleanly', async () => {
    const expiredErr = new Error('Token expired');
    (expiredErr as Error & { code?: string }).code = 'auth/id-token-expired';
    const harness = createHarness(
      [
        {
          id: 51,
          firebaseUid: 'fb-51',
          email: 'u51@example.com',
          passwordHash: '',
          tokenVersion: 0,
          role: 'CITIZEN',
          isActive: true,
          emailVerified: true,
        },
      ],
      { 'expired-tok': expiredErr }
    );

    const res = await setPasswordForAuthenticatedGoogleUser(harness.deps, {
      authenticatedUserId: 51,
      idToken: 'expired-tok',
      newPassword: 'StrongPassword!99',
      userAgent: null,
      ipAddress: null,
    });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.status, 401);
      assert.equal(res.error, 'FIREBASE_TOKEN_EXPIRED');
    }
  });
});
