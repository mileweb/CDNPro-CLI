import { Command } from 'commander';
import { registerAdminCustomerCommands } from './customer/index';
import { registerAdminContactCommands } from './contact/index';
import { registerAdminApiAccountCommands } from './api-account/index';
import { registerAdminApiCallCommands } from './apicall/index';

export function registerAdminCommands(parent: Command): void {
  const admin = parent
    .command('admin')
    .description('Manage customers, contacts, API accounts, and the API call audit log (/ngadmin/ endpoints)')
    .addHelpText('after', `
Account scope:
  Only "customer list" and "customer create" require a reseller account.
  A non-reseller account can get and update its own customer (except the
  configs object, which only a reseller may change), manage its own contacts
  and API accounts, and read its own API calls.
  Each customer has a root API account (customer.apiName / customer.apiKey)
  with full privileges over the customer's resources. API accounts of type
  read-only or operator can read API accounts, contacts, and API calls, but
  cannot create, update, or delete contacts or API accounts.`);

  registerAdminCustomerCommands(admin);
  registerAdminContactCommands(admin);
  registerAdminApiAccountCommands(admin);
  registerAdminApiCallCommands(admin);
}
