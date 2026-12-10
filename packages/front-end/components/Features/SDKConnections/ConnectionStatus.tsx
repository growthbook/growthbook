import { ReactElement } from "react";
import { FaCheckCircle, FaExclamationTriangle } from "react-icons/fa";
import { teal, red, slate } from "@radix-ui/colors";
import { Box } from "@radix-ui/themes";
import Tooltip from "@/components/Tooltip/Tooltip";
import Callout from "@/ui/Callout";

export default function ConnectionStatus({
  connected,
  error,
  errorTxt,
  refresh,
  canRefresh,
  vertical,
}: {
  connected: boolean;
  error?: boolean;
  errorTxt?: string;
  refresh?: ReactElement;
  canRefresh: boolean;
  // Stacked between its nodes, on a break in the line between them.
  vertical?: boolean;
}) {
  const showRefresh = canRefresh && !!refresh;
  const line = (
    <div
      style={{
        height: 16,
        width: 0,
        margin: "0 auto",
        borderLeft: `1px ${connected ? "solid" : "dashed"} ${
          connected ? teal.teal11 : slate.slate7
        }`,
      }}
    />
  );
  return (
    <div
      className={vertical ? "text-center" : "mx-3 text-center"}
      style={{
        zIndex: 10,
        marginTop: vertical ? 0 : -12,
        whiteSpace: "nowrap",
      }}
    >
      {vertical ? <Box mb="1">{line}</Box> : null}
      {connected ? (
        <>
          <span className="text-success" style={{ color: teal.teal11 }}>
            <FaCheckCircle /> Connected
          </span>
        </>
      ) : (
        <>
          {error ? (
            <>
              <span className="text-danger">
                <FaExclamationTriangle /> error
              </span>
              {errorTxt !== undefined && (
                <Tooltip
                  className="ml-1"
                  innerClassName="pb-1"
                  usePortal={true}
                  body={
                    <>
                      <div className="mb-2">
                        Encountered an error while trying to connect:
                      </div>
                      {errorTxt ? (
                        <Callout status="error" mt="2">
                          {errorTxt}
                        </Callout>
                      ) : (
                        <Callout status="error">
                          <em>Unknown error</em>
                        </Callout>
                      )}
                    </>
                  }
                />
              )}
            </>
          ) : (
            <span style={{ color: red.red11, fontWeight: 500, fontSize: 12 }}>
              Not connected
            </span>
          )}
        </>
      )}
      {vertical ? (
        <>
          {showRefresh ? <div>{refresh}</div> : null}
          <Box mt="1">{line}</Box>
        </>
      ) : (
        <div style={{ marginTop: 24, textAlign: "center" }}>
          {showRefresh ? refresh : <>&nbsp;</>}
        </div>
      )}
    </div>
  );
}
