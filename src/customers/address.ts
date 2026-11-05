import { Prisma } from '@prisma/client';
import type { AddressDto } from './customers.dto.js';

/**
 * Addresses are never overwritten: the old row is archived and linked to its replacement.
 * Devices and not-yet-finished visits at the old address move to the new one.
 * Used by the office (customer page) and by technicians on site.
 */
export async function replaceAddress(
  tx: Prisma.TransactionClient,
  customerId: number,
  addressId: number,
  dto: AddressDto,
  actorId: number,
) {
  const old = await tx.address.findFirstOrThrow({ where: { id: addressId, customerId, archivedAt: null } });
  const created = await tx.address.create({
    data: { ...dto, label: dto.label ?? old.label, customerId, isDefault: dto.isDefault ?? old.isDefault, createdById: actorId },
  });
  await tx.address.update({
    where: { id: old.id },
    data: { archivedAt: new Date(), isDefault: false, replacedById: created.id },
  });
  await tx.customerDevice.updateMany({ where: { addressId: old.id }, data: { addressId: created.id } });
  await tx.serviceRequest.updateMany({
    where: { addressId: old.id, status: { notIn: ['COMPLETED', 'CANCELLED'] } },
    data: { addressId: created.id },
  });
  return created;
}
