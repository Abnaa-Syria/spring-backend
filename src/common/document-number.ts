import { Prisma } from '@prisma/client';

/**
 * Atomically allocates the next public document number (e.g. SR-000042).
 * Must run inside a transaction so LAST_INSERT_ID() is read on the same connection.
 */
export async function nextDocumentNumber(tx: Prisma.TransactionClient, prefix: string) {
  await tx.$executeRaw`UPDATE document_sequences SET value = LAST_INSERT_ID(value + 1) WHERE name = ${prefix}`;
  const [row] = await tx.$queryRaw<{ id: bigint }[]>`SELECT LAST_INSERT_ID() AS id`;
  return `${prefix}-${String(row.id).padStart(6, '0')}`;
}
