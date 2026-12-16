import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  MONGODB_URI: z
    .string()
    .trim()
    .min(1)
    .refine((uri) => /^mongodb(?:\+srv)?:\/\/\S+$/.test(uri), {
      message: 'Expected a MongoDB connection string.',
    })
    .default('mongodb://127.0.0.1:27017/rentos'),
  CORS_ORIGINS: z.string().default('http://localhost:3000,http://localhost:3001'),
  JWT_SECRET: z.string().min(32),
  PUBLIC_BUSINESS_ID: z.preprocess(
    (value) => {
      if (typeof value !== 'string') return value;
      const trimmed = value.trim();
      return trimmed === '' ? undefined : trimmed;
    },
    z.string().uuid().optional(),
  ),
  CLOUDINARY_CLOUD_NAME: z.string().optional(),
  CLOUDINARY_API_KEY: z.string().optional(),
  CLOUDINARY_API_SECRET: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
  RESEND_FROM_EMAIL: z.string().email().optional(),
  ADMIN_APP_URL: z.string().url().optional(),
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  STRIPE_SUCCESS_URL: z.string().url().optional(),
  STRIPE_CANCEL_URL: z.string().url().optional(),
});

const parsedEnv = envSchema.safeParse(process.env);

if (!parsedEnv.success) {
  console.error('Invalid environment configuration:', parsedEnv.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = {
  ...parsedEnv.data,
  CORS_ORIGINS: parsedEnv.data.CORS_ORIGINS.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
};

const cloudinaryValues = [
  env.CLOUDINARY_CLOUD_NAME,
  env.CLOUDINARY_API_KEY,
  env.CLOUDINARY_API_SECRET,
];

if (cloudinaryValues.some(Boolean) && !cloudinaryValues.every(Boolean)) {
  console.error('Cloudinary configuration requires cloud name, API key, and API secret.');
  process.exit(1);
}

if ((env.RESEND_API_KEY && !env.RESEND_FROM_EMAIL) || (!env.RESEND_API_KEY && env.RESEND_FROM_EMAIL)) {
  console.error('Resend configuration requires RESEND_API_KEY and RESEND_FROM_EMAIL.');
  process.exit(1);
}

if (env.STRIPE_SECRET_KEY && !env.STRIPE_WEBHOOK_SECRET) {
  console.error('Stripe checkout requires STRIPE_WEBHOOK_SECRET for webhook verification.');
  process.exit(1);
}
