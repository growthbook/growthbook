import http from "http";
import https from "https";
import net from "net";
import tls from "tls";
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
const socketOptions: net.SocketConstructorOpts & { blockList: net.BlockList } =
  { blockList: internalAddresses };

// Node checks the address it is about to dial, after DNS, so no hostname can
// resolve its way past the block list. Unix socket paths are not checked.
export function createGuardedSocket(): net.Socket {
  return new net.Socket(socketOptions);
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

type AgentConnectOptions = net.TcpSocketConnectOpts & tls.ConnectionOptions;

// The agent's options carry its keep-alive and no-delay settings, which a
// socket only reads in its constructor.
function connectForAgent(options: AgentConnectOptions): net.Socket {
  return new net.Socket({ ...options, ...socketOptions }).connect(options);
}

class GuardedHttpAgent extends http.Agent {
  createConnection(options: AgentConnectOptions) {
    return connectForAgent(options);
  }
}

// Node ignores `blockList` on TLS connections, so TLS runs over a guarded socket
class GuardedHttpsAgent extends https.Agent {
  createConnection(options: AgentConnectOptions) {
    return tls.connect({ ...options, socket: connectForAgent(options) });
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
