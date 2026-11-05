import { PrismaClient, UserType } from '@prisma/client';
import bcrypt from 'bcrypt';

const prisma = new PrismaClient();

const PERMISSIONS = [
  'customer.read', 'customer.write',
  'product.read', 'product.write',
  'order.read', 'order.write',
  'service.read', 'service.write', 'service.assign',
  'technician.read', 'technician.write',
  'inventory.read', 'inventory.write', 'inventory.approve',
  'custody.read', 'custody.approve',
  'invoice.read', 'invoice.void',
  'payment.read', 'payment.verify',
  'lead.read', 'lead.write',
  'report.read',
  'settings.write', 'user.manage',
];

const ROLES: Record<string, { nameAr: string; permissions: string[] | '*' }> = {
  SUPER_ADMIN: { nameAr: 'مدير النظام', permissions: '*' },
  OPERATIONS: {
    nameAr: 'مسؤول التشغيل',
    permissions: ['customer.read', 'customer.write', 'service.read', 'service.write', 'service.assign', 'technician.read', 'product.read'],
  },
  CUSTOMER_SERVICE: {
    nameAr: 'خدمة العملاء',
    permissions: ['customer.read', 'customer.write', 'service.read', 'service.write', 'order.read', 'product.read'],
  },
  INVENTORY: {
    nameAr: 'مسؤول المخزن',
    permissions: ['product.read', 'inventory.read', 'inventory.write', 'inventory.approve', 'custody.read'],
  },
  ACCOUNTANT: {
    nameAr: 'محاسب',
    permissions: ['invoice.read', 'invoice.void', 'payment.read', 'payment.verify', 'custody.read', 'custody.approve', 'report.read'],
  },
  SALES_MANAGER: {
    nameAr: 'مدير المبيعات',
    permissions: ['lead.read', 'lead.write', 'customer.read', 'order.read', 'order.write', 'product.read'],
  },
};

async function main() {
  await prisma.businessLine.upsert({
    where: { code: 'HOME_FILTERS' },
    update: {},
    create: { code: 'HOME_FILTERS', nameAr: 'فلاتر المياه المنزلية', nameEn: 'Home water filters' },
  });

  for (const code of PERMISSIONS) {
    await prisma.permission.upsert({ where: { code }, update: {}, create: { code } });
  }
  const allPermissions = await prisma.permission.findMany();

  for (const [code, def] of Object.entries(ROLES)) {
    const role = await prisma.role.upsert({
      where: { code },
      update: { nameAr: def.nameAr },
      create: { code, nameAr: def.nameAr },
    });
    const wanted = def.permissions === '*'
      ? allPermissions
      : allPermissions.filter((p) => (def.permissions as string[]).includes(p.code));
    await prisma.rolePermission.createMany({
      data: wanted.map((p) => ({ roleId: role.id, permissionId: p.id })),
      skipDuplicates: true,
    });
  }

  if (!(await prisma.warehouse.findFirst({ where: { type: 'MAIN' } }))) {
    await prisma.warehouse.create({ data: { type: 'MAIN', name: 'المخزن الرئيسي' } });
  }

  for (const name of ['SR', 'ORD', 'INV']) {
    await prisma.documentSequence.upsert({ where: { name }, update: {}, create: { name } });
  }

  const username = process.env.SEED_ADMIN_USERNAME;
  const password = process.env.SEED_ADMIN_PASSWORD;
  if (!username || !password || password === 'CHANGE_ME') {
    console.warn('SEED_ADMIN_USERNAME / SEED_ADMIN_PASSWORD not set — skipping admin user');
    return;
  }
  const superAdmin = await prisma.role.findUniqueOrThrow({ where: { code: 'SUPER_ADMIN' } });
  await prisma.user.upsert({
    where: { username },
    update: {},
    create: {
      type: UserType.STAFF,
      name: 'Super Admin',
      username,
      passwordHash: await bcrypt.hash(password, 12),
      roles: { create: { roleId: superAdmin.id } },
    },
  });
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
