// Entry point of the INJECTOR ENGINE (exercise control), served on its own port (5174).
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../styles.css";
import "./injector.css";
import { connect } from "../ws";
import { Injector } from "./Injector";

connect("instructor");
createRoot(document.getElementById("root")!).render(<StrictMode><Injector /></StrictMode>);
