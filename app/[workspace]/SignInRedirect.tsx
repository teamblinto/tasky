"use client";

// Signed out inside a workspace (prototype TaskyDemo.jsx:70-81): keep the
// whole link, #comment-… anchor included (the server never sees it), to come
// back to after signing in.
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { LoadingScreen } from "@/app/LoadingScreen";

export function SignInRedirect({ workspace }: { workspace: string }) {
  const router = useRouter();
  useEffect(() => {
    const here = window.location.pathname + window.location.search + window.location.hash;
    const isDefault = here === `/${workspace}/dashboard` || here === `/${workspace}`;
    router.replace(isDefault ? "/login" : `/login?next=${encodeURIComponent(here)}`);
  }, [router, workspace]);
  return <LoadingScreen message="Verifying access…" />;
}
