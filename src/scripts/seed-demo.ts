import { createHash, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { Booking } from '../models/booking.model.js';
import { Business } from '../models/business.model.js';
import { Customer } from '../models/customer.model.js';
import { Listing } from '../models/listing.model.js';
import { Membership } from '../models/membership.model.js';
import { Payment } from '../models/payment.model.js';
import { User } from '../models/user.model.js';

const demoPassword = process.env.SEED_OWNER_PASSWORD ?? 'DevOnly!234567';

const hashText = (value: string): string => createHash('sha256').update(value).digest('hex');

const ensureUser = async (name: string, email: string, password = demoPassword) => {
  let user = await User.findOne({ email: email.toLowerCase() });
  if (!user) {
    user = await User.create({
      name,
      email: email.toLowerCase(),
      passwordHash: await bcrypt.hash(password, 12),
    });
  }
  return user;
};

const ensureMembership = async (
  userId: string,
  businessId: string,
  role: 'owner' | 'manager' | 'booking_staff' | 'inventory_staff' | 'delivery_staff' | 'finance_staff',
) => {
  await Membership.updateOne(
    { userId, businessId },
    { $set: { role, status: 'active' } },
    { upsert: true },
  );
};

const seedDemo = async (): Promise<void> => {
  if (env.NODE_ENV === 'production') {
    throw new Error('Demo seeding is disabled in production.');
  }

  await mongoose.connect(env.MONGODB_URI);

  let business = env.PUBLIC_BUSINESS_ID
    ? await Business.findOne({ id: env.PUBLIC_BUSINESS_ID })
    : await Business.findOne({});
  if (!business) {
    business = await Business.create({
      name: process.env.SEED_BUSINESS_NAME ?? 'HS Events Demo',
      address: 'Lagos, Nigeria',
      bookingPolicies: { depositPercent: 30, taxPercent: 7.5 },
      invoiceBranding: { displayName: 'HS Events' },
    });
  }

  const ownerEmail = (process.env.SEED_OWNER_EMAIL ?? 'owner@hsevent.test').toLowerCase();
  const owner = await ensureUser(process.env.SEED_OWNER_NAME ?? 'HS Events Owner', ownerEmail);
  await ensureMembership(owner.id, business.id, 'owner');

  const staffSeed = [
    ['Tola Akinyemi', 'tola@hsevent.test', 'manager'],
    ['Chidi Okafor', 'chidi@hsevent.test', 'booking_staff'],
    ['Maryam Yusuf', 'maryam@hsevent.test', 'inventory_staff'],
    ['Kunle James', 'kunle@hsevent.test', 'delivery_staff'],
    ['Ada Umeh', 'ada@hsevent.test', 'booking_staff'],
  ] as const;
  for (const [name, email, role] of staffSeed) {
    const user = await ensureUser(name, email);
    await ensureMembership(user.id, business.id, role);
  }

  const customerSeed = [
    ['Amara Okafor', 'amara.okafor@example.test', '+2348035550142', 'private', null],
    ['Tunde Bakare', 't.bakare@example.test', '+2348092216840', 'private', null],
    ['Zainab Bello', 'zainab.b@example.test', '+2347018423001', 'private', null],
    ['Chuka Eze', 'chuka.eze@example.test', '+2348060007822', 'corporate', 'Eze Holdings'],
    ['Ngozi Adebayo', 'ngozi.a@example.test', '+2348125109240', 'private', null],
  ] as const;
  const customers = new Map<string, { id: string; name: string; email: string | null; phone: string | null }>();
  for (const [name, email, phone, type, companyName] of customerSeed) {
    let customer = await Customer.findOne({ businessId: business.id, email });
    if (!customer) {
      customer = await Customer.create({
        businessId: business.id,
        name,
        email,
        phone,
        type,
        companyName,
      });
    }
    customers.set(email, {
      id: customer.id,
      name: customer.name,
      email: customer.email ?? null,
      phone: customer.phone ?? null,
    });
  }

  const inventorySeed = [
    ['INV-001', 'Chiavari chair - gold', 'Seating', 480, 250000, 8, 2],
    ['INV-002', 'Round banquet table', 'Tables', 65, 1200000, 2, 0],
    ['INV-003', 'Clear ghost chair', 'Seating', 220, 350000, 5, 1],
    ['INV-004', '10 x 20m canopy', 'Shelter', 18, 8500000, 1, 0],
  ] as const;
  for (const [sku, name, category, totalUnits, priceKobo, damagedUnits, missingUnits] of inventorySeed) {
    await Listing.updateOne(
      { businessId: business.id, sku },
      {
        $set: {
          name,
          kind: 'rental',
          category,
          priceKobo,
          unit: 'item',
          active: true,
          published: true,
          totalUnits,
          damagedUnits,
          missingUnits,
          status: 'available',
        },
      },
      { upsert: true },
    );
  }

  const venueSeed = [
    ['VEN-001', 'The Courtyard', 80, 28000000, ['Garden', 'Bridal suite', 'Parking']],
    ['VEN-002', 'The Nook', 35, 16000000, ['Air-conditioned', 'Kitchenette', 'Sound']],
    ['VEN-003', 'Grand Oak Hall', 120, 45000000, ['Stage', 'AV system', 'Parking']],
  ] as const;
  for (const [sku, name, capacity, priceKobo, amenities] of venueSeed) {
    await Listing.updateOne(
      { businessId: business.id, sku },
      {
        $set: {
          name,
          kind: 'venue',
          category: 'Venue',
          priceKobo,
          unit: 'day',
          active: true,
          published: true,
          capacity,
          amenities,
          status: 'available',
        },
      },
      { upsert: true },
    );
  }

  const rentalListing = await Listing.findOne({ businessId: business.id, sku: 'INV-001' });
  const venueListing = await Listing.findOne({ businessId: business.id, sku: 'VEN-001' });
  if (!rentalListing || !venueListing) throw new Error('Seed listings could not be loaded.');

  const bookingSeed = [
    ['RNT-DEMO-001', 'Amara Okafor wedding', 'planning', '2026-10-17', 'amara.okafor@example.test', venueListing, 245000000, 150000000, 'confirmed'],
    ['RNT-DEMO-002', 'Bakare 50th birthday', 'rentals', '2026-10-18', 't.bakare@example.test', rentalListing, 68000000, 68000000, 'confirmed'],
    ['RNT-DEMO-003', 'Zainab bridal shower', 'venue', '2026-10-20', 'zainab.b@example.test', venueListing, 42000000, 20000000, 'pending'],
  ] as const;

  for (const [reference, eventName, arm, eventDate, email, listing, totalKobo, paidKobo, status] of bookingSeed) {
    const customer = customers.get(email);
    if (!customer) throw new Error(`Seed customer not found: ${email}`);
    const lineTotalKobo = totalKobo;
    await Booking.updateOne(
      { businessId: business.id, reference },
      {
        $set: {
          customerId: customer.id,
          customerSnapshot: { name: customer.name, email: customer.email, phone: customer.phone },
          eventName,
          businessArm: arm,
          eventDate,
          venueId: arm === 'venue' || arm === 'planning' ? listing.id : null,
          status,
          paymentStatus: paidKobo <= 0 ? 'unpaid' : paidKobo >= totalKobo ? 'paid' : 'part_paid',
          lines: [{
            id: randomUUID(),
            listingId: listing.id,
            nameSnapshot: listing.name,
            kind: listing.kind,
            quantity: 1,
            unitPriceKobo: listing.priceKobo,
            lineTotalKobo,
          }],
          subtotalKobo: lineTotalKobo,
          discountKobo: 0,
          taxKobo: 0,
          totalKobo: lineTotalKobo,
          requiredDepositKobo: Math.round(lineTotalKobo * 0.3),
          paidKobo,
          balanceKobo: lineTotalKobo - paidKobo,
          createdBy: owner.id,
        },
      },
      { upsert: true },
    );
  }

  const paymentSeed = [
    ['DEMO-PAY-001', 'RNT-DEMO-001', 150000000, 'bank_transfer'],
    ['DEMO-PAY-002', 'RNT-DEMO-002', 68000000, 'pos'],
    ['DEMO-PAY-003', 'RNT-DEMO-003', 20000000, 'cash'],
  ] as const;
  for (const [reference, bookingReference, amountKobo, method] of paymentSeed) {
    const booking = await Booking.findOne({ businessId: business.id, reference: bookingReference });
    if (!booking) throw new Error(`Seed booking not found: ${bookingReference}`);
    await Payment.updateOne(
      { businessId: business.id, reference },
      {
        $setOnInsert: {
          id: randomUUID(),
          businessId: business.id,
          reference,
          bookingId: booking.id,
          amountKobo,
          method,
          status: 'succeeded',
          recordedAt: new Date(),
          createdBy: owner.id,
          idempotencyKeyHash: hashText(`seed:${business.id}:${reference}`),
          idempotencyPayloadHash: hashText(`seed-payment:${reference}:${amountKobo}`),
        },
      },
      { upsert: true },
    );
  }

  console.info(`Seeded demo data for business "${business.name}" (${business.id}).`);
  console.info(`Owner login: ${ownerEmail}`);
  console.info(`Seed user password: ${demoPassword}`);
};

seedDemo()
  .catch((error: unknown) => {
    console.error('Demo seed failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect();
  });
