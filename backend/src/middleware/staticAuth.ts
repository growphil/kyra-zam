import { FastifyRequest, FastifyReply } from "fastify";
import path from "path";
import fs from "fs";
import { prisma } from "../prisma";
import { UserRole } from "./rbac";

export interface ProtectedStaticRule {
  prefix: string;
  label: string;
  allowedRoles: UserRole[];
  allowExpenseOwner?: boolean;
}

/**
 * Authoritative access control rules for legacy local static directories under /public/uploads/.
 * ULTRA_ADMIN always retains global access per application RBAC policy.
 */
export const PROTECTED_STATIC_RULES: ProtectedStaticRule[] = [
  {
    prefix: "/public/uploads/invoice-orders",
    label: "invoice order documents",
    allowedRoles: [
      "SUPERADMIN",
      "ADMIN",
      "INVENTORY_MANAGER",
      "PURCHASE_MANAGER",
      "ACCOUNTANT",
      "QC",
      "SUPERVISOR",
    ],
  },
  {
    prefix: "/public/uploads/expenses",
    label: "expense documents",
    allowedRoles: ["SUPERADMIN", "ADMIN", "ACCOUNTANT"],
    allowExpenseOwner: true,
  },
  {
    prefix: "/public/uploads/assets/invoices",
    label: "company asset invoices",
    allowedRoles: ["SUPERADMIN", "ADMIN", "ACCOUNTANT"],
  },
  {
    prefix: "/public/uploads/payments",
    label: "payment proofs",
    allowedRoles: [
      "SUPERADMIN",
      "ADMIN",
      "ACCOUNTANT",
      "SALES_EXECUTIVE",
      "PURCHASE_MANAGER",
    ],
  },
  {
    prefix: "/public/uploads/reports",
    label: "quality and test reports",
    allowedRoles: [
      "SUPERADMIN",
      "ADMIN",
      "PAX_TEST_ENGINEER",
      "TEST_ENGINEER",
      "SUPERVISOR",
      "QC",
    ],
  },
  {
    prefix: "/public/uploads/po-attachments",
    label: "purchase order attachments",
    allowedRoles: [
      "SUPERADMIN",
      "ADMIN",
      "INVENTORY_MANAGER",
      "PURCHASE_MANAGER",
      "ACCOUNTANT",
      "SUPERVISOR",
      "QC",
    ],
  },
  {
    prefix: "/public/uploads/documents",
    label: "confidential documents",
    allowedRoles: [
      "SUPERADMIN",
      "ADMIN",
      "ACCOUNTANT",
      "PURCHASE_MANAGER",
      "INVENTORY_MANAGER",
      "SUPERVISOR",
      "QC",
      "HR_PAYROLL",
    ],
  },
];

export interface NormalizedPublicPath {
  valid: boolean;
  error?: string;
  normalizedPath?: string;
  isPublicRoute?: boolean;
}

/**
 * Strictly normalize and validate a request URL path for static file access control.
 * Rejects malformed encoding, double encoding, null bytes, backslashes, and dot-segment traversal.
 */
export function normalizeStaticRequestPath(rawUrl: string): NormalizedPublicPath {
  if (!rawUrl || typeof rawUrl !== "string") {
    return { valid: false, error: "Invalid request path" };
  }

  // Strip query string and fragment
  const qIdx = rawUrl.indexOf("?");
  const hIdx = rawUrl.indexOf("#");
  let endIdx = rawUrl.length;
  if (qIdx !== -1 && qIdx < endIdx) endIdx = qIdx;
  if (hIdx !== -1 && hIdx < endIdx) endIdx = hIdx;
  const rawPath = rawUrl.slice(0, endIdx);

  // Reject raw null bytes and backslashes before decoding
  if (rawPath.includes("\0") || rawPath.includes("\\")) {
    return { valid: false, error: "Malformed request path" };
  }

  const lowerRaw = rawPath.toLowerCase();
  if (lowerRaw.includes("%00") || lowerRaw.includes("%5c")) {
    return { valid: false, error: "Malformed request path" };
  }

  // Decode once
  let decodedOnce: string;
  try {
    decodedOnce = decodeURIComponent(rawPath);
  } catch {
    return { valid: false, error: "Malformed percent-encoding in request path" };
  }

  // Reject null bytes / backslashes after decoding
  if (decodedOnce.includes("\0") || decodedOnce.includes("\\")) {
    return { valid: false, error: "Malformed request path" };
  }

  // Reject double-encoding tricks (e.g. %252f, %252e)
  if (decodedOnce.includes("%")) {
    try {
      const decodedTwice = decodeURIComponent(decodedOnce);
      if (decodedTwice !== decodedOnce) {
        return { valid: false, error: "Double-encoded request path is not permitted" };
      }
    } catch {
      return { valid: false, error: "Malformed encoding in request path" };
    }
  }

  // Collapse repeated slashes
  const collapsed = decodedOnce.replace(/\/+/g, "/");

  // Only inspect paths under /public (case-insensitive)
  const lowerCollapsed = collapsed.toLowerCase();
  const isPublicRoute =
    lowerCollapsed === "/public" || lowerCollapsed.startsWith("/public/");

  if (!isPublicRoute) {
    return { valid: true, isPublicRoute: false, normalizedPath: collapsed };
  }

  // Reject dot-segments (`.` or `..`) inside /public/ requests
  const segments = collapsed.split("/");
  if (segments.some((seg) => seg === "." || seg === "..")) {
    return { valid: false, error: "Path traversal segments are not permitted" };
  }

  const posixNormalized = path.posix.normalize(collapsed);
  if (!posixNormalized.toLowerCase().startsWith("/public")) {
    return { valid: false, error: "Resolved path escapes public root" };
  }

  return {
    valid: true,
    isPublicRoute: true,
    normalizedPath: posixNormalized,
  };
}

