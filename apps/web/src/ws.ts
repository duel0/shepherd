import type { ClientMessage, ServerMessage } from "@shepherd/shared";
import { useStore } from "./store";

const URL = `ws://${location.hostname}:8787/ws`;
let socket: WebSocket | null = null;

export function connect(): void {
  socket = new WebSocket(URL);
  socket.onopen = () => useStore.getState().setConnected(true);
  socket.onmessage = (e) => useStore.getState().apply(JSON.parse(e.data) as ServerMessage);
  socket.onclose = () => {
    useStore.getState().setConnected(false);
    setTimeout(connect, 1000); // keep trying: the server may restart during development
  };
}

export function send(msg: ClientMessage): void {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
}
