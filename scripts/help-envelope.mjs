/**
 * Whether a parsed `agboss help --json` document is the CLI's help envelope: the command is `help`
 * and `result.commands` lists the commands (a bare `result` array was the 0.1.0 shape).
 */
export function isHelpEnvelope(parsed) {
  return (
    parsed !== null &&
    typeof parsed === "object" &&
    parsed.command === "help" &&
    Array.isArray(parsed.result?.commands) &&
    parsed.result.commands.length > 0
  );
}
