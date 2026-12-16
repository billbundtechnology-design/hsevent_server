import { createHash, createHmac, timingSafeEqual, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { AppError } from '../middleware/http-error.js';
import { Booking } from '../models/booking.model.js';
import { Payment } from '../models/payment.model.js';
import { Refund } from '../models/refund.model.js';

const stripeApi = 'https://api.stripe.com/v1';

const requireStripe = () => {
  if (!env.STRIPE_SECRET_KEY) {
    throw new AppError(503, 'STRIPE_NOT_CONFIGURED', 'Stripe checkout is not configured.');
  }
  return env.STRIPE_SECRET_KEY;
};

const stripeRequest = async (path: string, fields: Record<string, string>) => {
  const secret = requireStripe();
  const body = new URLSearchParams();
  Object.entries(fields).forEach(([key, value]) => body.set(key, value));
  const response = await fetch(`${stripeApi}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secret}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
  });
  const result = await response.json() as Record<string, any>;
  if (!response.ok) {
    throw new AppError(502, 'STRIPE_REQUEST_FAILED', result.error?.message ?? 'Stripe rejected the request.');
  }
  return result;
};

export const createCheckoutSession = async (
  businessId: string,
  bookingId: string,
): Promise<{ url: string; sessionId: string }> => {
  const booking = await Booking.findOne({ businessId, id: bookingId }).lean();
  if (!booking) throw new AppError(404, 'NOT_FOUND', 'Booking was not found.');
  if (booking.status === 'cancelled') throw new AppError(409, 'INVALID_BOOKING_STATE', 'A cancelled booking cannot be paid.');

  const balanceKobo = Math.max(0, booking.balanceKobo);
  if (balanceKobo <= 0) throw new AppError(409, 'BOOKING_ALREADY_PAID', 'The booking balance is already zero.');
  const successUrl = env.STRIPE_SUCCESS_URL ?? `${env.ADMIN_APP_URL ?? 'http://localhost:3000'}/payments?checkout=success`;
  const cancelUrl = env.STRIPE_CANCEL_URL ?? `${env.ADMIN_APP_URL ?? 'http://localhost:3000'}/payments?checkout=cancelled`;
  const session = await stripeRequest('/checkout/sessions', {
    mode: 'payment',
    'line_items[0][price_data][currency]': 'ngn',
    'line_items[0][price_data][unit_amount]': String(balanceKobo),
    'line_items[0][price_data][product_data][name]': `Booking ${booking.reference}`,
    'line_items[0][quantity]': '1',
    success_url: successUrl,
    cancel_url: cancelUrl,
    'metadata[businessId]': businessId,
    'metadata[bookingId]': bookingId,
  });
  if (!session.url || !session.id) throw new AppError(502, 'STRIPE_REQUEST_FAILED', 'Stripe did not return a checkout URL.');
  return { url: session.url, sessionId: session.id };
};

export const verifyStripeWebhook = (
  rawBody: Buffer,
  signatureHeader: string | undefined,
): Record<string, any> => {
  if (!env.STRIPE_WEBHOOK_SECRET) {
    throw new AppError(503, 'STRIPE_WEBHOOK_NOT_CONFIGURED', 'Stripe webhook signing is not configured.');
  }
  if (!signatureHeader) throw new AppError(400, 'INVALID_STRIPE_SIGNATURE', 'Stripe-Signature is required.');
  const parts = signatureHeader.split(',').reduce<Record<string, string>>((result, item) => {
    const [key, value] = item.split('=', 2);
    if (key && value) result[key] = value;
    return result;
  }, {});
  const timestamp = parts.t;
  const signatures = signatureHeader
    .split(',')
    .filter((item) => item.startsWith('v1='))
    .map((item) => item.slice(3));
  if (!timestamp || signatures.length === 0) {
    throw new AppError(400, 'INVALID_STRIPE_SIGNATURE', 'Stripe-Signature is invalid.');
  }
  const tolerance = 5 * 60;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > tolerance) {
    throw new AppError(400, 'INVALID_STRIPE_SIGNATURE', 'Stripe-Signature timestamp is outside the allowed window.');
  }
  const payload = `${timestamp}.${rawBody.toString('utf8')}`;
  const expected = createHmac('sha256', env.STRIPE_WEBHOOK_SECRET).update(payload).digest();
  const valid = signatures.some((signature) => {
    const supplied = Buffer.from(signature, 'hex');
    return supplied.length === expected.length && timingSafeEqual(supplied, expected);
  });
  if (!valid) throw new AppError(400, 'INVALID_STRIPE_SIGNATURE', 'Stripe-Signature is invalid.');
  return JSON.parse(rawBody.toString('utf8')) as Record<string, any>;
};

export const handleStripeCheckoutCompleted = async (event: Record<string, any>): Promise<void> => {
  const session = event.data?.object;
  if (!session || event.type !== 'checkout.session.completed') return;
  const businessId = session.metadata?.businessId;
  const bookingId = session.metadata?.bookingId;
  const providerPaymentId = session.payment_intent;
  const amountKobo = Number(session.amount_total ?? 0);
  if (!businessId || !bookingId || !providerPaymentId || amountKobo <= 0) return;

  const externalReference = `stripe:${session.id}`;
  const existing = await Payment.findOne({ businessId, externalReference }).lean();
  if (existing) return;

  await mongoose.startSession().then(async (sessionHandle) => {
    try {
      await sessionHandle.withTransaction(async () => {
        const booking = await Booking.findOne({ businessId, id: bookingId }).session(sessionHandle);
        if (!booking || booking.status === 'cancelled') return;
        const [created] = await Payment.create([{
          id: randomUUID(),
          reference: `PAY-${Date.now().toString(36).toUpperCase()}-${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`,
          businessId,
          bookingId,
          amountKobo,
          method: 'card',
          status: 'succeeded',
          provider: 'stripe',
          providerSessionId: session.id,
          providerPaymentId,
          externalReference,
          recordedAt: new Date(),
          createdBy: 'stripe-webhook',
          idempotencyKeyHash: createHash('sha256').update(`stripe-webhook:${session.id}`).digest('hex'),
          idempotencyPayloadHash: createHash('sha256').update(JSON.stringify(session)).digest('hex'),
        }], { session: sessionHandle });
        if (!created) return;
        const paidKobo = Math.max(0, booking.paidKobo + amountKobo);
        const balanceKobo = Math.max(0, booking.totalKobo - paidKobo);
        booking.paidKobo = paidKobo;
        booking.balanceKobo = balanceKobo;
        booking.paymentStatus = paidKobo === 0 ? 'unpaid' : paidKobo >= booking.totalKobo ? 'paid' : 'part_paid';
        booking.version += 1;
        await booking.save({ session: sessionHandle });
      });
    } finally {
      await sessionHandle.endSession();
    }
  });
};

export const createStripeRefund = async (
  payment: Record<string, any>,
  amountKobo: number,
  reason: string,
): Promise<Record<string, any>> => {
  if (!payment.providerPaymentId) {
    throw new AppError(409, 'MANUAL_REFUND_REQUIRED', 'This payment cannot be refunded through Stripe.');
  }
  return stripeRequest(`/refunds`, {
    payment_intent: payment.providerPaymentId,
    amount: String(amountKobo),
    reason: 'requested_by_customer',
    'metadata[reason]': reason,
  });
};

export const handleStripeRefundUpdated = async (event: Record<string, any>): Promise<void> => {
  if (event.type !== 'refund.updated' && event.type !== 'refund.created') return;
  const providerRefund = event.data?.object;
  if (!providerRefund?.id) return;
  const refund = await Refund.findOne({ providerRefundId: providerRefund.id });
  if (!refund || refund.status === 'succeeded') return;

  if (providerRefund.status === 'failed') {
    refund.status = 'failed';
    await refund.save();
    return;
  }
  if (providerRefund.status !== 'succeeded') return;

  await mongoose.startSession().then(async (sessionHandle) => {
    try {
      await sessionHandle.withTransaction(async () => {
        refund.status = 'succeeded';
        refund.refundedAt = new Date();
        await refund.save({ session: sessionHandle });
        const booking = await Booking.findOne({
          businessId: refund.businessId,
          id: refund.bookingId,
        }).session(sessionHandle);
        if (!booking) return;
        const [payments, refunds] = await Promise.all([
          Payment.aggregate<{ total: number }>([
            { $match: { businessId: refund.businessId, bookingId: refund.bookingId, status: 'succeeded' } },
            { $group: { _id: null, total: { $sum: '$amountKobo' } } },
          ]).session(sessionHandle),
          Refund.aggregate<{ total: number }>([
            { $match: { businessId: refund.businessId, bookingId: refund.bookingId, status: 'succeeded' } },
            { $group: { _id: null, total: { $sum: '$amountKobo' } } },
          ]).session(sessionHandle),
        ]);
        const paidKobo = Math.max(0, (payments[0]?.total ?? 0) - (refunds[0]?.total ?? 0));
        booking.paidKobo = paidKobo;
        booking.balanceKobo = Math.max(0, booking.totalKobo - paidKobo);
        booking.paymentStatus = paidKobo === 0 ? 'unpaid' : paidKobo >= booking.totalKobo ? 'paid' : 'part_paid';
        booking.version += 1;
        await booking.save({ session: sessionHandle });
      });
    } finally {
      await sessionHandle.endSession();
    }
  });
};
