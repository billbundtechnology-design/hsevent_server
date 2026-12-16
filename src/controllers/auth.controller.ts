import type { RequestHandler } from 'express';
import type { ForgotPasswordRequest, LoginRequest, ResetPasswordRequest } from '../validation/auth.schemas.js';
import { getCurrentUser, login, requestPasswordReset, resetPassword } from '../services/auth.service.js';
import { AppError } from '../middleware/http-error.js';

export const loginUser: RequestHandler<Record<string, string>, unknown, LoginRequest> = async (
  request,
  response,
) => {
  const result = await login(request.body);
  response.json({
    data: {
      user: result.user,
      business: result.business,
      role: result.role,
      permissions: result.permissions,
      accessToken: result.accessToken,
      tokenType: result.tokenType,
      expiresAt: result.expiresAt,
    },
  });
};

export const getMe: RequestHandler = async (request, response) => {
  const context = request.authContext;
  if (!context) {
    throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  }

  response.json({ data: await getCurrentUser(context) });
};

export const forgotPassword: RequestHandler<Record<string, string>, unknown, ForgotPasswordRequest> = async (
  request,
  response,
) => {
  await requestPasswordReset(request.body.email);
  response.json({
    data: {
      message: 'If an account exists for that email, password reset instructions have been sent.',
    },
  });
};

export const resetPasswordController: RequestHandler<Record<string, string>, unknown, ResetPasswordRequest> = async (
  request,
  response,
) => {
  await resetPassword(request.body.token, request.body.password);
  response.json({ data: { message: 'Password updated successfully.' } });
};
