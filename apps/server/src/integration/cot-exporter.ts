import { createSocket, type Socket as DatagramSocket } from "node:dgram";
import { createConnection, type Socket } from "node:net";

export interface CotDestination { protocol: "udp" | "tcp"; host: string; port: number }
export function cotDestination(value: string): CotDestination {
  const url = new URL(value);
  if (!["udp:", "tcp:"].includes(url.protocol) || !url.hostname || !url.port || url.username || url.password || url.search || url.hash || (url.pathname && url.pathname !== "/")) {
    throw new Error("SHEPHERD_COT_URL must be udp://host:port or tcp://host:port");
  }
  const port = Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid CoT port");
  return { protocol: url.protocol === "udp:" ? "udp" : "tcp", host: url.hostname.replace(/^\[|\]$/g, ""), port };
}

/** Best-effort export, bounded buffering, no input/command path. Disabled unless configured. */
export class CotExporter {
  private udp?: DatagramSocket;
  private tcp?: Socket;
  private pending = 0;
  private lastConnect = -Infinity;
  private closed = false;
  private connected = false;
  private error?: string;
  private sent = 0;
  private dropped = 0;
  constructor(readonly destination: CotDestination) {
    if (destination.protocol === "udp") {
      this.udp = createSocket(destination.host.includes(":") ? "udp6" : "udp4");
      this.udp.on("error", (error) => { this.error = error.message; });
      this.udp.unref();
    }
  }
  status() { return { enabled: true, ...this.destination, connected: this.destination.protocol === "udp" ? undefined : this.connected, sent: this.sent, dropped: this.dropped, error: this.error }; }
  publish(events: string[]) {
    if (this.closed) return;
    if (this.destination.protocol === "tcp" && !this.tcp && Date.now() - this.lastConnect >= 1000) {
      this.lastConnect = Date.now();
      const socket = createConnection({ host: this.destination.host, port: this.destination.port });
      this.tcp = socket;
      socket.unref();
      socket.setTimeout(5000, () => socket.destroy(new Error("CoT connection timed out")));
      socket.once("connect", () => { this.connected = true; this.error = undefined; socket.setTimeout(0); });
      socket.on("error", (error) => { this.error = error.message; });
      socket.once("close", () => { if (this.tcp === socket) { this.tcp = undefined; this.connected = false; } });
    }
    for (const xml of events) {
      const bytes = Buffer.from(`${xml}\n`);
      if (this.udp) {
        if (bytes.length > 60_000 || this.pending >= 64) { this.dropped++; continue; }
        this.pending++;
        this.udp.send(bytes, this.destination.port, this.destination.host, (error) => {
          this.pending--;
          if (error) this.error = error.message;
          else { this.sent++; this.error = undefined; }
        });
      } else if (this.connected && this.tcp && this.tcp.writableLength + bytes.length <= 1_048_576) {
        this.tcp.write(bytes); this.sent++;
      } else this.dropped++;
    }
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.tcp?.destroy();
    try { this.udp?.close(); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ERR_SOCKET_DGRAM_NOT_RUNNING") throw error;
    }
  }
}
