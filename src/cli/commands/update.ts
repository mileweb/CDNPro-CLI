import { Command } from 'commander';
import chalk from 'chalk';
import {
  CURRENT_VERSION,
  buildUpdateCheck,
  fetchLatestVersion,
  isNewer,
  detectInstallInfo,
  buildUpdateCommand,
  runUpdateCommand,
} from '../updater';
import { print, OutputFormat } from '../output';
import { handleError, CliError } from '../errors';
import { promptInput } from '../config';

export function registerUpdateCommand(parent: Command): void {
  parent
    .command('update')
    .description('Update cdnpro-cli to the latest version')
    .option('--check', 'Only check if an update is available; do not install')
    .option('-y, --yes', 'Skip confirmation prompt')
    .action(async (opts: { check?: boolean; yes?: boolean }, cmdObj: Command) => {
      // --output json|jsonl turns `--check` into a reporting command: one JSON
      // document on stdout and nothing else. The install path keeps its human
      // output, since prompting and the package manager both write to stdout.
      const format = cmdObj.optsWithGlobals<{ output?: OutputFormat }>().output;
      const asJson = opts.check === true && (format === 'json' || format === 'jsonl');

      // 1. Detect install scope first — fail fast for npx
      const installInfo = detectInstallInfo();

      if (installInfo.scope === 'npx') {
        if (asJson) {
          print(buildUpdateCheck(CURRENT_VERSION, undefined, 'npx'), format);
        } else {
          console.log(
            chalk.dim(
              'No persistent install found (running via npx).\n' +
                'npx always uses the latest published version — no update needed.',
            ),
          );
        }
        process.exit(0);
      }

      // 2. Fetch latest version from registry
      if (!asJson) process.stdout.write('Checking npm registry... ');
      let latest: string;
      try {
        latest = await fetchLatestVersion();
      } catch (err) {
        const message =
          `Could not reach npm registry: ${err instanceof Error ? err.message : String(err)}`;
        if (asJson) {
          // Emit the usual error envelope so a JSON caller gets a document on
          // stdout instead of an empty stream and a line on stderr.
          handleError(new CliError('ERROR', message));
        }
        process.stdout.write(chalk.red('failed\n'));
        process.stderr.write(`${message}\n`);
        process.exit(1);
      }
      if (!asJson) process.stdout.write(chalk.dim('done\n'));

      // 3. Compare versions
      if (!isNewer(CURRENT_VERSION, latest)) {
        if (asJson) {
          print(buildUpdateCheck(CURRENT_VERSION, latest, installInfo.scope), format);
        } else {
          console.log(
            chalk.green(`Already on the latest version (${CURRENT_VERSION}).`),
          );
        }
        process.exit(0);
      }

      // 4. Build the correct update command for this install scope
      const updateCmd = buildUpdateCommand(installInfo);
      if (!updateCmd) {
        // Should not be reachable given the npx guard above, but be safe
        if (asJson) {
          print(buildUpdateCheck(CURRENT_VERSION, latest, installInfo.scope), format);
        } else {
          console.log(chalk.dim('No update command could be determined.'));
        }
        process.exit(0);
      }

      // 5. Show what will run
      if (!asJson) {
        console.log(
          `Update available: ${chalk.dim(CURRENT_VERSION)} → ${chalk.green(latest)}`,
        );
        console.log(chalk.dim(`Command: ${updateCmd.description}`));
      }

      // --check: report status and exit without installing
      if (opts.check) {
        if (asJson) {
          print(buildUpdateCheck(CURRENT_VERSION, latest, installInfo.scope), format);
        }
        // 1 means "update available" and is the contract in both output modes.
        process.exit(1);
      }

      // 6. Confirm unless --yes
      if (!opts.yes) {
        const answer = await promptInput('\nProceed with update? [y/N] ');
        if (answer.trim().toLowerCase() !== 'y') {
          console.log(chalk.dim('Aborted.'));
          process.exit(0);
        }
      }

      // 7. Run the update
      console.log('');
      const exitCode = await runUpdateCommand(updateCmd);
      process.exit(exitCode);
    });
}
