import { Command } from 'commander';
import { resolveCredentials, GlobalOptions } from '../../config';
import { CDNProClient } from '../../../client/CDNProClient';
import { printJson, printTable, printJsonl, buildMeta, OutputFormat } from '../../output';
import { handleError } from '../../errors';
import { resolveListPaging, paginateOffset } from '../../paginate';
import {
  OptionMapping,
  PAGINATION_OPTIONS,
  REPORT_RANGE,
  ALL,
  MAX_PAGES,
  registerOptionsFromMapping,
  buildRequestFromMapping,
  registerMappings,
} from '../../option-map';

export const WEBHOOK_LIST_OPTIONS: OptionMapping[] = [
  ...PAGINATION_OPTIONS,
  REPORT_RANGE,
  ALL,
  MAX_PAGES,
];

/**
 * Columns shown by `--output table`, most useful first.
 *
 * `webhook list` returns the call statistics as top-level fields, so the explicit list keeps the
 * table stable instead of following whichever keys a row happens to carry. `webhook get` keeps the
 * API's `metaData` container as it is, because that is how the response is nested.
 */
export const WEBHOOK_LIST_COLUMNS: string[] = [
  'id',
  'name',
  'lastStatus',
  'lastDurationInSec',
  'totalCalls',
  'lastCallTime',
  'lastUpdateTime',
  'hasCredentials',
];

export function registerWebhookListCommand(parent: Command): void {
  const cmd = parent
    .command('list')
    .description('List webhooks');

  registerOptionsFromMapping(cmd, WEBHOOK_LIST_OPTIONS);
  registerMappings('webhook', 'list', WEBHOOK_LIST_OPTIONS);

  cmd.action(async (opts: Record<string, unknown>, cmdObj: Command) => {
    try {
      const globals = cmdObj.optsWithGlobals<GlobalOptions>();
      const fmt = globals.output as OutputFormat | undefined;

      const { query, reqOptions } = buildRequestFromMapping(opts, WEBHOOK_LIST_OPTIONS, globals);

      const paging = resolveListPaging(opts, {
        resource: 'webhook',
        operation: 'list',
        output: fmt,
      });

      const serverInfo = await resolveCredentials(globals);
      const client = new CDNProClient(serverInfo);

      if (paging.all) {
        await paginateOffset(
          (limit, offset) => client.webhooks.list({ ...query, limit, offset }, reqOptions),
          paging,
        );
        return;
      }

      const { limit, offset } = paging;
      const data = await client.webhooks.list({ ...query, limit, offset }, reqOptions);
      const { items, meta } = buildMeta(data);
      meta.limit = limit;
      meta.offset = offset;

      const effectiveFmt = fmt ?? (process.stdout.isTTY ? 'table' : 'json');
      if (effectiveFmt === 'table') {
        printTable(items, WEBHOOK_LIST_COLUMNS);
      } else if (effectiveFmt === 'jsonl') {
        printJsonl(items);
      } else {
        printJson(items, meta);
      }
    } catch (err) {
      handleError(err);
    }
  });
}
