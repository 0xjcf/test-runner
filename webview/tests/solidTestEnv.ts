/* c8 ignore start */
import { JSDOM } from "jsdom";
import type { JSX } from "solid-js";
import { createRoot } from "solid-js";
import { render as solidRender } from "solid-js/web";
import { afterEach } from "vitest";

if (typeof window === "undefined" || typeof document === "undefined") {
	const dom = new JSDOM("<!doctype html><html><body></body></html>", {
		url: "http://localhost",
	});

	globalThis.window = dom.window as unknown as Window & typeof globalThis;
	globalThis.document = dom.window.document;
	Object.defineProperty(globalThis, "navigator", {
		configurable: true,
		writable: true,
		value: dom.window.navigator,
	});
	globalThis.HTMLElement = dom.window.HTMLElement;
	globalThis.HTMLDivElement = dom.window.HTMLDivElement;

	const descriptors = Object.getOwnPropertyDescriptors(dom.window) as Record<string, PropertyDescriptor>;
	const { navigator: _navigator, ...otherDescriptors } = descriptors;
	Object.defineProperties(globalThis, otherDescriptors);
}

const pendingUnmounts: Array<() => void> = [];

/**
 * Mounts a Solid component into the JSDOM test container and returns cleanup helpers.
 */
export function renderComponent(ui: () => JSX.Element) {
	const container = globalThis.document.createElement("div") as HTMLDivElement;
	globalThis.document.body.appendChild(container);
	const dispose = createRoot((rootDispose) => {
		const cleanup = solidRender(() => ui(), container);
		return () => {
			cleanup();
			rootDispose();
		};
	});
	const unmount = () => {
		dispose();
		container.remove();
	};
	pendingUnmounts.push(unmount);
	return {
		container,
		unmount,
	};
}

afterEach(() => {
	while (pendingUnmounts.length) {
		const unmount = pendingUnmounts.pop();
		unmount?.();
	}
	globalThis.document.body.innerHTML = "";
});
/* c8 ignore stop */
