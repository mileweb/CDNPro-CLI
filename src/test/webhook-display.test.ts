import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { WEBHOOK_LIST_COLUMNS } from '../cli/commands/webhook/list';
import { lookupOperation } from '../schema/query';
import { getResponseSchema, getSpec } from '../schema/loader';

/** Resolve a possibly-$ref schema node. */
function deref(schema: unknown): Record<string, unknown> | undefined {
  if (schema === null || typeof schema !== 'object') return undefined;
  const obj = schema as Record<string, unknown>;
  if (typeof obj.$ref !== 'string') return obj;
  return obj.$ref.split('/').slice(1).reduce<unknown>(
    (node, key) => (node as Record<string, unknown> | undefined)?.[key],
    getSpec() as unknown,
  ) as Record<string, unknown> | undefined;
}

test('every webhook list table column is a field of the list response', () => {
  const entry = lookupOperation('webhook', 'list');
  assert.ok(entry, 'webhook.list has no OpenAPI operation mapping');

  const { schema } = getResponseSchema(entry.path, entry.method);
  const body = deref(schema);
  const webhooks = deref(
    (body?.['properties'] as Record<string, unknown> | undefined)?.['webhooks'],
  );
  const item = deref(webhooks?.['items']);
  const fields = Object.keys((item?.['properties'] ?? {}) as Record<string, unknown>);

  const missing = WEBHOOK_LIST_COLUMNS.filter((column) => !fields.includes(column));
  assert.deepEqual(
    missing,
    [],
    'webhook list table columns missing from the list response schema',
  );
});
