import { Command } from 'commander';
import { registerAuthCommands } from './commands/auth';
import { registerPropertyCommands } from './commands/property/index';
import { registerPropertyVersionCommands } from './commands/property-version/index';
import { registerCertCommands } from './commands/cert/index';
import { registerCertVersionCommands } from './commands/cert-version/index';
import { registerDeployCommands } from './commands/deploy/index';
import { registerValidationCommands } from './commands/validation/index';
import { registerEdgeHostnameCommands } from './commands/edge-hostname/index';
import { registerPurgeCommands } from './commands/purge/index';
import { registerPrefetchCommands } from './commands/prefetch/index';
import { registerReportCommands } from './commands/report/index';
import { registerLogConfigCommands } from './commands/log-config/index';
import { registerLogAggregationPointCommands } from './commands/log-aggregation-point/index';
import { registerAnnotationCommands } from './commands/annotation/index';
import { registerHostnameCommands } from './commands/hostname/index';
import { registerHostnameHistoryCommands } from './commands/hostname-history/index';
import { registerWebhookCommands } from './commands/webhook/index';
import { registerSecretCommands } from './commands/secret/index';
import { registerServiceQuotaCommands } from './commands/service-quota/index';
import { registerApiPermissionCommands } from './commands/api-permission/index';
import { registerShieldCommands } from './commands/shield/index';
import { registerIspCommands } from './commands/isp/index';
import { registerClientRegionCommands } from './commands/client-region/index';
import { registerStagingServerCommands } from './commands/staging-server/index';
import { registerPublicIpCommands } from './commands/public-ip/index';
import { registerOriginFastRouteIpCommands } from './commands/origin-fast-route-ip/index';
import { registerIpDetailsCommands } from './commands/ip-details/index';
import { registerSystemConfigCommands } from './commands/system-config/index';
import { registerAdminCommands } from './commands/admin/index';
import { registerSchemaCommand } from './commands/schema';
import { registerCompletionCommand } from './commands/completion';
import { registerUpdateCommand } from './commands/update';
import { showExampleOnlyOptionalArgumentsAsRequired } from './help';

/** Register every command group. Kept separate from main so tests can
 *  populate the option-mapping registry without parsing argv. */
export function registerAllCommands(program: Command): void {
  registerAuthCommands(program);
  registerPropertyCommands(program);
  registerPropertyVersionCommands(program);
  registerCertCommands(program);
  registerCertVersionCommands(program);
  registerDeployCommands(program);
  registerValidationCommands(program);
  registerEdgeHostnameCommands(program);
  registerPurgeCommands(program);
  registerPrefetchCommands(program);
  registerReportCommands(program);
  registerLogConfigCommands(program);
  registerLogAggregationPointCommands(program);
  registerAnnotationCommands(program);
  registerHostnameCommands(program);
  registerHostnameHistoryCommands(program);
  registerWebhookCommands(program);
  registerSecretCommands(program);
  registerServiceQuotaCommands(program);
  registerApiPermissionCommands(program);
  registerShieldCommands(program);
  registerIspCommands(program);
  registerClientRegionCommands(program);
  registerStagingServerCommands(program);
  registerPublicIpCommands(program);
  registerOriginFastRouteIpCommands(program);
  registerIpDetailsCommands(program);
  registerSystemConfigCommands(program);
  registerAdminCommands(program);
  registerSchemaCommand(program);
  registerCompletionCommand(program);
  registerUpdateCommand(program);

  // Must run last: it walks every command registered above.
  showExampleOnlyOptionalArgumentsAsRequired(program);
}
