/**
 * The no-workflow composition: a plain, skills-driven Deep Agent over the same
 * workspace, with no machine, no control tools and no per-state gating.
 */
import { createDeepAgent } from "deepagents";
import { createFileOperationTools } from "../core/file-operations.js";
import { z } from "zod";
import { asCompiledAgentGraph, wholeMessagesField, type CompiledAgentGraph } from "../core/deepagents.js";
import { TOOL_MOCK_MIDDLEWARE_NAME } from "../core/tool-mocks.js";
import { pricingTableFor } from "../core/usage.js";
import { withoutDeletion } from "../core/workspace-router.js";
import { claudePromptCacheMiddleware } from "../workflow/prompt-cache.js";
import { createTelemetryMiddleware } from "./telemetry-middleware.js";
import {
  fileReadMiddleware,
  frameworkPassthrough,
  todoMiddleware,
  type AssemblyContext,
} from "./compose.js";

/**
 * A skill source as upstream's middleware wants it: a leading-slash,
 * trailing-slash POSIX path. The assembly's own sources are workspace-relative
 * (`skills/`); only the plain composition hands them to upstream, so the
 * conversion lives at that one boundary.
 */
function asSkillSource(source: string): string {
  return `/${source.replace(/^\/+/, "").replace(/\/+$/, "")}/`;
}

/** Compose the plain agent: its graph, and whether the host's tool-mock middleware is among its middleware. */
export function composePlain(
  ctx: AssemblyContext,
  systemPrompt: string,
): { graph: CompiledAgentGraph; toolMocks: boolean } {
  // No workflow, so no declared model: every call is the assembly's own model's.
  const pricing = pricingTableFor(ctx.pricing, undefined);
  // The host's middleware rides after the runtime's own, as on the governed path;
  // the telemetry leads, so a call's span wraps everything the call passes through.
  const middleware = [
    createTelemetryMiddleware({ telemetry: ctx.telemetry, ...(pricing ? { pricing } : {}) }),
    todoMiddleware(),
    ...fileReadMiddleware(ctx),
    ...(ctx.params.middleware ?? []),
    // After the host's, so its markers land on the request as sent. Nothing in a plain
    // agent's system message changes between calls, so the marker goes on its last block.
    claudePromptCacheMiddleware("last"),
  ];
  const deepAgent = createDeepAgent({
    model: ctx.model,
    // Without `delete`: Deep Agents' own recursive `delete` tool stays out, and
    // `remove_file` is the agent's one way to delete a file.
    backend: withoutDeletion(ctx.backend),
    // No machine, so there are no states to vary disclosure by: upstream's
    // skills middleware discloses every skill of the declared sources, which is
    // exactly right here and exactly wrong under a workflow.
    skills: ctx.skillSources.map(asSkillSource),
    // The file tools are Deep Agents' plus the runtime's file operations, as on
    // the governed path; no kernel runs here, so read-only mounts are what refuse.
    tools: [...createFileOperationTools(ctx), ...(ctx.params.tools ?? [])],
    middleware,
    systemPrompt: { prefix: systemPrompt, base: null },
    // Whole checkpoints where the host asked for them; Deep Agents' delta channel otherwise.
    ...(ctx.params.messageCheckpoints === "whole"
      ? { stateSchema: z.object({ messages: wholeMessagesField() }) }
      : {}),
    checkpointer: ctx.checkpointer,
    ...frameworkPassthrough(ctx.params),
  });
  return {
    graph: asCompiledAgentGraph(deepAgent.graph),
    toolMocks: middleware.some((m) => m.name === TOOL_MOCK_MIDDLEWARE_NAME),
  };
}
