import assert from "node:assert/strict";
import { test } from "node:test";
import { isHelpEnvelope } from "./help-envelope.mjs";

test("the 0.1.2 `agboss help --json` envelope: the commands are under result.commands", () => {
  assert.equal(
    isHelpEnvelope({ schema: 1, ok: true, command: "help", result: { versions: {}, commands: [{ name: "chat" }] } }),
    true,
  );
});

test("another command, an empty command list or a bare result is not the help envelope", () => {
  assert.equal(isHelpEnvelope({ command: "check", result: { commands: [{ name: "chat" }] } }), false);
  assert.equal(isHelpEnvelope({ command: "help", result: { commands: [] } }), false);
  assert.equal(isHelpEnvelope({ command: "help", result: [{ name: "chat" }] }), false);
  assert.equal(isHelpEnvelope(null), false);
});
