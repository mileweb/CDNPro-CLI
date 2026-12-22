import { Command } from 'commander';
import { resolveCredentials, GlobalOptions } from '../../config';
import { CDNProClient } from '../../../client/CDNProClient';
import { printCreateSuccess, isHumanOutput, OutputFormat } from '../../output';
import { handleError } from '../../errors';
import { CliError } from '../../errors';
import { readBodyFile, enrichWithLocationId, validateRequestOrThrow } from "../../util";
import { waitForTask, parseWaitOptions } from '../../wait';
import { getExampleBody } from '../../../schema/synthesize';
import {
  OptionMapping,
  FILE_EXAMPLE,
  registerOptionsFromMapping,
  checkFileConflicts,
  registerMappings,
} from '../../option-map';

export const PREFETCH_CREATE_OPTIONS: OptionMapping[] = [
  { flag: '--name <name>', target: 'body', param: 'name', description: 'Friendly name for the prefetch request' },
  { flag: '--url <url>', target: 'body', param: 'fileList.url', description: 'URL to prefetch (must begin with http/https); repeatable', repeatable: true },
  { flag: '--region <region>', target: 'body', param: 'regions', description: 'Region to prefetch from; repeatable', repeatable: true },
  { flag: '--start-time <datetime>', target: 'body', param: 'startTime', description: 'RFC 3339 UTC datetime when prefetch should begin' },
  { flag: '--webhook <id>', target: 'body', param: 'webhook', description: 'Webhook ID to call on completion' },
  ...FILE_EXAMPLE,
  { flag: '--wait', target: 'cli-only', param: null, description: 'Poll until prefetch completes', boolean: true },
  { flag: '--timeout <seconds>', target: 'cli-only', param: null, description: 'Max wait time [default: 600]' },
  { flag: '--poll-interval <seconds>', target: 'cli-only', param: null, description: 'Poll frequency [default: 30]' },
];

interface CreateOpts {
  name?: string;
  url?: string[];
  region?: string[];
  startTime?: string;
  webhook?: string;
  file?: string;
  wait?: boolean;
  timeout?: string;
  pollInterval?: string;
  example?: boolean;
}

export function registerPrefetchCreateCommand(parent: Command): void {
  const cmd = parent
    .command('create')
    .description('Create a prefetch request');

  registerOptionsFromMapping(cmd, PREFETCH_CREATE_OPTIONS);
  registerMappings('prefetch', 'create', PREFETCH_CREATE_OPTIONS);

  cmd.action(async (opts: CreateOpts, cmdObj: Command) => {
    try {
      if (opts.example) {
        const example = getExampleBody('/cdn/prefetches', 'post');
        process.stdout.write(JSON.stringify(example, null, 2) + '\n');
        return;
      }

      const globals = cmdObj.optsWithGlobals<GlobalOptions>();
      const fmt = globals.output as OutputFormat | undefined;

      let body: unknown;

      if (opts.file) {
        checkFileConflicts(opts, PREFETCH_CREATE_OPTIONS);
        body = readBodyFile(opts.file);
      } else {
        const urls = opts.url ?? [];
        if (urls.length === 0) {
          throw new CliError(
            'VALIDATION',
            'At least one --url is required (or use --file)',
          );
        }

        for (const url of urls) {
          if (!/^https?:\/\//i.test(url)) {
            throw new CliError(
              'VALIDATION',
              `--url "${url}" must begin with http:// or https://`,
            );
          }
          if (url.length > 2048) {
            throw new CliError(
              'VALIDATION',
              `--url must be at most 2048 characters, got ${url.length}`,
            );
          }
        }

        const prefetchBody: Record<string, unknown> = {
          fileList: urls.map(u => ({ url: u })),
        };

        if (opts.name) prefetchBody['name'] = opts.name;
        if (opts.region) prefetchBody['regions'] = opts.region;
        if (opts.startTime) prefetchBody['startTime'] = opts.startTime;
        if (opts.webhook) prefetchBody['webhook'] = opts.webhook;

        body = prefetchBody;
      }

      validateRequestOrThrow(
        '/cdn/prefetches',
        'post',
        body,
        'cdnpro prefetch create --example',
        globals.output,
        PREFETCH_CREATE_OPTIONS,
      );

      // Validate --timeout/--poll-interval before the request: a bad value must not
      // surface after the task has already been created.
      const waitOpts = opts.wait ? parseWaitOptions(opts, { timeout: 600, pollInterval: 30 }) : undefined;

      const serverInfo = await resolveCredentials(globals);
      const client = new CDNProClient(serverInfo);

      const reqOptions = {
        ...(globals.onBehalfOf ? { onBehalfOf: globals.onBehalfOf } : {}),
        ...(globals.verbose ? { verbose: globals.verbose } : {}),
      };

      const raw = await client.prefetches.create(body, { ...reqOptions, raw: true }) as { obj: Record<string, unknown>; ctx: { _res: { headers: Record<string, string | string[] | undefined> } } };
      const data = enrichWithLocationId(raw);
      const id = data['id'] as string;

      if (opts.wait) {
        const taskId = data['id'] as string | undefined;
        if (!taskId) throw new CliError('ERROR', 'Server did not return a task ID; cannot poll');

        // Polling must carry the same On-Behalf-Of as the create call, or a reseller
        // would poll their own account and fail after a successful create.
        const pollReqOptions = {
          ...(globals.onBehalfOf ? { onBehalfOf: globals.onBehalfOf } : {}),
          verbose: globals.verbose ?? 0,
        };

        const human = isHumanOutput(fmt);
        if (human) printCreateSuccess('Prefetch', 'prefetchId', String(taskId), fmt);

        await waitForTask(
          (id) => client.prefetches.get(id, pollReqOptions) as Promise<unknown>,
          String(taskId),
          { taskType: 'prefetch', ...waitOpts!, outputFormat: fmt },
        );

        // In machine output the create envelope is emitted only after the wait
        // succeeds, so a timeout or failure leaves stdout with one document:
        // the error envelope.
        if (!human) printCreateSuccess('Prefetch', 'prefetchId', String(taskId), fmt);
        return;
      }

      printCreateSuccess('Prefetch', 'prefetchId', id, fmt);
    } catch (err) {
      handleError(err);
    }
  });
}
