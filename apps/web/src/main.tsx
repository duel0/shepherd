import { StrictMode, useRef } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { MapView } from "./MapView";
import { FleetDock } from "./FleetPanel";
import { TopBar } from "./TopBar";
import { RightPanel } from "./RightPanel";
import { EventLog } from "./AlertFeed";
import { connect } from "./ws";
import { useStore } from "./store";
import { TwinGallery } from "./twin/Twin";
import { ConnectionStatus } from "./ConnectionStatus";
import { Splitter, usePanelWidths } from "./Splitter";
import { CoordinationPanel } from "./CoordinationPanel";

connect();

// ?select=ROVER-3 opens a vehicle's telemetry on load (handy for the wall screen and for testing).
const preselect = new URLSearchParams(location.search).get("select");
if (preselect) {
  const stop = useStore.subscribe((s) => {
    if (s.vehicles.some((v) => v.id === preselect)) {
      stop();
      s.select(preselect);
    }
  });
}

function App() {
  const main = useRef<HTMLDivElement>(null);
  usePanelWidths(main);
  return (
    <div className="app">
      <TopBar />
      <ConnectionStatus />
      <CoordinationPanel />
      <div className="main" ref={main}>
        <FleetDock />
        <div className="center">
          <MapView />
          <EventLog />
        </div>
        <Splitter side="right" main={main} />
        <RightPanel />
      </div>
    </div>
  );
}

// N toggles red-light (night) mode, like a blackout-compatible console.
window.addEventListener("keydown", (e) => {
  if (e.key.toLowerCase() === "n" && !(e.target instanceof HTMLInputElement)) document.documentElement.classList.toggle("redlight");
});

const gallery = new URLSearchParams(location.search).has("twins");
// Fault injection moved to its own console (INJECTOR ENGINE, port 5174): old ?inject links go there.
if (new URLSearchParams(location.search).has("inject")) location.replace(`${location.protocol}//${location.hostname}:5174/`);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {gallery ? <TwinGallery /> : <App />}
  </StrictMode>,
);
