import { printWriteResult } from '../../../output';
import { Command } from 'commander';
import { resolveCredentials, GlobalOptions } from '../../../config';
import { CDNProClient } from '../../../../client/CDNProClient';
import { handleError } from '../../../errors';
import { readBodyFile, emitValidationError, checkRequiredOption } from "../../../util";
import { getExampleBody } from '../../../../schema/synthesize';
import { validateBody } from '../../../../schema/validate';
import {
  OptionMapping,
  FILE_EXAMPLE,
  registerOptionsFromMapping,
  registerMappings,
} from '../../../option-map';

export const ADMIN_CONTACT_UPDATE_OPTIONS: OptionMapping[] = [
  ...FILE_EXAMPLE,
];

export function registerAdminContactUpdateCommand(parent: Command): void {
  const cmd = parent
    .command('update [id]')
    .description('Update a contact (PATCH; requires the root API account)');

  registerOptionsFromMapping(cmd, ADMIN_CONTACT_UPDATE_OPTIONS);
  registerMappings('admin-contact', 'update', ADMIN_CONTACT_UPDATE_OPTIONS);

  cmd.action(async (id: string | undefined, opts: Record<string, unknown>, cmdObj: Command) => {
    try {
      if (opts.example) {
        const example = getExampleBody('/ngadmin/contacts/{id}', 'patch');
        process.stdout.write(JSON.stringify(example, null, 2) + '\n');
        return;
      }

      checkRequiredOption(opts.file as string | undefined, "--file <path>");
      checkRequiredOption(id, 'id');

      const globals = cmdObj.optsWithGlobals<GlobalOptions>();
      const serverInfo = await resolveCredentials(globals);
      const client = new CDNProClient(serverInfo);

      const body = readBodyFile(opts.file as string);
      const validation = validateBody('/ngadmin/contacts/{id}', 'patch', body);
      if (!validation.valid) emitValidationError(validation, 'cdnpro admin contact update --example', globals.output);

      const reqOptions = {
        ...(globals.onBehalfOf ? { onBehalfOf: globals.onBehalfOf } : {}),
        ...(globals.verbose ? { verbose: globals.verbose } : {}),
      };

      await client.contacts.update(id, body, reqOptions);
      printWriteResult({ contactId: id }, globals.output, `Contact ${id} updated.\n`);
    } catch (err) {
      handleError(err);
    }
  });
}
