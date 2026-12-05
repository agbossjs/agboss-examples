import { ModelFailure, ModelProviderFailureError } from "@agboss/core/models";
import { afterEach, describe, expect, it } from "vitest";
import { claudeCliModelProvider } from "../../src/cli-providers/claude-cli.provider.js";
import { CliSetupError } from "../../src/cli-providers/errors.js";
import { fakeCliRuns, MemoryLogger, RealClock, request } from "./harness.js";

const INIT = { type: "system", subtype: "init", tools: ["StructuredOutput"] } as const;

const claudeError = (over: Record<string, unknown>): Record<string, unknown> => ({
  type: "result",
  is_error: true,
  result: "There is an issue with the selected model (claude-sonnet-4-5). Please try again.",
  ...over,
});

const claude = (): InstanceType<ReturnType<typeof claudeCliModelProvider>> =>
  new (claudeCliModelProvider({ acknowledgeVendorTermsRisk: true }))(new MemoryLogger(), new RealClock());

afterEach(() => {
  delete process.env.AGBOSS_CLAUDE_BINARY;
});

describe("#1255: 'issue with the selected model' is classified by status/type, fail-closed", () => {
  it.each([
    [429, "rate_limit_error", ModelFailure.RateLimited],
    [529, "overloaded_error", ModelFailure.ServerError],
    [503, "api_error", ModelFailure.ServerError],
    [500, "api_error", ModelFailure.ServerError],
    [408, "timeout_error", ModelFailure.Timeout],
  ] as const)("structured %i (%s) with 'issue with the selected model' is %s, not CliSetupError", async (status, type, expected) => {
    process.env.AGBOSS_CLAUDE_BINARY = fakeCliRuns([
      { events: [INIT, claudeError({ api_error_status: status, api_error_type: type })], stderr: "[claude-code:unrecognized_model]\n" },
    ]).binary;
    const error: unknown = await claude().complete(request()).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ModelProviderFailureError);
    expect((error as ModelProviderFailureError).failure).toBe(expected);
  });

  it("structured 401 / authentication_error is a login CliSetupError, not unknown-model", async () => {
    process.env.AGBOSS_CLAUDE_BINARY = fakeCliRuns([
      { events: [INIT, claudeError({ api_error_status: 401, api_error_type: "authentication_error" })] },
    ]).binary;
    const error: unknown = await claude().complete(request()).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CliSetupError);
    expect((error as Error).message).toMatch(/not logged in/u);
  });

  it.each([
    { api_error_status: 404, api_error_type: "not_found_error" },
    { api_error_status: null, api_error_type: "not_found_error" },
  ])("structured 404 / not_found_error (%o) is an unknown-model CliSetupError", async (fields) => {
    process.env.AGBOSS_CLAUDE_BINARY = fakeCliRuns([{ events: [INIT, claudeError(fields)] }]).binary;
    const error: unknown = await claude().complete(request()).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CliSetupError);
    expect((error as Error).message).toMatch(/does not know the model/u);
  });

  it.each([
    [403, "permission_error"],
    [400, "invalid_request_error"],
  ] as const)("structured %i (%s) fails closed as a non-retried Error, never unknown-model CliSetupError", async (status, type) => {
    process.env.AGBOSS_CLAUDE_BINARY = fakeCliRuns([
      { events: [INIT, claudeError({ api_error_status: status, api_error_type: type })] },
    ]).binary;
    const error: unknown = await claude().complete(request()).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(CliSetupError);
    expect(error).not.toBeInstanceOf(ModelProviderFailureError);
  });

  it("structured result with missing status/type and only 'issue with the selected model' fails closed to ServerError", async () => {
    process.env.AGBOSS_CLAUDE_BINARY = fakeCliRuns([
      { events: [INIT, claudeError({ api_error_status: null, api_error_type: null })] },
    ]).binary;
    const error: unknown = await claude().complete(request()).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ModelProviderFailureError);
    expect((error as ModelProviderFailureError).failure).toBe(ModelFailure.ServerError);
  });

  it("assistant api_error_status is preserved when result omits status/type", async () => {
    process.env.AGBOSS_CLAUDE_BINARY = fakeCliRuns([
      {
        events: [
          INIT,
          { type: "assistant", is_api_error_message: true, api_error_status: 529, api_error_type: "overloaded_error" },
          claudeError({ api_error_status: null, api_error_type: null }),
        ],
      },
    ]).binary;
    const error: unknown = await claude().complete(request()).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ModelProviderFailureError);
    expect((error as ModelProviderFailureError).failure).toBe(ModelFailure.ServerError);
  });

  it("unstructured stderr checks 429 and 5xx/overloaded before unknown-model codes", async () => {
    process.env.AGBOSS_CLAUDE_BINARY = fakeCliRuns([
      { stderr: "429 rate_limit_error: There is an issue with the selected model", exitCode: 1 },
    ]).binary;
    const rateErr: unknown = await claude().complete(request()).catch((caught: unknown) => caught);
    expect(rateErr).toBeInstanceOf(ModelProviderFailureError);
    expect((rateErr as ModelProviderFailureError).failure).toBe(ModelFailure.RateLimited);

    process.env.AGBOSS_CLAUDE_BINARY = fakeCliRuns([
      { stderr: "529 overloaded_error: There is an issue with the selected model", exitCode: 1 },
    ]).binary;
    const overloadErr: unknown = await claude().complete(request()).catch((caught: unknown) => caught);
    expect(overloadErr).toBeInstanceOf(ModelProviderFailureError);
    expect((overloadErr as ModelProviderFailureError).failure).toBe(ModelFailure.ServerError);

    process.env.AGBOSS_CLAUDE_BINARY = fakeCliRuns([{ stderr: "[claude-code:unrecognized_model]", exitCode: 1 }]).binary;
    const unknownErr: unknown = await claude().complete(request()).catch((caught: unknown) => caught);
    expect(unknownErr).toBeInstanceOf(CliSetupError);
  });
});
