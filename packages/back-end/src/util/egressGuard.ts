import http from "http";
import https from "https";
import net from "net";
import tls from "tls";
import { logger } from "back-end/src/util/logger";
import { WEBHOOK_PROXY } from "back-end/src/util/secrets";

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

// @types/node 22 predates the `blockList` socket option (Node 22.13)
type SocketOptions = net.SocketConstructorOpts & { blockList?: net.BlockList };

type AgentConnectOptions = net.TcpSocketConnectOpts & tls.ConnectionOptions;

// Node checks the address it is about to dial, after DNS, so no hostname can
// resolve its way past the block list. Unix socket paths are not checked.
export function createGuardedSocket(
  options?: net.SocketConstructorOpts | AgentConnectOptions,
): net.Socket {
  const socketOptions: SocketOptions = {
    ...options,
    blockList: internalAddresses,
  };
  return new net.Socket(socketOptions).once(
    "error",
    (e: NodeJS.ErrnoException) => {
      if (e.code !== "ERR_IP_BLOCKED") return;
      // A hostname with several addresses fails with one error per address
      const errors: { message: string }[] =
        "errors" in e && Array.isArray(e.errors) ? e.errors : [e];
      const blocked = errors
        .map(({ message }) => /IP\((.+)\)/.exec(message)?.[1])
        .filter(Boolean)
        .join(", ");
      logger.warn(
        { target: blocked },
        "Refused a data source connection to an internal address",
      );
      // This listener was added before the driver's own, so they get this message
      e.message = `GrowthBook Cloud does not connect to internal addresses, and this Data Source's host resolves to ${blocked || "one"}.`;
    },
  );
}

export function connectGuarded(
  port: number,
  host: string,
  signal?: AbortSignal,
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const socket = createGuardedSocket();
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

// The agent's options carry its keep-alive and no-delay settings, which a
// socket only reads in its constructor.
function connectForAgent(options: AgentConnectOptions): net.Socket {
  return createGuardedSocket(options).connect(options);
}

class GuardedHttpAgent extends http.Agent {
  createConnection(options: AgentConnectOptions) {
    return connectForAgent(options);
  }
}

// Node ignores `blockList` on TLS connections, so TLS runs over a guarded socket.
// It starts once TCP has connected: while Node works through a hostname's
// addresses it swaps the socket's handle, and wrapping it before then crashes
// the process.
class GuardedHttpsAgent extends https.Agent {
  createConnection(
    options: AgentConnectOptions,
    callback: (e: Error | null, socket?: tls.TLSSocket) => void,
  ) {
    const socket = connectForAgent(options);
    socket.once("error", callback);
    socket.once("connect", () => {
      socket.off("error", callback);
      callback(null, tls.connect({ ...options, socket }));
    });
  }
}

export function createGuardedAgent(
  secure: boolean,
  options?: https.AgentOptions,
): http.Agent {
  return secure
    ? new GuardedHttpsAgent(options)
    : new GuardedHttpAgent(options);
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
