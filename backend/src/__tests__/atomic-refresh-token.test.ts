import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import fastifyJwt from "@fastify/jwt";
import bcrypt from "bcryptjs";
import { prisma } from "../prisma";
import { authRoutes } from "../routes/auth";
import type {} from "../plugins/auth";

interface TokenRow {
  id: string;
  tokenHash: string;
  userId: string;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
}

interface UserRow {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  roles: string[];
  isActive: boolean;
}

/**
 * In-memory transactional Prisma stub enforcing per-user serialization (simulating pg_advisory_xact_lock)
 * and full rollback when a transaction callback throws.
 */
function createMockPrismaState() {
  const users = new Map<string, UserRow>();
  let tokens: TokenRow[] = [];
  let seq = 1;
  let failNextCreate = false;
  const userLocks = new Map<string, Promise<void>>();

  async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = userLocks.get(key) || Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    userLocks.set(key, prev.then(() => next));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  function makeRepo(getTokens: () => TokenRow[], setTokens: (t: TokenRow[]) => void) {
    return {
      user: {
        findUnique: async ({ where }: any) => {
          if (where.id) return users.get(where.id) || null;
          if (where.email) {
            for (const u of users.values()) {
              if (u.email === where.email) return u;
            }
          }
          return null;
        },
      },
      refreshToken: {
        create: async ({ data }: any) => {
          if (failNextCreate) {
            failNextCreate = false;
            throw new Error("Simulated DB failure creating replacement refresh token");
          }
          const row: TokenRow = {
            id: `tok-${seq++}`,
            tokenHash: data.tokenHash,
            userId: data.userId,
            expiresAt: new Date(data.expiresAt),
            revokedAt: null,
            createdAt: new Date(),
          };
          setTokens([...getTokens(), row]);
          return row;
        },
        findMany: async ({ where, orderBy, take }: any) => {
          let list = getTokens().filter((t) => {
            if (where.userId && t.userId !== where.userId) return false;
            if (where.revokedAt === null && t.revokedAt !== null) return false;
            if (where.revokedAt?.not === null && t.revokedAt === null) return false;
            if (where.expiresAt?.gt && !(t.expiresAt > where.expiresAt.gt)) return false;
            return true;
          });
          if (orderBy?.createdAt === "desc") {
            list = [...list].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
          }
          if (typeof take === "number") {
            list = list.slice(0, take);
          }
          return list;
        },
        updateMany: async ({ where, data }: any) => {
          let count = 0;
          const updated = getTokens().map((t) => {
            if (where.id && t.id !== where.id) return t;
            if (where.userId && t.userId !== where.userId) return t;
            if (where.revokedAt === null && t.revokedAt !== null) return t;
            if (where.expiresAt?.gt && !(t.expiresAt > where.expiresAt.gt)) return t;
            count++;
            return { ...t, revokedAt: data.revokedAt ? new Date(data.revokedAt) : t.revokedAt };
          });
          setTokens(updated);
          return { count };
        },
      },
    };
  }

  const baseRepo = makeRepo(
    () => tokens,
    (next) => {
      tokens = next;
    }
  );

  const $transaction = async <T>(fn: (tx: any) => Promise<T>): Promise<T> => {
    let txLockKey: string | null = null;
    let releaseLock: (() => void) | null = null;
    let snapshot: TokenRow[] = tokens.map((t) => ({ ...t }));
    let working: TokenRow[] = tokens.map((t) => ({ ...t }));

    const tx: any = {
      ...makeRepo(
        () => working,
        (next) => {
          working = next;
        }
      ),
      $executeRaw: async (_strings: TemplateStringsArray, ...values: any[]) => {
        const key = String(values[0] ?? "global");
        txLockKey = key;
        const prev = userLocks.get(key) || Promise.resolve();
        const next = new Promise<void>((resolve) => {
          releaseLock = resolve;
        });
        userLocks.set(key, prev.then(() => next));
        await prev;
        // Refresh working snapshot AFTER acquiring the lock (matches PostgreSQL READ COMMITTED)
        snapshot = tokens.map((t) => ({ ...t }));
        working = tokens.map((t) => ({ ...t }));
        return 1;
      },
    };

    try {
      const result = await fn(tx);
      tokens = working;
      return result;
    } catch (err) {
      // Roll back to pre-transaction snapshot
      tokens = snapshot;
      throw err;
    } finally {
      if (txLockKey && releaseLock) {
        (releaseLock as () => void)();
      }
    }
  };

  return {
    users,
    getTokens: () => tokens,
    setTokens: (next: TokenRow[]) => {
      tokens = next;
    },
    setFailNextCreate: (val: boolean) => {
      failNextCreate = val;
    },
    withLock,
    prismaPatch: {
      user: baseRepo.user,
      refreshToken: baseRepo.refreshToken,
      $transaction,
    },
  };
}

