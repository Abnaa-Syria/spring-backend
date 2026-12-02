import { BadRequestException, ConflictException } from '@nestjs/common';
import { PaymentMethod, Prisma } from '@prisma/client';
import { nextDocumentNumber } from '../common/document-number.js';
import { normalizeLines, recordMovement } from '../inventory/stock-ledger.js';
import { SERVICE_KIND_FEE_LABEL, feeToInvoice } from '../zones/pricing.js';

type Tx = Prisma.TransactionClient;

export interface IssueVisitInvoiceInput {
  serviceRequestId: number;
  technicianId: number;
  actorUserId: number;
  idempotencyKey: string;
  items: { productId: number; quantity: number }[];
  payment: { method: PaymentMethod; reference?: string; receiptFileId?: number };
}

const invoiceInclude = {
  items: true,
  payments: { select: { id: true, method: true, amount: true, status: true, reference: true } },
} satisfies Prisma.InvoiceInclude;

/**
 * Issues the invoice for a technician visit. In ONE transaction it:
 *   - prices lines from the central price list (technicians cannot set prices),
 *   - deducts the products from the technician's custody warehouse (SALE movements linked to the invoice lines),
 *   - records the payment, and for cash adds a COLLECTION to the technician's cash custody.
 * Re-sending the same idempotencyKey returns the already-issued invoice instead of creating a second one.
 */
export async function issueVisitInvoice(tx: Tx, input: IssueVisitInvoiceInput) {
  const existing = await tx.invoice.findUnique({ where: { idempotencyKey: input.idempotencyKey }, include: invoiceInclude });
  if (existing) {
    if (existing.serviceRequestId !== input.serviceRequestId) throw new ConflictException('Idempotency key reused');
    return existing;
  }

  const request = await tx.serviceRequest.findUniqueOrThrow({ where: { id: input.serviceRequestId } });
  const already = await tx.invoice.findUnique({ where: { serviceRequestId: request.id } });
  if (already) throw new ConflictException(`تم إصدار فاتورة لهذه الزيارة بالفعل (${already.number})`);

  const lines = normalizeLines(input.items);
  const fee = await feeToInvoice(tx, request);
  if (lines.length === 0 && fee.lte(0)) throw new BadRequestException('أضف منتجاً واحداً على الأقل');

  const products = await tx.product.findMany({ where: { id: { in: lines.map((l) => l.productId) } } });
  const byId = new Map(products.map((p) => [p.id, p]));
  for (const l of lines) {
    const p = byId.get(l.productId);
    if (!p || !p.isActive) throw new BadRequestException(`المنتج ${l.productId} غير متاح`);
  }

  const warehouse = await tx.warehouse.findUnique({ where: { technicianId: input.technicianId } });
  if (!warehouse) throw new BadRequestException('لا توجد عهدة مسجلة لهذا الفني');

  // A device under a "free stage changes" offer gets its cartridges at no charge until the offer ends.
  const device = request.deviceId ? await tx.customerDevice.findUnique({ where: { id: request.deviceId }, select: { freeChangesUntil: true } }) : null;
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const freeCartridges = !!device?.freeChangesUntil && device.freeChangesUntil >= today;
  const priced = lines.map((l) => {
    const p = byId.get(l.productId)!;
    const unitPrice = freeCartridges && p.type === 'CARTRIDGE' ? new Prisma.Decimal(0) : p.price;
    return { ...l, unitPrice, lineTotal: unitPrice.mul(l.quantity), description: byId.get(l.productId)!.nameAr };
  });
  const total = priced.reduce((s, l) => s.plus(l.lineTotal), fee);

  if (total.gt(0) && input.payment.method !== 'CASH' && !input.payment.reference && !input.payment.receiptFileId) {
    throw new BadRequestException('الدفع الإلكتروني يحتاج رقم مرجع التحويل أو صورة الإيصال');
  }

  const invoice = await tx.invoice.create({
    data: {
      number: await nextDocumentNumber(tx, 'INV'),
      customerId: request.customerId,
      serviceRequestId: request.id,
      technicianId: input.technicianId,
      subtotal: total,
      total,
      idempotencyKey: input.idempotencyKey,
      issuedById: input.actorUserId,
      items: {
        create: [
          ...(fee.gt(0) ? [{ description: SERVICE_KIND_FEE_LABEL[request.kind], unitPrice: fee, quantity: 1, lineTotal: fee }] : []),
          ...priced.map((l) => ({
            productId: l.productId, description: l.description, unitPrice: l.unitPrice, quantity: l.quantity, lineTotal: l.lineTotal,
          })),
        ],
      },
    },
    include: { items: true },
  });

  for (const item of invoice.items.filter((i) => i.productId != null)) {
    await recordMovement(tx, {
      type: 'SALE',
      productId: item.productId!,
      quantity: item.quantity,
      fromWarehouseId: warehouse.id,
      invoiceItemId: item.id,
      note: invoice.number,
      createdById: input.actorUserId,
    });
  }

  // Nothing to collect (free changes under an offer): the invoice still records the parts that left custody.
  if (total.lte(0)) return tx.invoice.findUniqueOrThrow({ where: { id: invoice.id }, include: invoiceInclude });

  const isCash = input.payment.method === 'CASH';
  const payment = await tx.payment.create({
    data: {
      invoiceId: invoice.id,
      method: input.payment.method,
      amount: total,
      // Transfer screenshots don't prove the money arrived: the office confirms them.
      status: isCash ? 'CONFIRMED' : 'PENDING_VERIFICATION',
      reference: input.payment.reference,
      receiptFileId: input.payment.receiptFileId,
      technicianId: input.technicianId,
    },
  });
  if (isCash) {
    await tx.cashLedgerEntry.create({
      data: {
        technicianId: input.technicianId, type: 'COLLECTION', amount: total, paymentId: payment.id,
        note: invoice.number, createdById: input.actorUserId,
      },
    });
  }

  return tx.invoice.findUniqueOrThrow({ where: { id: invoice.id }, include: invoiceInclude });
}

