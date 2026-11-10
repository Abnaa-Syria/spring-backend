import { Prisma } from '@prisma/client';
import type { AddressDto } from './customers.dto.js';
import { resolveAddressArea } from '../zones/pricing.js';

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
  dto = await resolveAddressArea(tx, dto);
  const keepArea = dto.areaId === undefined && dto.governorate === old.governorate && (dto.area ?? null) === old.area;
  const created = await tx.address.create({
    data: {
      ...dto,
      areaId: dto.areaId ?? (keepArea ? old.areaId : null),
      label: dto.label ?? old.label,
      // A text-only edit keeps the pin; a new pin replaces it and an explicit null removes it.
      latitude: dto.latitude !== undefined ? dto.latitude : old.latitude,
      longitude: dto.longitude !== undefined ? dto.longitude : old.longitude,
      customerId,
      isDefault: dto.isDefault ?? old.isDefault,
      createdById: actorId,
    },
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
