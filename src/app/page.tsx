import { Suspense } from "react";
import { LoadingShell } from "@/components/LoadingShell";
import { WebhookApp } from "@/components/WebhookApp";

export default function Page() {
  return (
    <Suspense fallback={<LoadingShell />}>
      <WebhookApp />
    </Suspense>
  );
}
