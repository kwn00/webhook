import { t } from "@/client/i18n";

/**
 * Static boot screen: the server-rendered fallback until the browser-only app
 * mounts. It renders before the saved language is known, so it uses Korean.
 */
export function LoadingShell() {
  return (
    <div className="boot">
      <div className="boot-logo">WEBHOOK</div>
      <div className="boot-status" role="status">
        <span className="spinner" />
        {t("ko", "app.loading")}
      </div>
    </div>
  );
}
