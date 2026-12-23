import { Command } from 'commander';
import { registerAdminCustomerListCommand } from './list';
import { registerAdminCustomerGetCommand } from './get';
import { registerAdminCustomerCreateCommand } from './create';
import { registerAdminCustomerUpdateCommand } from './update';

export function registerAdminCustomerCommands(parent: Command): void {
  const cmd = parent
    .command('customer')
    .description('Manage customers (list and create require a reseller account)');

  registerAdminCustomerListCommand(cmd);
  registerAdminCustomerGetCommand(cmd);
  registerAdminCustomerCreateCommand(cmd);
  registerAdminCustomerUpdateCommand(cmd);
}
