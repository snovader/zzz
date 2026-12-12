import type { Snapshot } from './types.ts';

interface Tool {
    name: string;
    description: string;
    inputSchema: object;
    annotations: { readOnlyHint: boolean; untrustedContentHint: boolean };
    // A result, or a promise of one
    execute: (input: unknown) => unknown;
}
export function registerBuildTools(
    snapshot: Snapshot,
    select: (id: number) => void
): (() => void) | undefined {
    const context = (
        document as Document & {
            modelContext?: {
                registerTool: (
                    tool: Tool,
                    options: { signal: AbortSignal }
                ) => void | Promise<void>;
            };
        }
    ).modelContext;
    if (!context?.registerTool) {
        return undefined;
    }
    const controller = new AbortController();
    const tools: Tool[] = [
        {
            name: 'inspect_imported_builds',
            description:
                'Read the locally imported ZZZ roster, or the detailed equipped build for one Agent. Does not refresh HoYoLAB data.',
            inputSchema: {
                type: 'object',
                properties: { agentId: { type: 'integer' } },
                additionalProperties: false
            },
            annotations: { readOnlyHint: true, untrustedContentHint: true },
            execute(input) {
                if (
                    !input ||
                    typeof input !== 'object' ||
                    Array.isArray(input)
                ) {
                    throw new Error('Expected an object.');
                }
                const args = input as Record<string, unknown>;
                if (Object.keys(args).some(k => k !== 'agentId')) {
                    throw new Error('Unknown field.');
                }
                if (args.agentId !== undefined) {
                    if (!Number.isInteger(args.agentId)) {
                        throw new TypeError('agentId must be an integer.');
                    }
                    const agent = snapshot.agents.find(
                        a => a.id === args.agentId
                    );
                    if (!agent) {
                        throw new Error('Agent is not in this import.');
                    }
                    return { importedAt: snapshot.completedAt, agent };
                }
                return {
                    importedAt: snapshot.completedAt,
                    agents: snapshot.agents.map(a => ({
                        id: a.id,
                        name: a.name,
                        level: a.level,
                        discCount: a.discs.length
                    }))
                };
            }
        },
        {
            name: 'view_agent_build',
            description:
                'Open an imported Agent’s build in the visible build browser. Does not change equipment or import data.',
            inputSchema: {
                type: 'object',
                properties: { agentId: { type: 'integer' } },
                required: ['agentId'],
                additionalProperties: false
            },
            annotations: { readOnlyHint: false, untrustedContentHint: false },
            async execute(input) {
                const args = input as Record<string, unknown> | null;
                if (
                    !args ||
                    typeof args !== 'object' ||
                    Object.keys(args).some(k => k !== 'agentId') ||
                    !Number.isInteger(args.agentId)
                ) {
                    throw new Error('Expected an integer agentId.');
                }
                const agent = snapshot.agents.find(a => a.id === args.agentId);
                if (!agent) {
                    throw new Error('Agent is not in this import.');
                }
                select(agent.id);
                await new Promise<void>(resolve => {
                    requestAnimationFrame(() => {
                        requestAnimationFrame(() => resolve());
                    });
                });
                return { view: 'agents', agentId: agent.id, name: agent.name };
            }
        }
    ];
    for (const tool of tools) {
        try {
            void Promise.resolve(
                context.registerTool(tool, { signal: controller.signal })
            ).catch(() => {});
        } catch {
            /* Optional browser capability. */
        }
    }
    return () => controller.abort();
}
