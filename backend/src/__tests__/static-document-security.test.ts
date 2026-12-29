import { test, describe } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import fastifyJwt from "@fastify/jwt";
import fastifyStatic from "@fastify/static";
import path from "path";
import {
  normalizeStaticRequestPath,
  matchProtectedStaticRule,
  createStaticDocumentSecurityHook,
} from "../middleware/staticAuth";

describe("Static Document Security — Normalization & Bypass Protection", () => {
  test("Allows normal public catalog product path", () => {
    const res = normalizeStaticRequestPath("/public/uploads/products/sample.png");
    assert.equal(res.valid, true);
    assert.equal(res.isPublicRoute, true);
    assert.equal(matchProtectedStaticRule(res.normalizedPath!), null);
  });

  test("Allows legitimate percent-encoded spaces and Unicode filenames", () => {
    const spaced = normalizeStaticRequestPath("/public/uploads/products/battery%20pack%20v2.png");
    assert.equal(spaced.valid, true);
    assert.equal(spaced.normalizedPath, "/public/uploads/products/battery pack v2.png");
    assert.equal(matchProtectedStaticRule(spaced.normalizedPath!), null);

    const unicode = normalizeStaticRequestPath("/public/uploads/products/cell%20%E2%80%93%20spec.png");
    assert.equal(unicode.valid, true);
    assert.equal(matchProtectedStaticRule(unicode.normalizedPath!), null);

    const protectedSpaced = normalizeStaticRequestPath("/public/uploads/expenses/my%20receipt.png");
    assert.equal(protectedSpaced.valid, true);
    assert.ok(matchProtectedStaticRule(protectedSpaced.normalizedPath!));
  });

  test("Allows normal company asset image path (non-invoice)", () => {
    const res = normalizeStaticRequestPath("/public/uploads/assets/asset-123.png");
    assert.equal(res.valid, true);
    assert.equal(matchProtectedStaticRule(res.normalizedPath!), null);
  });

  test("Matches all confidential directory prefixes", () => {
    const protectedPaths = [
      "/public/uploads/invoice-orders/io-doc-1.pdf",
      "/public/uploads/expenses/expense-proof-1.png",
      "/public/uploads/assets/invoices/asset-invoice-1.pdf",
      "/public/uploads/payments/pay-1.png",
      "/public/uploads/reports/pax-1.pdf",
      "/public/uploads/po-attachments/po-1.pdf",
      "/public/uploads/documents/doc-1.pdf",
    ];
    for (const p of protectedPaths) {
      const norm = normalizeStaticRequestPath(p);
      assert.equal(norm.valid, true, `Expected valid for ${p}`);
      assert.ok(matchProtectedStaticRule(norm.normalizedPath!), `Expected rule match for ${p}`);
    }
  });

  test("Normalizes percent-encoded letters, repeated slashes, case, and query strings", () => {
    const bypassCases = [
      "/public/uploads/%65xpenses/proof.png",
      "/public/uploads/%69nvoice-orders/inv.pdf",
      "/public//uploads///expenses//proof.png",
      "/PUBLIC/UPLOADS/EXPENSES/proof.png",
      "/public/uploads/invoice-orders/inv.pdf?download=1",
      "/public/uploads/expenses/proof.png#page=1",
      "/public/uploads/assets/%69nvoices/inv.pdf",
    ];
    for (const raw of bypassCases) {
      const norm = normalizeStaticRequestPath(raw);
      assert.equal(norm.valid, true, `Expected normalized valid for ${raw}`);
      assert.ok(matchProtectedStaticRule(norm.normalizedPath!), `Expected rule match for ${raw}`);
    }
  });

  test("Rejects encoding, backslash, null-byte, and traversal bypasses", () => {
    const maliciousCases = [
      "/public/uploads/expenses/%252fproof.png", // double encoding
      "/public/uploads/%2565xpenses/proof.png", // double encoding
      "/public/uploads/products/../expenses/proof.png", // dot-dot traversal
      "/public/uploads/./expenses/proof.png", // dot segment
      "/public/uploads\\expenses\\proof.png", // raw backslash
      "/public/uploads%5cexpenses%5cproof.png", // encoded backslash
      "/public/uploads/expenses/proof.png%00.jpg", // null byte
      "/public/uploads/expenses/%ZZinvalid.png", // malformed percent-encoding
    ];
    for (const raw of maliciousCases) {
      const norm = normalizeStaticRequestPath(raw);
      assert.equal(norm.valid, false, `Expected rejection for ${raw}`);
    }
  });

  test("Fastify hook enforces 401 on anonymous GET/HEAD/Range and 400 on malformed bypasses", async () => {
    const app = Fastify({ logger: false });
    await app.register(fastifyJwt, { secret: "test-secret-for-static-auth-unit-test-only" });

    const publicRoot = path.join(__dirname, "../../public");
    app.addHook("onRequest", createStaticDocumentSecurityHook(publicRoot));
    await app.register(fastifyStatic, {
      root: publicRoot,
      prefix: "/public/",
    });
    await app.ready();

    try {
      // Anonymous GET/HEAD/Range to invoice-orders & expenses & assets/invoices
      for (const req of [
        { method: "GET" as const, url: "/public/uploads/invoice-orders/sample.pdf" },
        { method: "HEAD" as const, url: "/public/uploads/invoice-orders/sample.pdf" },
        { method: "GET" as const, url: "/public/uploads/expenses/sample.png" },
        {
          method: "GET" as const,
          url: "/public/uploads/expenses/sample.png",
          headers: { Range: "bytes=0-100" },
        },
        { method: "GET" as const, url: "/public/uploads/assets/invoices/sample.pdf" },
        { method: "GET" as const, url: "/public/uploads/%65xpenses/sample.png" },
        { method: "GET" as const, url: "/public//uploads//invoice-orders//sample.pdf" },
      ]) {
        const res = await app.inject(req);
        assert.equal(
          res.statusCode,
          401,
          `Expected 401 for ${req.method} ${req.url}, got ${res.statusCode}`
        );
        assert.match(String(res.headers["cache-control"] || ""), /private/i);
      }

      // Malformed / traversal requests -> 400 (or 401 if HTTP parser pre-normalized into protected path)
      for (const url of [
        "/public/uploads/products/../expenses/sample.png",
        "/public/uploads/%2565xpenses/sample.png",
        "/public/uploads%5cexpenses%5csample.png",
        "/public/uploads/expenses/%ZZ.png",
        "/public/uploads/expenses/sample.png%00.jpg",
      ]) {
        const res = await app.inject({ method: "GET", url });
        assert.ok(
          res.statusCode === 400 || res.statusCode === 401,
          `Expected 400 or 401 for ${url}, got ${res.statusCode}`
        );
      }

      // Invalid JWT -> 401
      const invalidTokenRes = await app.inject({
        method: "GET",
        url: "/public/uploads/expenses/sample.png",
        headers: { Authorization: "Bearer invalid.jwt.token" },
      });
      assert.equal(invalidTokenRes.statusCode, 401);

      // Public product image remains accessible without authentication (200 or 404 if missing)
      const publicRes = await app.inject({
        method: "GET",
        url: "/public/uploads/products/product-1792817932581-bt89w1.jpeg",
      });
      assert.equal(publicRes.statusCode, 200);
    } finally {
      await app.close();
    }
  });
});
