import { Command } from 'commander';
import chalk from 'chalk';
import * as readline from 'readline';
import {
  saveProfile,
  deleteProfile,
  listProfiles,
  getProfile,
  getDefaultProfile,
  setDefaultProfile,
  resolveCredentials,
  promptInput,
  Profile,
  GlobalOptions,
} from '../config';
import { normalizeHost } from '../host';
import { CDNProClient } from '../../client/CDNProClient';
import { handleError, CliError } from '../errors';

interface LoginOpts {
  profile?: string;
  host?: string;
  user?: string;
  secretKey?: string;
  force?: boolean;
}

/**
 * Ask before replacing an existing profile whose host or username would change.
 * Declining (or closing stdin) leaves the stored profile untouched.
 */
async function confirmProfileOverwrite(profileName: string): Promise<void> {
  process.stdin.ref();
  process.stdin.resume();

  const answer = await new Promise<string | null>((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    let answered = false;
    rl.on('close', () => { if (!answered) resolve(null); });
    rl.question(
      `Profile "${profileName}" already exists with different values. Overwrite? [y/N] `,
      (ans) => {
        answered = true;
        rl.close();
        resolve(ans);
      },
    );
  });

  process.stdin.pause();
  process.stdin.unref();

  if (answer === null || !['y', 'yes'].includes(answer.trim().toLowerCase())) {
    process.stderr.write(`Aborted: profile "${profileName}" was not changed.\n`);
    throw new CliError('CONFIG_ERROR', `Profile "${profileName}" was not changed.`, undefined, true);
  }
}

