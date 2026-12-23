#!/usr/bin/env node
import { Command, CommanderError } from 'commander';
import chalk from 'chalk';
import { registerAllCommands } from './register-commands';
import {
  handleError,
  handleCommanderError,
  outputOptionFromArgv,
  setErrorOutput,
  setVerbose,
  CliError,
} from './errors';
import { validateOutputOption } from './util';
import { scheduleUpdateCheck, printUpdateNotice, CURRENT_VERSION } from './updater';

const program = new Command();

// Commander prints parse errors and the help shown for a command invoked
// without its subcommand to stderr itself before exiting. Buffer that text so
// handleCommanderError can either show it (interactive terminal) or replace it
// with the JSON error envelope (scripts and agents).
let commanderStderr = '';
program.configureOutput({
  writeErr: (str) => { commanderStderr += str; },
});

program
  .name('cdnpro')
  .description('CDN Pro CLI — manage CDN properties, certificates, deployments, and more')
  .version(CURRENT_VERSION)
  // Let Commander throw instead of exiting so every error shares one exit path.
  .exitOverride()
  // Global options inherited by all subcommands
  .option('-p, --profile <name>', 'Credential profile to use')
  .option('--host <host>', 'Override API host')
  .option('--user <user>', 'Override API username')
  .option('--secret-key <key>', 'Override API secret key')
  .option('-o, --output <format>', 'Output format: table | json | jsonl')
  .option('--no-color', 'Disable colored output')
  .option('-v, --verbose', 'Increase verbosity (-vv for more)', (_, prev: number) => prev + 1, 0)
  .option('--on-behalf-of <id>', 'On-Behalf-Of customer ID (resellers only)')
  .hook('preAction', (_thisCmd, actionCmd) => {
    const globals = actionCmd.optsWithGlobals();
    try {
      validateOutputOption(globals.output);
    } catch (err) {
      handleError(err);
    }
    setErrorOutput(globals.output as string | undefined);
    setVerbose(globals.verbose as number | undefined);

    // Commander stores --no-color as `color: false`.
    if (globals.color === false) {
      chalk.level = 0;
    }
    // Only real commands trigger the (cached, detached) update check —
    // not --version / --help, which exit before any action runs.
    scheduleUpdateCheck();
  })
  .hook('postAction', () => {
    // Print a one-line update notice to stderr after the command completes
    // (only when stderr is a terminal; no-op when piped).
    printUpdateNotice();
  });

// Register command groups
registerAllCommands(program);

// Unknown commands
program.on('command:*', (operands: string[]) => {
  // This event fires before any preAction hook, so --output has not been
  // recorded yet; read it from argv so an explicit format (`-o json` in a
  // terminal, `-o table` when piped) is honored for this error too.
  setErrorOutput(outputOptionFromArgv(process.argv.slice(2)));
  handleError(
    new CliError(
      'ERROR',
      `Unknown command: ${operands.join(' ')}. Run \`cdnpro --help\` to see available commands.`,
    ),
  );
});

program.parseAsync(process.argv).catch((err: unknown) => {
  if (err instanceof CommanderError) {
    handleCommanderError(err, {
      stderrText: commanderStderr,
      output: outputOptionFromArgv(process.argv.slice(2)),
    });
  }
  // Errors raised before any preAction hook have no recorded --output either.
  setErrorOutput(outputOptionFromArgv(process.argv.slice(2)));
  handleError(err);
});
