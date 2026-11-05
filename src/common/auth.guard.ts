import {
  CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { AuthUser, IS_PUBLIC, PERMISSIONS, USER_TYPES } from './auth.decorators.js';

/** Global guard: verifies the bearer access token, then the route's required permissions. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly jwt: JwtService, private readonly reflector: Reflector) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = ctx.switchToHttp().getRequest();
    const [scheme, token] = (req.headers.authorization ?? '').split(' ');
    if (scheme !== 'Bearer' || !token) throw new UnauthorizedException();

    let payload: { sub: number; type: AuthUser['type']; perms: string[] };
    try {
      payload = await this.jwt.verifyAsync(token);
    } catch {
      throw new UnauthorizedException();
    }
    const user: AuthUser = { id: payload.sub, type: payload.type, permissions: payload.perms };
    req.user = user;

    const types = this.reflector.getAllAndOverride<AuthUser['type'][]>(USER_TYPES, targets);
    if (types && !types.includes(user.type)) throw new ForbiddenException();

    const required = this.reflector.getAllAndOverride<string[]>(PERMISSIONS, targets) ?? [];
    if (!required.every((p) => user.permissions.includes(p))) throw new ForbiddenException();
    return true;
  }
}
