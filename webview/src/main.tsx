/// <reference lib="dom" />

import { render } from "solid-js/web";
import { createActor } from "xstate";
import App from "./App";
import { dashboardMachine } from "./machines/dashboardMachine";
import "./styles.css";

export type VsCodeApi = {
  postMessage(message: unknown): void;
};

declare global {
  interface Window {
    vscode?: VsCodeApi;
    acquireVsCodeApi?: () => VsCodeApi;
  }
}

const root = document.getElementById("root");
const vscode = window.vscode ?? window.acquireVsCodeApi?.();

if (vscode && !window.vscode) {
	window.vscode = vscode;
}

const actor = createActor(dashboardMachine, {
	input: { vscode },
});

actor.start();

if (root) {
	render(() => <App actor={actor} />, root);
}

// The App component manages lifecycle hooks for dashboard readiness and logging.
