import axios from "axios";

/**
 * Dynamically resolves the Backend API base URL.
 * Supports:
 *  1. Explicit NEXT_PUBLIC_API_URL if configured.
 *  2. Auto-detection for VS Code Dev Tunnels (translates -3000 to -8000).
 *  3. Auto-detection for LAN IP / Wi-Fi sharing (e.g., http://192.168.x.x:3000 -> :8000).
 *  4. Fallback to http://localhost:8000 for standard local development.
 */
export function getApiBaseUrl(): string {
  const envUrl = process.env.NEXT_PUBLIC_API_URL?.trim();

  // If NEXT_PUBLIC_API_URL is explicitly configured, always honor it
  if (envUrl) {
    return envUrl.replace(/\/+$/, "");
  }

  // Client-side dynamic host detection for local/staging development
  if (typeof window !== "undefined") {
    const { protocol, hostname } = window.location;

    // A. VS Code / Microsoft Dev Tunnels auto-mapping
    // e.g. https://l19zlb3p-3000.inc1.devtunnels.ms -> https://l19zlb3p-8000.inc1.devtunnels.ms
    if (hostname.includes("devtunnels.ms") && hostname.includes("-3000")) {
      const backendHostname = hostname.replace("-3000", "-8000");
      return `${protocol}//${backendHostname}`;
    }

    // B. Local LAN IPv4 sharing (e.g., 192.168.0.7:3000 -> 192.168.0.7:8000)
    // Only apply for private LAN ranges (192.168.x.x, 10.x.x.x, 172.16-31.x.x)
    const isPrivateLan = /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(hostname);
    if (isPrivateLan) {
      return `${protocol}//${hostname}:8000`;
    }
  }

  return "http://localhost:8000";
}

/**
 * Dynamically resolves the WebSocket URL for live realtime telemetry/sync.
 */
export function getWsBaseUrl(): string {
  const envWs = process.env.NEXT_PUBLIC_WS_URL?.trim();
  if (envWs) {
    return envWs.replace(/\/+$/, "");
  }

  const apiBase = getApiBaseUrl();
  if (apiBase.startsWith("https://")) {
    return apiBase.replace(/^https:\/\//, "wss://");
  } else if (apiBase.startsWith("http://")) {
    return apiBase.replace(/^http:\/\//, "ws://");
  }
  return apiBase.replace(/^http/, "ws");
}

const api = axios.create({
  baseURL: getApiBaseUrl(),
  headers: {
    "Content-Type": "application/json",
  },
});

// Interceptor to ensure token and baseURL are fresh on every client request
api.interceptors.request.use((config) => {
  if (typeof window !== "undefined") {
    config.baseURL = getApiBaseUrl();
    const token = localStorage.getItem("token");
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
  }
  return config;
});

let isRefreshing = false;
let failedQueue: Array<{
  resolve: (value?: unknown) => void;
  reject: (reason?: unknown) => void;
}> = [];

const processQueue = (error: unknown, token: string | null = null) => {
  failedQueue.forEach((prom) => {
    if (error) {
      prom.reject(error);
    } else {
      prom.resolve(token);
    }
  });
  failedQueue = [];
};

let isRedirecting = false;
function triggerSessionExpiredRedirect() {
  if (typeof window === "undefined" || isRedirecting) return;
  if (window.location.pathname.startsWith("/login")) return;
  isRedirecting = true;
  localStorage.removeItem("token");
  localStorage.removeItem("refreshToken");
  localStorage.removeItem("user");
  const currentPath = window.location.pathname + window.location.search;
  window.location.href = `/login?expired=true&callbackUrl=${encodeURIComponent(currentPath)}`;
}

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;
    if (error.response?.status === 401) {
      if (typeof window === "undefined") {
        return Promise.reject(error);
      }

      // If refresh request itself failed with 401, or original request already retried, redirect to login
      if (originalRequest?.url?.includes("/auth/refresh") || originalRequest?._retry) {
        triggerSessionExpiredRedirect();
        return Promise.reject(error);
      }

      const refreshToken = localStorage.getItem("refreshToken");
      if (!refreshToken) {
        triggerSessionExpiredRedirect();
        return Promise.reject(error);
      }

      if (isRefreshing) {
        return new Promise((resolve, reject) => {
          failedQueue.push({ resolve, reject });
        })
          .then((token) => {
            originalRequest.headers.Authorization = `Bearer ${token}`;
            return api(originalRequest);
          })
          .catch((err) => Promise.reject(err));
      }

      originalRequest._retry = true;
      isRefreshing = true;

      try {
        const refreshRes = await axios.post(`${getApiBaseUrl()}/auth/refresh`, {
          refreshToken,
        });

        const { accessToken, refreshToken: newRefreshToken } = refreshRes.data;
        if (accessToken) {
          localStorage.setItem("token", accessToken);
        }
        if (newRefreshToken) {
          localStorage.setItem("refreshToken", newRefreshToken);
        }

        api.defaults.headers.common.Authorization = `Bearer ${accessToken}`;
        originalRequest.headers.Authorization = `Bearer ${accessToken}`;
        processQueue(null, accessToken);
        return api(originalRequest);
      } catch (refreshErr) {
        processQueue(refreshErr, null);
        triggerSessionExpiredRedirect();
        return Promise.reject(refreshErr);
      } finally {
        isRefreshing = false;
      }
    }
    return Promise.reject(error);
  }
);

