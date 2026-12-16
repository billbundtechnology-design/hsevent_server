import { env } from '../config/env.js';
import { AppError } from '../middleware/http-error.js';

export interface ResendEmail {
  to: string;
  subject: string;
  html: string;
  text?: string;
}

export const isResendConfigured = (): boolean =>
  Boolean(env.RESEND_API_KEY && env.RESEND_FROM_EMAIL);

export const sendResendEmail = async (email: ResendEmail): Promise<boolean> => {
  if (!isResendConfigured()) return false;
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: env.RESEND_FROM_EMAIL,
      to: [email.to],
      subject: email.subject,
      html: email.html,
      text: email.text,
    }),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 1000);
    throw new AppError(502, 'EMAIL_DELIVERY_FAILED', `Resend rejected the email: ${detail}`);
  }
  return true;
};
