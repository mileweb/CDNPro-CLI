import { Command } from 'commander';

/**
 * Commands that accept `--example` declare their positional arguments as
 * optional (`update [id]`) so Commander does not reject
 * `cdnpro property update --example` before the action can print the example.
 * The argument is still required for a real request (the action checks it), so
 * help text must not present it as optional.
 *
 * Commander renders arguments in two places, neither of which follows the
 * other: the command's own `Usage:` line and its parent's `Commands:` list
 * (`subcommandTerm`, which ignores `.usage()`). Fix both, walking the whole
 * tree so every such command is covered without per-command edits.
 */
export function showExampleOnlyOptionalArgumentsAsRequired(root: Command): void {
  const walk = (cmd: Command): void => {
    for (const child of cmd.commands) {
      if (hasExampleOnlyOptionalArguments(child)) {
        const args = child.registeredArguments.map(requiredName).join(' ');
        child.usage(`[options] ${args}`);
      }
      walk(child);
    }
    if (cmd.commands.some(hasExampleOnlyOptionalArguments)) {
      cmd.configureHelp({ subcommandTerm: (sub: Command) => subcommandTerm(sub) });
    }
  };
  walk(root);
}

function hasExampleOnlyOptionalArguments(cmd: Command): boolean {
  return (
    cmd.registeredArguments.length > 0 &&
    cmd.registeredArguments.some((arg) => !arg.required) &&
    cmd.options.some((option) => option.long === '--example')
  );
}

function requiredName(arg: Command['registeredArguments'][number]): string {
  return `<${arg.name()}${arg.variadic ? '...' : ''}>`;
}

/** Commander's default term, with example-only optional arguments shown as required. */
function subcommandTerm(cmd: Command): string {
  const exampleOnly = hasExampleOnlyOptionalArguments(cmd);
  const args = cmd.registeredArguments
    .map((arg) => {
      if (exampleOnly) return requiredName(arg);
      const name = `${arg.name()}${arg.variadic ? '...' : ''}`;
      return arg.required ? `<${name}>` : `[${name}]`;
    })
    .join(' ');
  const alias = cmd.aliases()[0];
  return (
    cmd.name() +
    (alias ? '|' + alias : '') +
    (cmd.options.length ? ' [options]' : '') +
    (args ? ' ' + args : '')
  );
}