const PROTECTED_LOCAL_MEDIA_PREFIXES = [
  "/public/uploads/invoice-orders",
  "/public/uploads/expenses",
  "/public/uploads/assets/invoices",
  "/public/uploads/payments",
  "/public/uploads/reports",
  "/public/uploads/po-attachments",
  "/public/uploads/documents",
];

const BARE_UUID_REGEX =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

const MEDIA_ROUTE_UUID_REGEX =
  /^\/media\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})(?:\/(?:file|access|metadata))?$/i;

function stripQueryAndHash(value: string): string {
  return value.split(/[?#]/, 1)[0] || "";
}

/**
 * Validates that a URL does not use an unsafe scheme (e.g. javascript:, vbscript:).
 */
export function isSafeMediaScheme(url: string): boolean {
  const trimmed = url.trim().toLowerCase();
  if (!trimmed) return false;
  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("blob:") ||
    trimmed.startsWith("data:image/") ||
    trimmed.startsWith("data:application/pdf") ||
    trimmed.startsWith("/") ||
    !trimmed.includes(":")
  ) {
    return true;
  }
  return false;
}

/**
 * Checks whether a URL targets the trusted KYRA ZAM backend API origin.
 * Prevents forwarding the application JWT Authorization header to external domains.
 */
export function isTrustedApiUrl(urlOrPath: string): boolean {
  const trimmed = urlOrPath.trim();
  if (!trimmed) return false;

  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return true;
  }

  try {
    const target = new URL(trimmed);
    const apiBase = new URL(getApiBaseUrl());
    return target.origin === apiBase.origin;
  } catch {
    return false;
  }
}

/**
 * Extracts a relative path if the input is relative or belongs to the trusted API origin.
 */
function toTrustedApiRelativePath(urlOrPath: string): string | null {
  const trimmed = urlOrPath.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return trimmed;
  }
  try {
    const target = new URL(trimmed);
    const apiBase = new URL(getApiBaseUrl());
    if (target.origin === apiBase.origin) {
      return `${target.pathname}${target.search}`;
    }
  } catch {
    // Not an absolute URL
  }
  return null;
}

/**
 * Returns true if the URL references a confidential local document directory
 * protected by backend staticAuth RBAC.
 */
export function isProtectedLocalMediaUrl(urlOrPath: string | null | undefined): boolean {
  if (!urlOrPath) return false;
  const rel = toTrustedApiRelativePath(urlOrPath);
  if (!rel) return false;
  const cleanPath = stripQueryAndHash(rel).replace(/\/+/g, "/").toLowerCase();
  return PROTECTED_LOCAL_MEDIA_PREFIXES.some(
    (prefix) => cleanPath === prefix || cleanPath.startsWith(`${prefix}/`)
  );
}

/**
 * Strictly extracts a MediaAsset UUID ONLY from a bare UUID string or an explicit
 * /media/<uuid> route on the trusted API origin. Never matches arbitrary UUIDs in filenames.
 */
export function extractExplicitMediaId(urlOrMediaId: string | null | undefined): string | null {
  if (!urlOrMediaId) return null;
  const trimmed = urlOrMediaId.trim();
  if (!trimmed) return null;

  if (BARE_UUID_REGEX.test(trimmed)) {
    return trimmed;
  }

  const rel = toTrustedApiRelativePath(trimmed);
  if (!rel) return null;

  const cleanPath = stripQueryAndHash(rel).replace(/\/+/g, "/");
  const match = cleanPath.match(MEDIA_ROUTE_UUID_REGEX);
  return match ? match[1] : null;
}

