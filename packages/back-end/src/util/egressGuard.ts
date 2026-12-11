import dns from "dns";
import http from "http";
import https from "https";
import net from "net";
import tls from "tls";
import { DataSourceInterface } from "shared/types/datasource";
import {
  getBackendFeatureValue,
  hashOrganizationId,
} from "back-end/src/services/growthbook";
import { logger } from "back-end/src/util/logger";
import { metrics } from "back-end/src/util/metrics";
import { IS_CLOUD, WEBHOOK_PROXY } from "back-end/src/util/secrets";

// This machine, private networks, and the link-local range that serves cloud
// metadata (169.254.169.254, 169.254.170.2): nothing a customer's database
// can legitimately resolve to from GrowthBook Cloud.
export const internalAddresses = new net.BlockList();
internalAddresses.addSubnet("0.0.0.0", 8);
internalAddresses.addSubnet("10.0.0.0", 8);
internalAddresses.addSubnet("100.64.0.0", 10);
internalAddresses.addSubnet("127.0.0.0", 8);
internalAddresses.addSubnet("169.254.0.0", 16);
internalAddresses.addSubnet("172.16.0.0", 12);
internalAddresses.addSubnet("192.168.0.0", 16);
internalAddresses.addSubnet("224.0.0.0", 3);
// A blanket `::/0` rule would also match every IPv4 address
internalAddresses.addAddress("::", "ipv6");
internalAddresses.addAddress("::1", "ipv6");
internalAddresses.addSubnet("64:ff9b::", 96, "ipv6");
internalAddresses.addSubnet("fc00::", 7, "ipv6");
internalAddresses.addSubnet("fe80::", 10, "ipv6");
internalAddresses.addSubnet("ff00::", 8, "ipv6");

const isInternal = (address: string, family: number) =>
  internalAddresses.check(address, family === 6 ? "ipv6" : "ipv4");

// A Data Source that is still being set up has no id yet
export type GuardedDataSource = Pick<
  DataSourceInterface,
  "type" | "organization"
> & { id?: string };

// "report" takes the same code paths as "enforce" but refuses nothing, and
// logs what "enforce" would refuse.
export type EgressGuard = {
  mode: "report" | "enforce";
  datasource?: GuardedDataSource;
};

// Rolled out with the `data-source-egress-guard` flag, and off until that is
// set. A caller with no data source gets the flag's default value.
export function getEgressGuard(
  datasource?: GuardedDataSource,
): EgressGuard | undefined {
  if (!IS_CLOUD) return undefined;
  const mode = getBackendFeatureValue(
    "data-source-egress-guard",
    "off",
    datasource
      ? {
          cloudOrgId: datasource.organization,
          organizationId: hashOrganizationId(datasource.organization),
        }
      : {},
  );
  return mode === "report" || mode === "enforce"
    ? { mode, datasource }
    : undefined;
}

function report({ mode, datasource }: EgressGuard, target: string) {
  logger.warn(
    {
      mode,
      target,
      datasource: datasource?.id,
      datasourceType: datasource?.type,
      organization: datasource?.organization,
    },
    mode === "enforce"
      ? "Refused a data source connection to an internal address"
      : "A data source connection to an internal address would be refused",
  );
  metrics
    .getCounter("datasource.internal_address_connections")
    .increment({ mode, datasourceType: datasource?.type ?? "unknown" });
}

// For a target that has no address to check. Returns whether to refuse it.
export function refusesUnguardable(guard: EgressGuard, target: string) {
  report(guard, target);
  return guard.mode === "enforce";
}

// For the drivers that go through the egress proxy when enforcing. The proxy
// does the checking there, so this lookup only says what it would refuse.
// Takes a hostname or a URL.
export async function reportIfInternal(guard: EgressGuard, target: string) {
  try {
    const host = target.includes("://") ? new URL(target).hostname : target;
    const addresses = await dns.promises.lookup(host, { all: true });
    const internal = addresses.filter((a) => isInternal(a.address, a.family));
    if (internal.length) {
      report(guard, internal.map((a) => a.address).join(", "));
    }
  } catch {
    // A host that does not resolve reaches nothing
  }
}

