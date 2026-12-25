import { generateApiKey, getApiKeyPrefix, hashApiKey } from '@signalpipe/shared';
import { prisma } from './index.js';

async function main(): Promise<void> {
  const tenantName = process.env.SEED_TENANT_NAME ?? 'Demo Shop';
  const configuredApiKey = process.env.SEED_API_KEY?.trim();
  const isGenerated = !configuredApiKey;
  const rawApiKey = configuredApiKey || generateApiKey();
  const apiKeyHash = hashApiKey(rawApiKey);
  const apiKeyPrefix = getApiKeyPrefix(rawApiKey);

  const tenant = await prisma.tenant.upsert({
    where: { apiKeyHash },
    update: { name: tenantName, apiKeyPrefix },
    create: {
      name: tenantName,
      apiKeyHash,
      apiKeyPrefix,
    },
  });

  console.info(
    `Seeded tenant "${tenant.name}" (id: ${tenant.id}, keyPrefix: ${tenant.apiKeyPrefix})`,
  );
  if (isGenerated) {
    console.info(`Generated API key (save now — shown once): ${rawApiKey}`);
  } else {
    console.info('Used SEED_API_KEY from environment (raw key not printed).');
  }
}

main()
  .catch((error: unknown) => {
    console.error('Seed failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
