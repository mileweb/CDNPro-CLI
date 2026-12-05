import { Command } from 'commander';
import { resolveCredentials, GlobalOptions } from '../../config';
import { CDNProClient } from '../../../client/CDNProClient';
import { printJson, printTable, printJsonl, buildMeta, OutputFormat } from '../../output';
import { handleError } from '../../errors';
import { resolveOffsetOrBeforePaging, paginateCursor } from '../../paginate';
import {
  OptionMapping,
  IGNORED_SORT_OPTIONS,
  PAGINATION_OPTIONS,
  REPORT_RANGE,
  ALL,
  MAX_PAGES,
  registerOptionsFromMapping,
  buildRequestFromMapping,
  registerMappings,
} from '../../option-map';

export const VALIDATION_LIST_OPTIONS: OptionMapping[] = [
  { flag: '--from <date>',               target: 'query', param: 'startdate',             description: 'Filter by submission time (start) [default: 7 days before --to or now, whichever is earlier]' },
  { flag: '--to <date>',                 target: 'query', param: 'enddate',               description: 'Filter by submission time (end)' },
  { flag: '--property <id>',             target: 'query', param: 'propertyId',       description: 'Filter by property ID' },
  { flag: '--property-version <version>', target: 'query', param: 'propertyVersion', description: 'Filter by property version' },
  { flag: '--status <status>',           target: 'query', param: 'status',           description: 'Filter by status: waiting | in progress | failed | succeeded' },
  { flag: '--search <term>',             target: 'query', param: 'search',           description: 'Keyword search' },
  { flag: '--before <taskId>',           target: 'query', param: 'before',           description: 'Return the tasks after this one (the ID of the last task of the previous page); not with --offset' },
  ...IGNORED_SORT_OPTIONS,
  ...PAGINATION_OPTIONS,
  REPORT_RANGE,
  ALL,
  MAX_PAGES,
];

export function registerValidationListCommand(parent: Command): void {
  const cmd = parent
    .command('list')
    .description('List validation tasks, newest first');

  registerOptionsFromMapping(cmd, VALIDATION_LIST_OPTIONS);
  registerMappings('validation', 'list', VALIDATION_LIST_OPTIONS);

  cmd.action(async (opts: Record<string, unknown>, cmdObj: Command) => {
    try {
      const globals = cmdObj.optsWithGlobals<GlobalOptions>();
      const fmt = globals.output as OutputFormat | undefined;

      const { query, reqOptions } = buildRequestFromMapping(opts, VALIDATION_LIST_OPTIONS, globals);
      delete query['before'];
      delete query['offset'];

      const paging = resolveOffsetOrBeforePaging(opts, {
        resource: 'validation',
        operation: 'list',
        output: fmt,
      });

      const serverInfo = await resolveCredentials(globals);
      const client = new CDNProClient(serverInfo);

      if (paging.all) {
        await paginateCursor(
          (cursor, limit) => client.validations.list(
            { ...query, limit, ...(cursor ? { before: cursor } : {}) } as Record<string, unknown>,
            reqOptions,
          ),
          paging,
          undefined,
          'id',
        );
        return;
      }

      const { limit, offset, before } = paging;
      const pageQuery: Record<string, unknown> = { ...query, limit };
      if (before) pageQuery['before'] = before;
      else pageQuery['offset'] = offset;

      const data = await client.validations.list(pageQuery, reqOptions);
      const { items, meta } = buildMeta(data);
      meta.limit = limit;
      if (!before) meta.offset = offset;

      const effectiveFmt = fmt ?? (process.stdout.isTTY ? 'table' : 'json');
      if (effectiveFmt === 'table') {
        printTable(items);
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