// @types/node 22 predates the `blockList` socket option (Node 22.13)
type SocketOptions = net.SocketConstructorOpts & { blockList?: net.BlockList };

type AgentConnectOptions = net.TcpSocketConnectOpts & tls.ConnectionOptions;

export function createGuardedSocket(
  guard: EgressGuard,
  options?: net.SocketConstructorOpts | AgentConnectOptions,
): net.Socket {
  // Node checks the address it is about to dial, after DNS, so no hostname can
  // resolve its way past the block list. Unix socket paths are not checked.
  const socketOptions: SocketOptions = {
    ...options,
    ...(guard.mode === "enforce" && { blockList: internalAddresses }),
  };
  const socket = new net.Socket(socketOptions);

  if (guard.mode === "report") {
    // Emitted for each address about to be dialled, which is what enforcing checks
    return socket.on("connectionAttempt", (address, port, family) => {
      if (isInternal(address, family)) report(guard, address);
    });
  }
  return socket.once("error", (e: NodeJS.ErrnoException) => {
    if (e.code !== "ERR_IP_BLOCKED") return;
    // A hostname with several addresses fails with one error per address
    const errors: { message: string }[] =
      "errors" in e && Array.isArray(e.errors) ? e.errors : [e];
    const blocked = errors
      .map(({ message }) => /IP\((.+)\)/.exec(message)?.[1])
      .filter(Boolean)
      .join(", ");
    report(guard, blocked);
    // This listener was added before the driver's own, so they get this message
    e.message = `GrowthBook Cloud does not connect to internal addresses, and this Data Source's host resolves to ${blocked || "one"}.`;
  });
}

export function connectGuarded(
  guard: EgressGuard,
  port: number,
  host: string,
  signal?: AbortSignal,
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const socket = createGuardedSocket(guard);
    const fail = (e: unknown) => {
      signal?.removeEventListener("abort", onAbort);
      socket.destroy();
      reject(e);
    };
    const onAbort = () => fail(signal?.reason);
    signal?.addEventListener("abort", onAbort, { once: true });
    socket.once("error", fail);
    socket.connect(port, host, () => {
      signal?.removeEventListener("abort", onAbort);
      socket.off("error", fail);
      resolve(socket);
    });
  });
}

export function createGuardedAgent(
  guard: EgressGuard,
  secure: boolean,
  options?: https.AgentOptions,
): http.Agent {
  // The agent's options carry its keep-alive and no-delay settings, which a
  // socket only reads in its constructor.
  const connect = (connectOptions: AgentConnectOptions) =>
    createGuardedSocket(guard, connectOptions).connect(connectOptions);

  if (!secure) {
    return new (class extends http.Agent {
      createConnection(connectOptions: AgentConnectOptions) {
        return connect(connectOptions);
      }
    })(options);
  }
  // Node ignores `blockList` on TLS connections, so TLS runs over a guarded socket
  return new (class extends https.Agent {
    createConnection(connectOptions: AgentConnectOptions) {
      return tls.connect({
        ...connectOptions,
        socket: connect(connectOptions),
      });
    }
  })(options);
}

export function parseProxyUrl(uri: string) {
  const { protocol, hostname, port, username, password } = new URL(uri);
  return {
    protocol: protocol.replace(":", ""),
    host: hostname,
    // URL leaves the port empty when it is the scheme's default
    port: Number(port) || (protocol === "https:" ? 443 : 80),
    username: username || undefined,
    password: password || undefined,
  };
}

// For drivers that dial for themselves but accept a proxy. WEBHOOK_PROXY is the
// egress proxy that blocks internal addresses, so there is no direct fallback.
export function getEgressProxy() {
  if (!WEBHOOK_PROXY) {
    throw new Error(
      "Connecting to this Data Source on GrowthBook Cloud requires WEBHOOK_PROXY.",
    );
  }
  return parseProxyUrl(WEBHOOK_PROXY);
}
