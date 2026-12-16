import bcrypt from 'bcryptjs';
import { SignJWT, jwtVerify } from 'jose';
import {
  getPermissionsForRole,
  type Permission,
  type Role,
} from '../auth/permissions.js';
import { signAccessToken } from '../auth/token.utils.js';
import { Business } from '../models/business.model.js';
import { Membership } from '../models/membership.model.js';
import { User } from '../models/user.model.js';
import type { RequestAuthContext } from '../auth/auth.types.js';
import { AppError } from '../middleware/http-error.js';
import { env } from '../config/env.js';
import { sendResendEmail } from './resend.service.js';

export interface LoginInput {
  email: string;
  password: string;
  businessId?: string;
}

export interface UserSummary {
  id: string;
  name: string;
  email: string;
}

export interface AuthenticatedUser {
  user: UserSummary;
  business: { id: string; name: string };
  role: Role;
  permissions: readonly Permission[];
}

export interface LoginResult extends AuthenticatedUser {
  accessToken: string;
  tokenType: 'Bearer';
  expiresAt: string;
}

const dummyPasswordHash = bcrypt.hash('rentos-invalid-login-placeholder', 12);
const resetSigningKey = new TextEncoder().encode(env.JWT_SECRET);

const invalidCredentials = (): AppError =>
  new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');

const toUserSummary = (user: { id: string; name: string; email: string }): UserSummary => ({
  id: user.id,
  name: user.name,
  email: user.email,
});

export const login = async (input: LoginInput): Promise<LoginResult> => {
  const user = await User.findOne({ email: input.email }).select('+passwordHash +authVersion');
  const passwordMatches = await bcrypt.compare(
    input.password,
    user?.passwordHash ?? (await dummyPasswordHash),
  );
  if (!user || !user.active || !passwordMatches) {
    throw invalidCredentials();
  }

  const membershipQuery: Record<string, unknown> = {
    userId: user.id,
    status: 'active',
  };
  if (input.businessId) membershipQuery.businessId = input.businessId;
  const memberships = await Membership.find(membershipQuery).sort({ createdAt: 1 });

  if (memberships.length === 0) {
    throw invalidCredentials();
  }
  if (!input.businessId && memberships.length > 1) {
    throw new AppError(
      422,
      'BUSINESS_SELECTION_REQUIRED',
      'Select a business by providing its businessId.',
    );
  }

  const membership = memberships[0];
  if (!membership) throw invalidCredentials();

  const business = await Business.findOne({ id: membership.businessId });
  if (!business) throw invalidCredentials();

  const accessToken = await signAccessToken({
    userId: user.id,
    membershipId: membership.id,
    authVersion: user.authVersion,
  });

  user.lastLoginAt = new Date();
  await user.save();

  return {
    user: toUserSummary(user),
    business: { id: business.id, name: business.name },
    role: membership.role,
    permissions: getPermissionsForRole(membership.role),
    accessToken: accessToken.token,
    tokenType: 'Bearer',
    expiresAt: accessToken.expiresAt,
  };
};

export const getCurrentUser = async (
  context: RequestAuthContext,
): Promise<AuthenticatedUser> => {
  const [user, membership] = await Promise.all([
    User.findOne({ id: context.userId, active: true }),
    Membership.findOne({ id: context.membershipId, status: 'active' }),
  ]);
  if (!user || !membership || membership.userId !== context.userId) {
    throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  }

  const business = await Business.findOne({ id: membership.businessId });
  if (!business) {
    throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  }

  return {
    user: toUserSummary(user),
    business: { id: business.id, name: business.name },
    role: context.role,
    permissions: context.permissions,
  };
};

export const requestPasswordReset = async (email: string): Promise<{ delivered: boolean }> => {
  const user = await User.findOne({ email: email.toLowerCase(), active: true }).select('+authVersion');
  if (!user) return { delivered: true };

  const issuedAt = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({ authVersion: user.authVersion, purpose: 'password-reset' })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(user.id)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + 30 * 60)
    .sign(resetSigningKey);

  const baseUrl = env.ADMIN_APP_URL ?? 'http://localhost:3000';
  const resetUrl = `${baseUrl.replace(/\/$/, '')}/reset-password?token=${encodeURIComponent(token)}`;
  const delivered = await sendResendEmail({
    to: user.email,
    subject: 'Reset your HSEvents password',
    text: `Reset your password: ${resetUrl}`,
    html: `<p>Reset your HSEvents password.</p><p><a href="${resetUrl}">Reset password</a></p><p>This link expires in 30 minutes.</p>`,
  });
  return { delivered };
};

export const resetPassword = async (token: string, password: string): Promise<void> => {
  let payload;
  try {
    const verified = await jwtVerify(token, resetSigningKey, { algorithms: ['HS256'] });
    payload = verified.payload;
  } catch {
    throw new AppError(400, 'INVALID_RESET_TOKEN', 'The password reset link is invalid or expired.');
  }
  if (
    typeof payload.sub !== 'string' ||
    payload.purpose !== 'password-reset' ||
    typeof payload.authVersion !== 'number'
  ) {
    throw new AppError(400, 'INVALID_RESET_TOKEN', 'The password reset link is invalid or expired.');
  }

  const user = await User.findOne({ id: payload.sub, active: true }).select('+authVersion');
  if (!user || user.authVersion !== payload.authVersion) {
    throw new AppError(400, 'INVALID_RESET_TOKEN', 'The password reset link is invalid or expired.');
  }

  user.passwordHash = await bcrypt.hash(password, 12);
  user.authVersion += 1;
  await user.save();
};
