import { Test } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthController } from '../../src/auth/auth.controller.js';
import { AuthService } from '../../src/auth/auth.service.js';
import { AuthGuard } from '../../src/auth/auth.guard.js';

vi.mock('../generated/prisma/client', () => ({
  Role: { ADMIN: 'ADMIN', MEMBER: 'MEMBER' },
  PrismaClient: class {},
}));

describe('AuthController', () => {
  let controller: AuthController;
  const authService = {
    register: vi.fn(),
    login: vi.fn(),
    refresh: vi.fn(),
    logout: vi.fn(),
    logoutAll: vi.fn(),
    deleteAccount: vi.fn(),
    verifyEmail: vi.fn(),
    resendVerification: vi.fn(),
    forgotPassword: vi.fn(),
    resetPassword: vi.fn(),
  };

  beforeEach(async () => {
    vi.resetAllMocks();

    const module = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [{ provide: AuthService, useValue: authService }],
    })
      .overrideGuard(AuthGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get(AuthController);
  });

  it('me returns the user from the token', () => {
    const user = { sub: 'user-1', tenantId: 'tenant-1', role: 'ADMIN' };

    expect(controller.me({ user })).toEqual(user);
  });

  it('refresh delegates to the service with the full DTO', async () => {
    const dto = { refreshToken: 'token', tenantId: 'tenant-1' };
    authService.refresh.mockResolvedValue({
      access_token: 'a',
      refresh_token: 'r',
    });

    await expect(controller.refresh(dto)).resolves.toEqual({
      access_token: 'a',
      refresh_token: 'r',
    });
    expect(authService.refresh).toHaveBeenCalledWith(dto);
  });

  it('logout passes only the refresh token', async () => {
    await controller.logout({ refreshToken: 'token' });

    expect(authService.logout).toHaveBeenCalledWith('token');
  });

  it('logoutAll passes the id of the authenticated user, not the organization id', async () => {
    await controller.logoutAll({
      sub: 'user-1',
      tenantId: 'tenant-1',
      role: 'ADMIN',
    } as never);

    expect(authService.logoutAll).toHaveBeenCalledWith('user-1');
  });

  it('deleteAccount passes the id of the authenticated user', async () => {
    await controller.deleteAccount({
      sub: 'user-1',
      tenantId: 'tenant-1',
      role: 'ADMIN',
    });

    expect(authService.deleteAccount).toHaveBeenCalledWith('user-1');
  });

  it('refresh responds 200 and logout and logout-all respond 204', () => {
    const code = (handler: keyof AuthController) =>
      Reflect.getMetadata('__httpCode__', AuthController.prototype[handler]);

    expect(code('refresh')).toBe(200);
    expect(code('logout')).toBe(204);
    expect(code('logoutAll')).toBe(204);
    expect(code('deleteAccount')).toBe(204);
  });
});
