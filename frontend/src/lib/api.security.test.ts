import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  isSafeMediaScheme,
  isTrustedApiUrl,
  isProtectedLocalMediaUrl,
  extractExplicitMediaId,
  getMediaUrl,
} from "./api";

describe("Frontend Media Utility Security Tests", () => {
  test("isSafeMediaScheme rejects unsafe schemes and allows safe schemes", () => {
    assert.equal(isSafeMediaScheme("https://api.kyrazam.com/public/uploads/products/a.png"), true);
    assert.equal(isSafeMediaScheme("http://localhost:8000/public/uploads/products/a.png"), true);
    assert.equal(isSafeMediaScheme("/public/uploads/products/a.png"), true);
    assert.equal(isSafeMediaScheme("blob:https://app.kyrazam.com/1234"), true);
    assert.equal(isSafeMediaScheme("data:image/png;base64,abc"), true);

    assert.equal(isSafeMediaScheme("javascript:alert(1)"), false);
    assert.equal(isSafeMediaScheme("JAVASCRIPT:alert(1)"), false);
    assert.equal(isSafeMediaScheme("vbscript:msgbox(1)"), false);
    assert.equal(isSafeMediaScheme("data:text/html,<script>alert(1)</script>"), false);
    assert.equal(isSafeMediaScheme(""), false);
  });

  test("isTrustedApiUrl prevents misleading hostnames, userinfo, and external origins", () => {
    // Default API base URL in Node test env is http://localhost:8000
    assert.equal(isTrustedApiUrl("/public/uploads/expenses/receipt.png"), true);
    assert.equal(isTrustedApiUrl("http://localhost:8000/public/uploads/expenses/receipt.png"), true);

    // Untrusted external origins / spoofing tricks
    assert.equal(isTrustedApiUrl("https://evil.example.com/public/uploads/expenses/receipt.png"), false);
    assert.equal(isTrustedApiUrl("http://localhost:8000.evil.com/steal"), false);
    assert.equal(isTrustedApiUrl("http://localhost:8000@evil.com/steal"), false);
    assert.equal(isTrustedApiUrl("//evil.com/steal"), false);
    assert.equal(isTrustedApiUrl("https://kyra-zam-media-prod.s3.ap-south-1.amazonaws.com/key"), false);
  });

  test("isProtectedLocalMediaUrl accurately classifies confidential vs public paths", () => {
    assert.equal(isProtectedLocalMediaUrl("/public/uploads/invoice-orders/io-1.pdf"), true);
    assert.equal(isProtectedLocalMediaUrl("/public/uploads/expenses/exp-1.png"), true);
    assert.equal(isProtectedLocalMediaUrl("/public/uploads/assets/invoices/inv-1.pdf"), true);
    assert.equal(isProtectedLocalMediaUrl("/public/uploads/payments/pay-1.png"), true);
    assert.equal(isProtectedLocalMediaUrl("/public/uploads/reports/pax-1.pdf"), true);
    assert.equal(isProtectedLocalMediaUrl("/public/uploads/po-attachments/po-1.pdf"), true);
    assert.equal(isProtectedLocalMediaUrl("/public/uploads/documents/doc-1.pdf"), true);
    assert.equal(isProtectedLocalMediaUrl("http://localhost:8000/public/uploads/expenses/exp-1.png?v=1"), true);

    // Public catalog / non-invoice asset images
    assert.equal(isProtectedLocalMediaUrl("/public/uploads/products/prod-1.png"), false);
    assert.equal(isProtectedLocalMediaUrl("/public/uploads/assets/asset-1.png"), false);
    // Untrusted external URL with similar path must NOT be treated as trusted protected local media
    assert.equal(isProtectedLocalMediaUrl("https://evil.com/public/uploads/expenses/exp-1.png"), false);
  });

  test("extractExplicitMediaId rejects broad UUID substrings inside filenames", () => {
    const uuid = "123e4567-e89b-12d3-a456-426614174000";
    assert.equal(extractExplicitMediaId(uuid), uuid);
    assert.equal(extractExplicitMediaId(`/media/${uuid}`), uuid);
    assert.equal(extractExplicitMediaId(`/media/${uuid}/file`), uuid);
    assert.equal(extractExplicitMediaId(`/media/${uuid}/access`), uuid);
    assert.equal(extractExplicitMediaId(`http://localhost:8000/media/${uuid}/file?x=1`), uuid);

    // Must NOT match UUIDs embedded inside legacy filenames or untrusted domains
    assert.equal(extractExplicitMediaId(`/public/uploads/expenses/expense-proof-${uuid}.png`), null);
    assert.equal(extractExplicitMediaId(`/public/uploads/invoice-orders/io-doc-${uuid}.pdf`), null);
    assert.equal(extractExplicitMediaId(`https://evil.com/media/${uuid}/file`), null);
  });

  test("getMediaUrl preserves public URLs and blocks unsafe schemes", () => {
    assert.equal(
      getMediaUrl("/public/uploads/products/sample.png"),
      "http://localhost:8000/public/uploads/products/sample.png"
    );
    assert.equal(getMediaUrl("javascript:alert(1)"), "");
    assert.equal(getMediaUrl(null), "");
  });
});
