"use client";

import { useEffect } from "react";
import { useParams, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";

export default function MaintenanceRedirectPage() {
  const params = useParams();
  const router = useRouter();
  const { data: session, status } = useSession();
  const roleSlug = (params?.role as string) || "superadmin";

  useEffect(() => {
    if (status === "loading") return;
    const roles: string[] = (session?.user as any)?.roles || [];
    const canAccess = roles.includes("SUPERADMIN") || roles.includes("ULTRA_ADMIN");
    router.replace(
      canAccess
        ? `/${roleSlug}/admin-settings?tab=maintenance`
        : `/${roleSlug}/admin-settings`
    );
  }, [roleSlug, router, session, status]);

  return (
    <div className="flex items-center justify-center min-h-[400px]">
      <div className="w-8 h-8 rounded-full border-2 border-rose-500 border-t-transparent animate-spin" />
    </div>
  );
}
