import { Injectable, NotFoundException, ForbiddenException, Logger } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { eq, inArray } from 'drizzle-orm';
import { relations, shippings, carts, products } from '../schema.js';
import type { CreateShippingDtoType, UpdateShippingDtoType } from './shipping.dto.js';

import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
type Db = NodePgDatabase<typeof relations>;
export type Actor = { id: number | string; role: string };

@Injectable()
export class ShippingService {
  private readonly logger = new Logger(ShippingService.name);
  constructor(@InjectDrizzle() private readonly db: Db) {}

  private async owned(id: number, actor: Actor): Promise<any> {
    const rows = await this.db.select().from(shippings).where(eq(shippings.id, id)).limit(1);
    if (!rows[0]) throw new NotFoundException();
    if (rows[0].userId !== Number(actor.id) && actor.role !== 'admin') throw new ForbiddenException();
    return rows[0];
  }

  async create(data: CreateShippingDtoType, actor: Actor): Promise<void> {
    this.logger.log('create shipping');
    const cart = await this.db.select().from(carts).where(eq(carts.id, Number(data.orderId))).limit(1);
    if (!cart[0]) throw new NotFoundException();
    if (actor.role !== 'admin' && cart[0].userId !== Number(actor.id)) throw new ForbiddenException();
    await this.db.insert(shippings).values({
      cartId: Number(data.orderId),
      userId: actor.role === 'admin' ? Number(data.userId) : Number(actor.id),
      phone: data.phone,
      city: data.city,
      address: data.address,
      price: String(data.price),
    });
    this.logger.log('create shipping: done');
  }

  async findAll(actor: Actor): Promise<any[]> {
    this.logger.log('findAll shipping');
    const allShippments = await this.db.query.shippings.findMany({
      ...(actor.role === 'admin' ? {} : { where: { userId: Number(actor.id) } }),
      with: { cart: true, payments: true, user: true },
    });

    for (const sh of allShippments) {
      const ids: number[] = sh.cart?.productsIds ?? [];
      if (sh.cart) {
        (sh.cart as any).products = ids.length
          ? await this.db.select().from(products).where(inArray(products.id, ids))
          : [];
      }
    }
    return allShippments;
  }

  async findOne(id: number, actor: Actor): Promise<any> {
    this.logger.log(`findOne shipping: id=${id}`);
    await this.owned(id, actor);
    const rows = await this.db.query.shippings.findFirst({
      where: { id },
      with: { cart: true, user: true, payments: true },
    });
    if (!rows) {
      throw new NotFoundException();
    }
    return rows;
  }

  async getStatus(id: number, actor: Actor): Promise<string> {
    this.logger.log(`getStatus shipping: id=${id}`);
    const r = await this.findOne(id, actor);
    return r.status;
  }

  async update(id: number, data: UpdateShippingDtoType, actor: Actor): Promise<void> {
    this.logger.log(`update shipping: id=${id}`);
    await this.owned(id, actor);
    const patch: any = {};
    if (data.phone !== undefined) patch.phone = data.phone;
    if (data.city !== undefined) patch.city = data.city;
    if (data.address !== undefined) patch.address = data.address;
    if (data.status !== undefined) patch.status = data.status;
    const res = await this.db.update(shippings).set(patch).where(eq(shippings.id, id)).returning();
    if (!res[0]) throw new NotFoundException();
    this.logger.log('update shipping: done');
  }

  async remove(id: number, actor: Actor): Promise<void> {
    this.logger.log(`remove shipping: id=${id}`);
    await this.owned(id, actor);
    await this.db.delete(shippings).where(eq(shippings.id, id));
  }
}