/**
 * Voids an invoice with a documented reason. Products go back to the warehouse they left from,
 * pending payments are rejected, and confirmed cash is reversed out of the technician's custody (refunded).
 */
export async function voidInvoice(tx: Tx, invoiceId: number, reason: string, actorUserId: number) {
  await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${invoiceId} FOR UPDATE`;
  const inv = await tx.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    include: { items: { include: { stockMovements: true } }, payments: { include: { cashEntry: true } } },
  });
  if (inv.status === 'VOID') throw new ConflictException('الفاتورة ملغاة بالفعل');
  const note = `إلغاء ${inv.number}: ${reason}`;

  for (const item of inv.items) {
    for (const m of item.stockMovements.filter((x) => x.type === 'SALE' && x.fromWarehouseId)) {
      await recordMovement(tx, {
        type: 'ADJUSTMENT_IN', productId: m.productId, quantity: m.quantity, toWarehouseId: m.fromWarehouseId!,
        invoiceItemId: item.id, note, createdById: actorUserId, approvedById: actorUserId,
      });
    }
  }
  for (const p of inv.payments) {
    if (p.status === 'PENDING_VERIFICATION') {
      await tx.payment.update({ where: { id: p.id }, data: { status: 'REJECTED', rejectReason: note } });
    }
    if (p.cashEntry && p.technicianId) {
      await tx.cashLedgerEntry.create({
        data: { technicianId: p.technicianId, type: 'ADJUSTMENT_OUT', amount: p.amount, note, createdById: actorUserId },
      });
    }
  }
  await tx.auditLog.create({
    data: { actorId: actorUserId, action: 'invoice.void', entity: 'Invoice', entityId: String(inv.id), data: { reason } },
  });
  return tx.invoice.update({
    where: { id: invoiceId },
    data: { status: 'VOID', voidedById: actorUserId, voidedAt: new Date(), voidReason: reason },
  });
}