export async function downloadAuthenticatedFile(urlPath: string, filename?: string) {
  if (!urlPath || !isSafeMediaScheme(urlPath)) {
    throw new Error("Invalid or unsafe file URL.");
  }

  if (!isTrustedApiUrl(urlPath)) {
    throw new Error("Refusing to send authentication credentials to an untrusted external URL.");
  }

  const relPath = toTrustedApiRelativePath(urlPath);
  if (!relPath) {
    throw new Error("Invalid authenticated file path.");
  }

  // Reuse centralized `api` client so JWT header and refresh interceptor are handled uniformly
  const response = await api.get(relPath, {
    responseType: "blob",
  });

  const mimeType =
    (response.headers["content-type"] as string) || "application/octet-stream";
  const blob = new Blob([response.data], { type: mimeType });
  const downloadUrl = window.URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = downloadUrl;
  if (filename) {
    link.download = filename;
  } else {
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  }
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => window.URL.revokeObjectURL(downloadUrl), 60000);
}

/**
 * Fetches a protected local document using the authenticated API client and returns a temporary Blob URL.
 * Callers displaying the URL long-term should revoke it with URL.revokeObjectURL when unmounting.
 */
export async function fetchProtectedMediaBlobUrl(
  urlOrPath: string
): Promise<{ blobUrl: string; mimeType: string }> {
  const relPath = toTrustedApiRelativePath(urlOrPath);
  if (!relPath) {
    throw new Error("Refusing to fetch protected media from an untrusted origin.");
  }

  const response = await api.get(relPath, {
    responseType: "blob",
  });

  const mimeType =
    (response.headers["content-type"] as string) || "application/octet-stream";
  const blob = new Blob([response.data], { type: mimeType });
  const blobUrl = window.URL.createObjectURL(blob);
  return { blobUrl, mimeType };
}

export const getMediaUrl = (url: string | null | undefined): string => {
  if (!url) return "";
  if (!isSafeMediaScheme(url)) return "";
  if (
    url.startsWith("http://") ||
    url.startsWith("https://") ||
    url.startsWith("data:") ||
    url.startsWith("blob:")
  ) {
    return url;
  }
  const backendBase = getApiBaseUrl();
  return `${backendBase.replace(/\/+$/, "")}/${url.replace(/^\/+/, "")}`;
};

/**
 * Request a short-lived S3 presigned download URL for a secure MediaAsset
 */
export async function getSecureMediaAccessUrl(mediaId: string, expiresIn?: number) {
  const res = await api.get(`/media/${mediaId}/access`, {
    params: expiresIn ? { expiresIn } : undefined,
  });
  return res.data as {
    mediaId: string;
    accessUrl: string;
    expiresInSeconds: number;
    mimeType: string;
    fileName: string;
    fileSize: number | null;
  };
}

/**
 * Execute full secure 3-step direct S3 upload:
 * 1. POST /media/upload/initiate -> get presigned PUT URL
 * 2. PUT <file> directly to S3 with progress tracking
 * 3. POST /media/upload/complete -> verify in S3 & complete record
 */
export async function uploadFileToS3(
  file: File,
  category: string,
  options?: {
    onProgress?: (percent: number) => void;
    entityType?: string;
    entityId?: string;
    signal?: AbortSignal;
  }
): Promise<{
  mediaId: string;
  url: string;
  objectKey: string;
  fileName: string;
}> {
  // Step 1: Initiate
  const initRes = await api.post("/media/upload/initiate", {
    originalName: file.name,
    mimeType: file.type || "application/octet-stream",
    fileSize: file.size,
    category,
    entityType: options?.entityType,
    entityId: options?.entityId,
  });

  const { mediaId, objectKey, uploadUrl } = initRes.data;

  // Step 2: Upload directly to private AWS S3 (never send app JWT to S3)
  await axios.put(uploadUrl, file, {
    signal: options?.signal,
    headers: {
      "Content-Type": file.type || "application/octet-stream",
    },
    onUploadProgress: (progressEvent) => {
      if (options?.onProgress && progressEvent.total) {
        const percent = Math.round((progressEvent.loaded * 100) / progressEvent.total);
        options.onProgress(percent);
      }
    },
  });

  // Step 3: Complete & verify in backend
  await api.post("/media/upload/complete", {
    mediaId,
    objectKey,
  });

  return {
    mediaId,
    url: `/media/${mediaId}/file`,
    objectKey,
    fileName: file.name,
  };
}