export function registerAuthCommands(parent: Command): void {
  const auth = parent
    .command('auth')
    .description('Manage credential profiles');

  // cdnpro auth login [--profile <name>] [--host <h> --user <u> --secret-key <k>]
  auth
    .command('login')
    .description('Save API credentials to a named profile')
    .option('-p, --profile <name>', 'Profile name to create or overwrite', 'default')
    .option('--host <host>', 'API host (non-interactive)')
    .option('--user <user>', 'API username (non-interactive)')
    .option('--secret-key <key>', 'API secret key (non-interactive)')
    .option('--force', 'Overwrite an existing profile without asking for confirmation')
    .action(async (opts: LoginOpts, cmd: Command) => {
      try {
        // The root command owns the same flags and consumes them before this
        // command does, so read optsWithGlobals() first (the local option stays
        // at its default) and fall back to the local one.
        const globals = cmd.optsWithGlobals<GlobalOptions>();
        const profileName = globals.profile ?? opts.profile ?? 'default';

        const flagHost = globals.host ?? opts.host;
        const flagUser = globals.user ?? opts.user;
        const flagSecret = globals.secretKey ?? opts.secretKey;

        const envHost = process.env['CDNPRO_HOST'];
        const envUser = process.env['CDNPRO_USER'];
        const envSecret = process.env['CDNPRO_SECRETKEY'];

        const flagCount = [flagHost, flagUser, flagSecret].filter(Boolean).length;
        const envCount = [envHost, envUser, envSecret].filter(Boolean).length;

        let host: string;
        let user: string;
        let secretKey: string;
        let fromPrompt = false;

        if (flagCount === 3) {
          host = flagHost!;
          user = flagUser!;
          secretKey = flagSecret!;
        } else if (flagCount > 0) {
          // Never prompt for the rest: the caller meant to run this
          // non-interactively, and mixing sources is ambiguous.
          throw new CliError(
            'CONFIG_ERROR',
            '--host, --user, and --secret-key must be supplied together (or omit all three to be prompted).',
          );
        } else if (envCount === 3) {
          host = envHost!;
          user = envUser!;
          secretKey = envSecret!;
          process.stderr.write(
            `Using CDNPRO_HOST, CDNPRO_USER and CDNPRO_SECRETKEY for profile "${profileName}".\n`,
          );
        } else {
          if (envCount > 0) {
            process.stderr.write(
              'Warning: CDNPRO_HOST, CDNPRO_USER and CDNPRO_SECRETKEY must all be set to be used; ' +
                'ignoring the partial set and prompting instead.\n',
            );
          }
          const existing = getProfile(profileName);
          console.log(`Configuring profile: ${chalk.bold(profileName)}\n`);
          host = await promptInput('API host', false, existing?.host ?? 'ngapi.cdnetworks.com');
          user = await promptInput('Username', false, existing?.user);
          secretKey = await promptInput('Secret key', true);
          fromPrompt = true;

          if (!host.trim() || !user.trim() || !secretKey.trim()) {
            throw new CliError('CONFIG_ERROR', 'Host, username, and secret key are all required.');
          }
        }

        // Validate the trimmed values for every source: flags and environment
        // variables can carry whitespace-only entries, which would otherwise
        // overwrite a working profile with unusable credentials.
        if (!user.trim() || !secretKey.trim()) {
          throw new CliError('CONFIG_ERROR', 'Host, username, and secret key are all required.');
        }

        // Strip a pasted https:// prefix or trailing slash, and reject a value
        // that is not a host at all (e.g. a command typed at the prompt).
        const profile: Profile = {
          host: normalizeHost(host),
          user: user.trim(),
          secretKey: secretKey.trim(),
        };

        const existing = getProfile(profileName);
        const changesIdentity =
          existing !== undefined &&
          (existing.host !== profile.host || existing.user !== profile.user);

        if (changesIdentity && !opts.force) {
          if (fromPrompt) {
            await confirmProfileOverwrite(profileName);
          } else {
            process.stderr.write(
              `Warning: overwriting profile "${profileName}" ` +
                `(${existing.host} / ${existing.user} -> ${profile.host} / ${profile.user}).\n`,
            );
          }
        }

        // Read count before saving to correctly detect "first profile"
        const existingBefore = listProfiles();
        const isFirstProfile = Object.keys(existingBefore).length === 0;

        await saveProfile(profileName, profile);

        if (isFirstProfile || profileName === 'default') {
          setDefaultProfile(profileName);
        }

        console.log(chalk.green(`Profile "${profileName}" saved (${profile.host}, user ${profile.user}).`));
      } catch (err) {
        handleError(err);
      }
    });

  // cdnpro auth logout [--profile <name>]
  auth
    .command('logout')
    .description('Remove a credential profile')
    .option('-p, --profile <name>', 'Profile to remove (active default profile if omitted)')
    .action(async (opts: { profile?: string }, cmd: Command) => {
      try {
        // No --profile means the profile marked (default) in `auth list`.
        // That stored name can outlive the profile itself, so an empty list
        // must not be reported as a missing named profile.
        const requested = cmd.optsWithGlobals<GlobalOptions>().profile ?? opts.profile;
        const profiles = listProfiles();
        if (!requested && Object.keys(profiles).length === 0) {
          throw new CliError('CONFIG_ERROR', 'No profiles configured. Run `cdnpro auth login`.');
        }
        const activeDefault = getDefaultProfile();
        const profileName = requested ?? activeDefault;
        if (!profiles[profileName]) {
          throw new CliError('CONFIG_ERROR', `Profile "${profileName}" not found.`);
        }
        await deleteProfile(profileName);
        console.log(chalk.green(`Profile "${profileName}" removed.`));

        if (profileName === activeDefault) {
          const remaining = Object.keys(listProfiles());
          if (remaining.length > 0) {
            setDefaultProfile(remaining[0]);
            console.log(chalk.green(`Default profile set to "${remaining[0]}".`));
          } else {
            setDefaultProfile('default');
          }
        }
      } catch (err) {
        handleError(err);
      }
    });

  // cdnpro auth list
  auth
    .command('list')
    .description('List all saved credential profiles')
    .action(() => {
      try {
        const profiles = listProfiles();
        const defaultName = getDefaultProfile();

        if (Object.keys(profiles).length === 0) {
          console.log(chalk.dim('No profiles configured. Run `cdnpro auth login`.'));
          return;
        }

        for (const [name, p] of Object.entries(profiles)) {
          const marker = name === defaultName ? chalk.green(' (default)') : '';
          const secretHint = p.secretKey ? chalk.yellow('config file') : chalk.green('keychain');
          console.log(`${chalk.bold(name)}${marker}`);
          console.log(`  host:      ${p.host}`);
          console.log(`  user:      ${p.user}`);
          console.log(`  secretKey: ${'*'.repeat(8)} (${secretHint})`);
        }
      } catch (err) {
        handleError(err);
      }
    });

  // cdnpro auth switch <profile>
  auth
    .command('switch <profile>')
    .description('Set the default credential profile')
    .action((profileName: string) => {
      try {
        const profiles = listProfiles();
        if (!profiles[profileName]) {
          throw new CliError('CONFIG_ERROR', `Profile "${profileName}" not found.`);
        }
        setDefaultProfile(profileName);
        console.log(chalk.green(`Default profile set to "${profileName}".`));
      } catch (err) {
        handleError(err);
      }
    });

  const addStatusOptions = (cmd: Command): Command =>
    cmd
      .option('-p, --profile <name>', 'Profile to test')
      .option('--host <host>', 'Override API host')
      .option('--user <user>', 'Override username')
      .option('--secret-key <key>', 'Override secret key');

  const runStatus = async (cmd: Command): Promise<void> => {
    try {
      // Same flag collision as login: --profile/--host/--user/--secret-key
      // are defined on the root command, which consumes them.
      const globals = cmd.optsWithGlobals<GlobalOptions>();
      const serverInfo = await resolveCredentials({
        profile: globals.profile,
        host: globals.host,
        user: globals.user,
        secretKey: globals.secretKey,
      });

      const client = new CDNProClient(serverInfo);
      await client.properties.list({ limit: 1 } as Record<string, unknown>);

      console.log(chalk.green('Credentials OK'));
      console.log(`  host: ${serverInfo.host}`);
      console.log(`  user: ${serverInfo.user}`);
    } catch (err) {
      handleError(err);
    }
  };

  // cdnpro auth status
  addStatusOptions(
    auth
      .command('status')
      .description('Test credentials with a lightweight API call'),
  ).action((_opts: Record<string, unknown>, cmd: Command) => runStatus(cmd));

  // cdnpro whoami (alias of auth status)
  addStatusOptions(
    parent
      .command('whoami')
      .description('Test credentials with a lightweight API call (alias of auth status)'),
  ).action((_opts: Record<string, unknown>, cmd: Command) => runStatus(cmd));
}
