import type { FrameworkId } from "../frameworks/types";

/**
 * Definition describing a test template option for a framework.
 */
export interface FrameworkTemplateDefinition {
	readonly id: string;
	readonly description: string;
	readonly extension: string;
	readonly scaffold: string;
}

/**
 * Collection of templates associated with a framework.
 */
export interface FrameworkTemplateSet {
	readonly framework: FrameworkId;
	readonly templates: FrameworkTemplateDefinition[];
}

const TEMPLATE_LIBRARY: Record<FrameworkId, FrameworkTemplateSet> = {
	jest: {
		framework: "jest",
		templates: [
			{
				id: "component",
				description: "React component test",
				extension: "test.tsx",
				scaffold: `import React from 'react';
import { render, screen } from '@testing-library/react';
import ComponentUnderTest from '../ComponentUnderTest';

describe('ComponentUnderTest', () => {
  it('renders without crashing', () => {
    render(<ComponentUnderTest />);
    expect(screen.getByTestId('component-under-test')).toBeInTheDocument();
  });
});
`,
			},
			{
				id: "logic",
				description: "Pure function scenario",
				extension: "test.ts",
				scaffold: `import { functionUnderTest } from '../functionUnderTest';

describe('functionUnderTest', () => {
  it('handles the expected scenario', () => {
    const result = functionUnderTest();
    expect(result).toBeDefined();
  });
});
`,
			},
		],
	},
	vitest: {
		framework: "vitest",
		templates: [
			{
				id: "component",
				description: "Solid component test",
				extension: "test.tsx",
				scaffold: `import { render } from '@solidjs/testing-library';
import ComponentUnderTest from '../ComponentUnderTest';

describe('ComponentUnderTest', () => {
  it('renders without crashing', () => {
    const { getByTestId } = render(() => <ComponentUnderTest />);
    expect(getByTestId('component-under-test')).toBeDefined();
  });
});
`,
			},
			{
				id: "logic",
				description: "Utility function scenario",
				extension: "test.ts",
				scaffold: `import { describe, it, expect } from 'vitest';
import { functionUnderTest } from '../functionUnderTest';

describe('functionUnderTest', () => {
  it('returns the expected result', () => {
    const result = functionUnderTest();
    expect(result).toBeDefined();
  });
});
`,
			},
		],
	},
};

/**
 * Retrieves templates for the specified framework.
 */
export function loadFrameworkTemplates(framework: FrameworkId): FrameworkTemplateSet {
	const entry = TEMPLATE_LIBRARY[framework];
	if (!entry) {
		throw new Error(`No templates registered for framework "${framework}"`);
	}
	return entry;
}

/**
 * Lists frameworks that currently have templates registered.
 */
export function listRegisteredFrameworks(): FrameworkId[] {
	return Object.keys(TEMPLATE_LIBRARY) as FrameworkId[];
}
