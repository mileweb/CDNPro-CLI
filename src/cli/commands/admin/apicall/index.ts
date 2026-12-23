import { Command } from 'commander';
import { registerAdminApiCallListCommand } from './list';
import { registerAdminApiCallCountsCommand } from './counts';
import { registerAdminApiCallGetCommand } from './get';

export function registerAdminApiCallCommands(parent: Command): void {
  const cmd = parent
    .command('apicall')
    .description('View the API call audit log for the current customer');

  registerAdminApiCallListCommand(cmd);
  registerAdminApiCallCountsCommand(cmd);
  registerAdminApiCallGetCommand(cmd);
}