/**
 * Find the most specific matching protection rule for a normalized /public/... path.
 */
export function matchProtectedStaticRule(normalizedPath: string): ProtectedStaticRule | null {
  const lower = normalizedPath.toLowerCase();
  for (const rule of PROTECTED_STATIC_RULES) {
    const p = rule.prefix.toLowerCase();
    if (lower === p || lower.startsWith(`${p}/`)) {
      return rule;
    }
  }
  return null;
}

/**
 * If the target file exists on disk, resolve symlinks and verify it neither escapes publicRoot
 * nor points into a protected directory that was bypassed by an alias/symlink.
 */
function resolveEffectivePublicPath(
  publicRoot: string,
  normalizedPath: string
): { escaped: boolean; effectivePath: string } {
  const relPath = normalizedPath.replace(/^\/public\/?/i, "");
  const resolvedRoot = path.resolve(publicRoot);
  const candidate = path.resolve(resolvedRoot, relPath);

  if (candidate !== resolvedRoot && !candidate.startsWith(resolvedRoot + path.sep)) {
    return { escaped: true, effectivePath: normalizedPath };
  }

  if (fs.existsSync(candidate)) {
    try {
      const realRoot = fs.realpathSync(resolvedRoot);
      const realTarget = fs.realpathSync(candidate);
      if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
        return { escaped: true, effectivePath: normalizedPath };
      }
      const realRel = path.relative(realRoot, realTarget).split(path.sep).join("/");
      return { escaped: false, effectivePath: `/public/${realRel}` };
    } catch {
      return { escaped: true, effectivePath: normalizedPath };
    }
  }

  return { escaped: false, effectivePath: normalizedPath };
}

function applyPrivateCacheHeaders(reply: FastifyReply) {
  reply.header("Cache-Control", "private, no-store, no-cache, must-revalidate");
  reply.header("Pragma", "no-cache");
  reply.header("X-Content-Type-Options", "nosniff");
}

/**
 * Creates a Fastify onRequest hook protecting confidential legacy documents under /public/uploads/.
 */
export function createStaticDocumentSecurityHook(publicRoot: string) {
  return async function staticDocumentSecurityHook(
    request: FastifyRequest,
    reply: FastifyReply
  ) {
    const rawRequestUrl = request.raw.url || request.url;
    const parsed = normalizeStaticRequestPath(rawRequestUrl);

    if (!parsed.valid) {
      applyPrivateCacheHeaders(reply);
      return reply.code(400).send({ error: parsed.error || "Bad Request" });
    }

    if (!parsed.isPublicRoute || !parsed.normalizedPath) {
      return;
    }

    // Also inspect symlink-resolved effective path when the file exists on disk
    const resolved = resolveEffectivePublicPath(publicRoot, parsed.normalizedPath);
    if (resolved.escaped) {
      applyPrivateCacheHeaders(reply);
      return reply.code(400).send({ error: "Invalid public file path" });
    }

    // Match rule against both requested normalized path and symlink-resolved path
    const rule =
      matchProtectedStaticRule(parsed.normalizedPath) ||
      matchProtectedStaticRule(resolved.effectivePath);

    if (!rule) {
      return;
    }

    // Apply strict private caching headers for all confidential document responses
    applyPrivateCacheHeaders(reply);

    // 1. Verify JWT token
    let tokenPayload: { id?: string; roles?: string[] } | null = null;
    try {
      await request.jwtVerify();
      tokenPayload = request.user as { id?: string; roles?: string[] };
    } catch {
      return reply.code(401).send({
        error: "Unauthorized",
        message: `Authentication required to access ${rule.label}.`,
      });
    }

    if (!tokenPayload?.id) {
      return reply.code(401).send({
        error: "Unauthorized",
        message: "Invalid user token.",
      });
    }

    // 2. Verify live database user status and current DB roles (never trust stale JWT role claims alone)
    const dbUser = await prisma.user.findUnique({
      where: { id: tokenPayload.id },
      select: { id: true, email: true, roles: true, isActive: true },
    });

    if (!dbUser) {
      return reply.code(401).send({
        error: "Unauthorized",
        message: "User session expired or user not found.",
      });
    }

    if (!dbUser.isActive) {
      return reply.code(403).send({
        error: "Forbidden",
        message: "User account is inactive.",
      });
    }

    const currentRoles = dbUser.roles as UserRole[];
    request.user = {
      id: dbUser.id,
      email: dbUser.email,
      roles: currentRoles as any,
    } as any;

    const isUltraAdmin = currentRoles.includes("ULTRA_ADMIN");
    const hasAllowedRole =
      isUltraAdmin || rule.allowedRoles.some((role) => currentRoles.includes(role));

    if (hasAllowedRole) {
      return;
    }

    // 3. Record-level ownership check for expense creators viewing their own attachments
    // Strict full-path match only (prevents filename-only ownership bypass)
    if (rule.allowExpenseOwner) {
      const normalizedFileUrl = resolved.effectivePath;
      const ownedAttachment = await prisma.expenseAttachment.findFirst({
        where: {
          OR: [
            { fileUrl: normalizedFileUrl },
            { fileUrl: parsed.normalizedPath },
          ],
          expense: {
            submittedById: dbUser.id,
          },
        },
        select: { id: true },
      });

      if (ownedAttachment) {
        return;
      }
    }

    return reply.code(403).send({
      error: "Forbidden",
      message: `Access to ${rule.label} is restricted.`,
    });
  };
}
