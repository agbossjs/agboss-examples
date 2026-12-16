import type { TestApp, ToolClassOf, ToolOutput } from "@agboss/core/testing";

/** One tool of the app as the agents get it (validation, timeout, errors and refusals as results): what `app.runTool` gives, without its spend. */
export async function invoked<TInput, TOutput>(
  app: TestApp,
  tool: ToolClassOf<TInput, TOutput>,
  input: TInput,
): Promise<ToolOutput<TOutput>> {
  return (await app.runTool(tool, input)).output;
}
