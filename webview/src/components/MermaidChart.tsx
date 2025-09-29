import mermaid from "mermaid";
import type { Component } from "solid-js";
import { createEffect, createSignal, onCleanup } from "solid-js";

mermaid.initialize({ startOnLoad: false, theme: "neutral" });

interface MermaidChartProps {
	definition: string;
}

export const MermaidChart: Component<MermaidChartProps> = (props) => {
	const [rendered, setRendered] = createSignal("");
	let isMounted = true;

	createEffect(() => {
		const definition = props.definition;
		if (!definition) {
			setRendered("");
			return;
		}

		const id = `mermaid-${Math.random().toString(36).slice(2, 9)}`;
		mermaid
			.render(id, definition)
			.then(({ svg }) => {
				if (isMounted) {
					setRendered(svg);
				}
			})
			.catch((error) => {
				console.error("[mermaid] render failed", error);
				setRendered(
					'<pre class="mermaid-chart__error">Unable to render chart</pre>',
				);
			});
	});

	onCleanup(() => {
		isMounted = false;
	});

	return <div class="mermaid-chart" innerHTML={rendered()} />;
};