describe("Atomic Refresh Token Security Hardening", () => {
  let state: ReturnType<typeof createMockPrismaState>;
  let origUser: any;
  let origRefreshToken: any;
  let origTransaction: any;
  let app: any;

  const userId = "user-atomic-1";
  const userEmail = "atomic-test@kyrazam.local";
  const userPassword = "StrongTestPassword!123";

  beforeEach(async () => {
    state = createMockPrismaState();
    const passwordHash = await bcrypt.hash(userPassword, 4);
    state.users.set(userId, {
      id: userId,
      name: "Atomic Test User",
      email: userEmail,
      passwordHash,
      roles: ["ADMIN"],
      isActive: true,
    });

    origUser = (prisma as any).user;
    origRefreshToken = (prisma as any).refreshToken;
    origTransaction = (prisma as any).$transaction;

    (prisma as any).user = state.prismaPatch.user;
    (prisma as any).refreshToken = state.prismaPatch.refreshToken;
    (prisma as any).$transaction = state.prismaPatch.$transaction;

    app = Fastify({ logger: false });
    await app.register(fastifyJwt, { secret: "test-atomic-refresh-jwt-secret-key-0001" });
    app.decorate("authenticate", async () => {});
    await app.register(authRoutes, { prefix: "/auth" });
    await app.ready();
  });

  afterEach(async () => {
    (prisma as any).user = origUser;
    (prisma as any).refreshToken = origRefreshToken;
    (prisma as any).$transaction = origTransaction;
    await app.close();
  });

  async function login(): Promise<{ accessToken: string; refreshToken: string }> {
    const res = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: userEmail, password: userPassword },
    });
    assert.equal(res.statusCode, 200);
    return res.json();
  }

  test("1. Normal login and sequential refresh-token rotation", async () => {
    const first = await login();
    assert.ok(first.accessToken);
    assert.ok(first.refreshToken.startsWith(`${userId}:`));

    const r1 = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken: first.refreshToken },
    });
    assert.equal(r1.statusCode, 200);
    const second = r1.json();
    assert.notEqual(second.refreshToken, first.refreshToken);

    const r2 = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken: second.refreshToken },
    });
    assert.equal(r2.statusCode, 200);
    const third = r2.json();
    assert.notEqual(third.refreshToken, second.refreshToken);
  });

  test("2. Two simultaneous refresh requests: exactly one succeeds", async () => {
    const { refreshToken } = await login();
    const [a, b] = await Promise.all([
      app.inject({ method: "POST", url: "/auth/refresh", payload: { refreshToken } }),
      app.inject({ method: "POST", url: "/auth/refresh", payload: { refreshToken } }),
    ]);
    const codes = [a.statusCode, b.statusCode].sort();
    assert.deepEqual(codes, [200, 401]);
    assert.equal(state.getTokens().filter((t) => t.revokedAt === null).length, 1);
  });

  test("3. Ten simultaneous refresh requests: maximum one succeeds", async () => {
    const { refreshToken } = await login();
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        app.inject({ method: "POST", url: "/auth/refresh", payload: { refreshToken } })
      )
    );
    const okCount = results.filter((r) => r.statusCode === 200).length;
    const unauthCount = results.filter((r) => r.statusCode === 401).length;
    assert.equal(okCount, 1);
    assert.equal(unauthCount, 9);
    assert.equal(state.getTokens().filter((t) => t.revokedAt === null).length, 1);
  });

  test("4. Old refresh-token replay triggers full session revocation", async () => {
    const first = await login();
    const r1 = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken: first.refreshToken },
    });
    assert.equal(r1.statusCode, 200);
    const second = r1.json();

    // Replay the already-revoked first token
    const replay = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken: first.refreshToken },
    });
    assert.equal(replay.statusCode, 401);
    assert.match(replay.json().error, /reuse detected/i);

    // Newly rotated second token must now ALSO be revoked
    assert.equal(state.getTokens().filter((t) => t.revokedAt === null).length, 0);

    const r2 = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken: second.refreshToken },
    });
    assert.equal(r2.statusCode, 401);
  });

  test("5. Concurrent logout and refresh cannot both succeed", async () => {
    const { refreshToken } = await login();
    const [logoutRes, refreshRes] = await Promise.all([
      app.inject({ method: "POST", url: "/auth/logout", payload: { refreshToken } }),
      app.inject({ method: "POST", url: "/auth/refresh", payload: { refreshToken } }),
    ]);
    assert.equal(logoutRes.statusCode, 200);
    // Either refresh won (200) and logout saw it revoked (leaving 1 new token),
    // OR logout won (revoking original) and refresh got 401 (leaving 0 active tokens).
    const activeCount = state.getTokens().filter((t) => t.revokedAt === null).length;
    if (refreshRes.statusCode === 200) {
      assert.equal(activeCount, 1);
    } else {
      assert.equal(refreshRes.statusCode, 401);
      assert.equal(activeCount, 0);
    }
  });

  test("6. Inactive user refresh is rejected without consuming token", async () => {
    const { refreshToken } = await login();
    const u = state.users.get(userId)!;
    u.isActive = false;

    const res = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken },
    });
    assert.equal(res.statusCode, 401);
    assert.equal(state.getTokens().filter((t) => t.revokedAt === null).length, 1);
  });

  test("7. Expired refresh token is rejected", async () => {
    const { refreshToken } = await login();
    state.setTokens(
      state.getTokens().map((t) => ({
        ...t,
        expiresAt: new Date(Date.now() - 60_000),
      }))
    );

    const res = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken },
    });
    assert.equal(res.statusCode, 401);
  });

  test("8. Replacement creation failure rolls back token consumption", async () => {
    const { refreshToken } = await login();
    state.setFailNextCreate(true);

    const failedRes = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken },
    });
    assert.equal(failedRes.statusCode, 500);

    // Original token must STILL be active because the transaction rolled back!
    assert.equal(state.getTokens().filter((t) => t.revokedAt === null).length, 1);

    const retryRes = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken },
    });
    assert.equal(retryRes.statusCode, 200);
  });
});
