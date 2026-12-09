/**
 * Encrypts integration signing secrets that were stored in plaintext.
 *
 * Integrations created before secret encryption keep the plaintext secret in
 * `secretKeyHash`. This script rewrites each one to the encrypted `secretKeyEnc`
 * form and removes the plaintext. The signing secret itself does not change, so
 * senders (CI pipelines, agents) keep working without any change.
 *
 * Usage:
 *   INTEGRATION_SECRET_ENCRYPTION_KEY=<64 hex chars> npx tsx scripts/migrate-integration-secrets.ts          # dry run
 *   INTEGRATION_SECRET_ENCRYPTION_KEY=<64 hex chars> npx tsx scripts/migrate-integration-secrets.ts --apply  # write
 *
 * Before --apply: take a backup (scripts/dynamodb-backup.sh) and make sure the SAME
 * key is set in the application's environment, or the app cannot read the secrets.
 * The script never prints secrets.
 */

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, ScanCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { migrateIntegrationItem, type IntegrationItem } from "../src/lib/integrations/migrate";

const TABLE = process.env.DYNAMODB_TABLE_CONFIG || "ollinai-config";
const apply = process.argv.includes("--apply");

async function main() {
  const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));
  let migrated = 0;
  let skipped = 0;
  let startKey: Record<string, unknown> | undefined;

  do {
    const page = await client.send(
      new ScanCommand({
        TableName: TABLE,
        FilterExpression: "begins_with(SK, :sk)",
        ExpressionAttributeValues: { ":sk": "INTEGRATION#" },
        ExclusiveStartKey: startKey,
      })
    );
    for (const raw of page.Items ?? []) {
      const item = raw as IntegrationItem;
      const result = migrateIntegrationItem(item);
      if (result.action === "skip") {
        skipped++;
        console.log(`skip     ${item.PK} ${item.SK}: ${result.reason}`);
        continue;
      }
      migrated++;
      console.log(`${apply ? "migrate " : "would migrate"} ${item.PK} ${item.SK}`);
      if (apply) {
        // Conditional on the plaintext still being there, so a concurrent rotation is not overwritten.
        await client.send(
          new UpdateCommand({
            TableName: TABLE,
            Key: { PK: item.PK, SK: item.SK },
            UpdateExpression: "SET entityData.secretKeyEnc = :enc REMOVE entityData.secretKeyHash",
            ConditionExpression: "attribute_exists(entityData.secretKeyHash) OR attribute_exists(entityData.secretKeyEnc)",
            ExpressionAttributeValues: { ":enc": result.item.entityData?.secretKeyEnc },
          })
        );
      }
    }
    startKey = page.LastEvaluatedKey;
  } while (startKey);

  console.log(`\n${apply ? "Migrated" : "Would migrate"}: ${migrated}. Skipped: ${skipped}.`);
  if (!apply) console.log("Dry run. Re-run with --apply to write.");
}

main().catch((err) => {
  console.error("Migration failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
