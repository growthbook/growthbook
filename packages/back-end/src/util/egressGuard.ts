import http from "http";
import https from "https";
import net from "net";
import tls from "tls";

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

// The agent's options carry its keep-alive and no-delay settings, so they are
// passed to the socket whole.
type AgentConnectOptions = net.TcpSocketConnectOpts & tls.ConnectionOptions;

class GuardedHttpAgent extends http.Agent {
  createConnection(options: AgentConnectOptions) {
    return createGuardedSocket().connect(options);
  }
}

// Node ignores `blockList` on TLS connections, so TLS runs over a guarded socket
class GuardedHttpsAgent extends https.Agent {
  createConnection(options: AgentConnectOptions) {
    return tls.connect({
      ...options,
      socket: createGuardedSocket().connect(options),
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
