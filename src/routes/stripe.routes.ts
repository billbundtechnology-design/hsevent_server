import express, { Router } from 'express';
import type { RequestHandler } from 'express';
import { handleStripeCheckoutCompleted, handleStripeRefundUpdated, verifyStripeWebhook } from '../services/stripe.service.js';

export const stripeWebhookRouter = Router();

stripeWebhookRouter.post(
  '/stripe/webhook',
  express.raw({ type: 'application/json', limit: '1mb' }),
  (async (request, response) => {
    const rawBody = Buffer.isBuffer(request.body) ? request.body : Buffer.from(JSON.stringify(request.body));
    const event = verifyStripeWebhook(rawBody, request.get('stripe-signature'));
    if (event.type === 'checkout.session.completed') {
      await handleStripeCheckoutCompleted(event);
    }
    if (event.type === 'refund.created' || event.type === 'refund.updated') {
      await handleStripeRefundUpdated(event);
    }
    response.json({ received: true });
  }) as RequestHandler,
);
