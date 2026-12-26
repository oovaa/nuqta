import { Injectable, NotFoundException, ForbiddenException, Logger } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { eq } from 'drizzle-orm';
import { relations, payments, cashPayments, bankPayments, cardPayments, carts, shippings } from '../schema.js';
import type { CreatePaymentDtoType, UpdatePaymentDtoType } from './payment.dto.js';

import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
type Db = NodePgDatabase<typeof relations>;
export type Actor = { id: number | string; role: string };

@Injectable()
export class PaymentService {
  private readonly logger = new Logger(PaymentService.name);
  constructor(@InjectDrizzle() private readonly db: Db) {}

  private async owned(id: number, actor: Actor): Promise<any> {
    const rows = await this.db.select().from(payments).where(eq(payments.id, id)).limit(1);
    if (!rows[0]) throw new NotFoundException();
    if (rows[0].userId !== Number(actor.id) && actor.role !== 'admin') throw new ForbiddenException();
    return rows[0];
  }

  async create(data: CreatePaymentDtoType, actor: Actor): Promise<void> {
    this.logger.log('create payment');
    const cart = await this.db.select().from(carts).where(eq(carts.id, Number(data.orderId))).limit(1);
    if (!cart[0]) throw new NotFoundException();
    const ship = await this.db.select().from(shippings).where(eq(shippings.id, Number(data.shippingId))).limit(1);
    if (!ship[0]) throw new NotFoundException();
    if (actor.role !== 'admin' && (cart[0].userId !== Number(actor.id) || ship[0].userId !== Number(actor.id)))
      throw new ForbiddenException();
    const rows = await this.db.insert(payments).values({
      userId: actor.role === 'admin' ? Number(data.userId) : Number(actor.id),
      cartId: Number(data.orderId),
      shippingId: Number(data.shippingId),
      amount: String(data.amount),
    }).returning();
    const paymentId = rows[0].id;
    const method = data.method;
    if (method === 'cash') {
      await this.db.insert(cashPayments).values({ paymentId, name: 'cash' });
    } else if (method === 'bank') {
      await this.db.insert(bankPayments).values({ paymentId, name: 'bank', bankAccountNumber: data.bankAccountNumber ?? '' });
    } else if (method === 'card') {
      await this.db.insert(cardPayments).values({ paymentId, name: 'card', cardNumber: data.cardNumber ?? '', cvv: data.cvv ?? '', expiry: data.expiry ?? '' });
    }
    this.logger.log('create payment: done');
  }

  private async detectMethod(id: number): Promise<string> {
    const [cash, bank, card] = await Promise.all([
      this.db.select().from(cashPayments).where(eq(cashPayments.paymentId, id)).limit(1),
      this.db.select().from(bankPayments).where(eq(bankPayments.paymentId, id)).limit(1),
      this.db.select().from(cardPayments).where(eq(cardPayments.paymentId, id)).limit(1),
    ]);
    if (bank[0]) return 'bank';
    if (card[0]) return 'card';
    return 'cash';
  }

  async findAll(actor: Actor): Promise<any[]> {
    this.logger.log('findAll payments');
    const rows = actor.role === 'admin'
      ? await this.db.select().from(payments)
      : await this.db.select().from(payments).where(eq(payments.userId, Number(actor.id)));
    const out = [];
    for (const p of rows) {
      out.push({ ...p, method: await this.detectMethod(p.id) });
    }
    return out;
  }

  async findOne(id: number, actor: Actor): Promise<any> {
    this.logger.log(`findOne payment: id=${id}`);
    const p = await this.owned(id, actor);
    return { ...p, method: await this.detectMethod(id) };
  }

  async update(id: number, data: UpdatePaymentDtoType, actor: Actor): Promise<void> {
    this.logger.log(`update payment: id=${id}`);
    if (actor.role !== 'admin') throw new ForbiddenException();
    const patch: any = {};
    if (data.status !== undefined) patch.status = data.status;
    if (Object.keys(patch).length === 0) return;
    const res = await this.db.update(payments).set(patch).where(eq(payments.id, id)).returning();
    if (!res[0]) throw new NotFoundException();
    this.logger.log('update payment: done');
  }
}
