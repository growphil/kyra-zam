"use client";

import React, { useEffect, useState } from "react";
import { Loader2, AlertCircle } from "lucide-react";
import { resolveMediaUrl } from "@/lib/api";

export interface SecureMediaImageProps {
  src: string | null | undefined;
  alt: string;
  className?: string;
}

/**
 * Renders public or confidential images (protected local documents via authenticated Blob URL
 * or S3 MediaAsset presigned URLs) with automatic Blob URL cleanup on unmount/change.
 */
export const SecureMediaImage: React.FC<SecureMediaImageProps> = ({
  src,
  alt,
  className = "",
}) => {
  const [resolvedUrl, setResolvedUrl] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(false);
  const [failed, setFailed] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    let createdBlobUrl: string | null = null;

    if (!src) {
      setResolvedUrl("");
      setLoading(false);
      setFailed(false);
      return;
    }

    setLoading(true);
    setFailed(false);

    resolveMediaUrl(src)
      .then((url) => {
        if (!active) {
          if (url.startsWith("blob:")) {
            window.URL.revokeObjectURL(url);
          }
          return;
        }
        if (url.startsWith("blob:")) {
          createdBlobUrl = url;
        }
        setResolvedUrl(url);
        setLoading(false);
      })
      .catch(() => {
        if (active) {
          setResolvedUrl("");
          setFailed(true);
          setLoading(false);
        }
      });

    return () => {
      active = false;
      if (createdBlobUrl) {
        window.URL.revokeObjectURL(createdBlobUrl);
      }
    };
  }, [src]);

  if (loading) {
    return (
      <div className="flex items-center justify-center w-full h-full min-h-[40px] text-[#0878F9]">
        <Loader2 className="w-4 h-4 animate-spin" />
      </div>
    );
  }

  if (failed || !resolvedUrl) {
    return (
      <div className="flex items-center justify-center w-full h-full min-h-[40px] text-rose-500">
        <AlertCircle className="w-4 h-4" />
      </div>
    );
  }

  return (
    <img
      src={resolvedUrl}
      alt={alt}
      className={className}
      onError={() => setFailed(true)}
    />
  );
};
