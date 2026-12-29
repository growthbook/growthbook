import { captureMessage as sentryCaptureMessage } from "@sentry/nextjs";
import { useRouter } from "next/router";
import { useEffect } from "react";
import { isSentryEnabled } from "@/services/env";
import { usePageHead } from "@/components/Layout/PageHead";

export default function Custom404() {
  const ind = Math.ceil(Math.random() * 2);
  const router = useRouter();
  const badPath = router?.asPath;
  const { setHideBreadcrumb } = usePageHead();

  useEffect(() => {
    setHideBreadcrumb(true);
    return () => setHideBreadcrumb(false);
  }, [setHideBreadcrumb]);

  useEffect(() => {
    if (!isSentryEnabled()) return;
    if (!badPath) return;

    const referrer =
      typeof document === "undefined"
        ? "-"
        : document?.referrer
          ? document.referrer
          : "-";
    sentryCaptureMessage("404: " + badPath + " from " + referrer);
  }, [badPath]);

  return (
    <div className="container d-flex justify-content-center h-100 align-items-center flex-column">
      <img
        src={`/images/errors/404-${ind}.png`}
        alt="404"
        style={{ maxWidth: "400px", width: "50%", minWidth: "230px" }}
      />
      <div className="text-center">
        <span
          className="font-weight-semibold mb-1"
          style={{ fontSize: "1.1rem" }}
        >
          404 - Page Not Found
        </span>
        <br />
        We looked, but we couldn&apos;t find the page you&apos;re looking for
      </div>
    </div>
  );
}
