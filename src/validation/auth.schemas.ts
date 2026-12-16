import bcrypt from 'bcryptjs';
import { z } from 'zod';

export const loginSchema = z.object({
  email: z.string().trim().email().max(254).transform((email) => email.toLowerCase()),
  password: z
    .string()
    .min(1)
    .max(128)
    .refine((password) => !bcrypt.truncates(password)),
  businessId: z.string().uuid().optional(),
});

export type LoginRequest = z.infer<typeof loginSchema>;

export const forgotPasswordSchema = z.object({
  email: z.string().trim().email().max(254).transform((email) => email.toLowerCase()),
});

export const resetPasswordSchema = z.object({
  token: z.string().trim().min(32).max(4096),
  password: z
    .string()
    .min(12)
    .max(72)
    .refine((password) => !bcrypt.truncates(password)),
});

export type ForgotPasswordRequest = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordRequest = z.infer<typeof resetPasswordSchema>;
