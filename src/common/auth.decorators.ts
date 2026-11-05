import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { UserType } from '@prisma/client';

export interface AuthUser {
  id: number;
  type: UserType;
  permissions: string[];
}

export const IS_PUBLIC = 'isPublic';
export const PERMISSIONS = 'permissions';

/** Route needs no access token. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const USER_TYPES = 'userTypes';

/** Restricts a route (or controller) to these account types, e.g. the technician app API. */
export const UserTypes = (...types: UserType[]) => SetMetadata(USER_TYPES, types);

/** Caller must hold every listed permission. */
export const RequirePermissions = (...perms: string[]) => SetMetadata(PERMISSIONS, perms);

export const CurrentUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AuthUser => ctx.switchToHttp().getRequest().user,
);