/**
 * Resolve any media URL safely:
 * - Explicit MediaAsset UUID or /media/:id -> fetches short-lived S3 presigned URL (never falls back on 401/403)
 * - Protected local document (/public/uploads/expenses, invoice-orders, assets/invoices, payments, reports, etc.) -> authenticated Blob URL
 * - Public catalog local path -> direct API media URL
 * - External URL -> validates safe scheme without attaching app credentials
 */
export async function resolveMediaUrl(
  urlOrMediaId: string | null | undefined
): Promise<string> {
  if (!urlOrMediaId) return "";
  const trimmed = urlOrMediaId.trim();
  if (!trimmed || !isSafeMediaScheme(trimmed)) {
    throw new Error("Invalid or unsafe media URL.");
  }

  if (trimmed.startsWith("data:") || trimmed.startsWith("blob:")) {
    return trimmed;
  }

  // 1. Explicit MediaAsset reference (bare UUID or /media/<uuid>)
  const mediaId = extractExplicitMediaId(trimmed);
  if (mediaId) {
    // Do NOT catch 401/403 and fall back to an unauthenticated direct URL
    const access = await getSecureMediaAccessUrl(mediaId);
    return access.accessUrl;
  }

  // 2. Protected local document directory -> authenticated blob fetch
  if (isProtectedLocalMediaUrl(trimmed)) {
    const { blobUrl } = await fetchProtectedMediaBlobUrl(trimmed);
    return blobUrl;
  }

  // 3. Public local catalog image or safe external URL
  return getMediaUrl(trimmed);
}

/**
 * Opens a protected or public media reference in a new browser tab.
 * Pre-opens the tab synchronously to avoid popup blockers while preserving noopener semantics.
 */
export async function openProtectedMedia(
  urlOrMediaId: string | null | undefined,
  filename?: string
): Promise<void> {
  if (!urlOrMediaId) return;
  if (typeof window === "undefined") return;

  // Pre-open blank tab synchronously to avoid popup blockers on async fetch
  const popup = window.open("", "_blank");
  if (popup) {
    popup.opener = null;
  }

  try {
    const resolvedUrl = await resolveMediaUrl(urlOrMediaId);
    if (!resolvedUrl) {
      popup?.close();
      return;
    }

    if (popup && !popup.closed) {
      popup.location.href = resolvedUrl;
    } else {
      // Popup blocked fallback: trigger safe download/link click
      const link = document.createElement("a");
      link.href = resolvedUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      if (filename) {
        link.download = filename;
      }
      document.body.appendChild(link);
      link.click();
      link.remove();
    }

    // Revoke temporary blob URLs generously after the tab has loaded the resource
    if (resolvedUrl.startsWith("blob:")) {
      setTimeout(() => window.URL.revokeObjectURL(resolvedUrl), 120000);
    }
  } catch (err) {
    popup?.close();
    throw err;
  }
}

/**
 * Downloads a protected or public media reference securely without forwarding
 * application JWT credentials to untrusted external or S3 origins.
 */
export async function downloadProtectedMedia(
  urlOrMediaId: string | null | undefined,
  filename?: string
): Promise<void> {
  if (!urlOrMediaId) return;
  const trimmed = urlOrMediaId.trim();
  if (!isSafeMediaScheme(trimmed)) {
    throw new Error("Invalid or unsafe media URL.");
  }

  const mediaId = extractExplicitMediaId(trimmed);
  if (mediaId) {
    const access = await getSecureMediaAccessUrl(mediaId);
    const link = document.createElement("a");
    link.href = access.accessUrl;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    if (filename || access.fileName) {
      link.download = filename || access.fileName;
    }
    document.body.appendChild(link);
    link.click();
    link.remove();
    return;
  }

  if (isProtectedLocalMediaUrl(trimmed)) {
    await downloadAuthenticatedFile(trimmed, filename);
    return;
  }

  const url = getMediaUrl(trimmed);
  if (!url) return;
  const link = document.createElement("a");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  if (filename) {
    link.download = filename;
  }
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export default api;
