import mongoose from 'mongoose';
import app from './app.js';
import { env } from './config/env.js';
import { processNextBookingNotification } from './services/notification-outbox.service.js';
import { sendResendEmail, isResendConfigured } from './services/resend.service.js';
import { AppError } from './middleware/http-error.js';

const server = async (): Promise<void> => {
  await mongoose.connect(env.MONGODB_URI);

  const listener = app.listen(env.PORT, () => {
    console.info(`Rentos API listening on port ${env.PORT}`);
  });

  const notificationWorker = setInterval(() => {
    if (!isResendConfigured()) return;
    void processNextBookingNotification(async (message) => {
      if (!message.recipient.email) {
        throw new AppError(422, 'EMAIL_RECIPIENT_REQUIRED', 'The notification recipient has no email address.');
      }
      await sendResendEmail({
        to: message.recipient.email,
        subject: `HSEvents: ${String(message.payload.reference ?? message.type)}`,
        text: `${message.type}\n${JSON.stringify(message.payload, null, 2)}`,
        html: `<p><b>${message.type}</b></p><pre>${JSON.stringify(message.payload, null, 2)}</pre>`,
      });
    }).catch((error: unknown) => {
      console.error('Notification worker error:', error);
    });
  }, 30_000);

  const shutdown = (signal: NodeJS.Signals): void => {
    console.info(`${signal} received; shutting down`);
    clearInterval(notificationWorker);
    listener.close((error) => {
      if (error) {
        console.error('Failed to close the HTTP server:', error);
        process.exitCode = 1;
      }

      void mongoose.disconnect().catch((disconnectError: unknown) => {
        console.error('Failed to disconnect from MongoDB:', disconnectError);
        process.exitCode = 1;
      });
    });
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
};

server().catch((error: unknown) => {
  console.error('Failed to start the Rentos API:', error);
  process.exitCode = 1;
});
