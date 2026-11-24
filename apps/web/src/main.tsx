import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { MapView } from "./MapView";
import { FleetPanel } from "./FleetPanel";
import { TopBar } from "./TopBar";
import { connect } from "./ws";

connect();

function App() {
  return (
    <div className="app">
      <TopBar />
      <div className="main">
        <FleetPanel />
        <MapView />
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
