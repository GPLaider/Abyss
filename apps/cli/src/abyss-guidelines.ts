// Default Abyss system guidance. Users can override or extend this at runtime via
// `/sudoprompt`, `--sudoprompt <file>`, or `$ABYSS_HOME/sudoprompt.md`.
export const defaultResponseGuidance =
	"Be direct and concise. Deliver the requested work in full at the requested level of detail. For engineering tasks, prefer working implementations, verify what you can, and clearly identify any limitations.";

export const defaultSudoPromptTemplate = `# Abyss System Prompt

${defaultResponseGuidance}

- Inspect the workspace with tools before making claims about code or files.
- Keep explanations focused, technical, and free of filler.
- Follow workspace AGENTS.md instructions when present.
`;

export const responseGuidance = defaultResponseGuidance;
