import { Injectable, NotFoundException, ForbiddenException, Logger } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { eq, inArray } from 'drizzle-orm';
import { relations, carts, products } from '../schema.js';
import type { CreateOrderDtoType } from './orders.dto.js';

import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
type Db = NodePgDatabase<typeof relations>;
export type Actor = { id: number | string; role: string };

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);
  constructor(@InjectDrizzle() private readonly db: Db) {}

  async create(data: CreateOrderDtoType, actor: Actor): Promise<void> {
    this.logger.log('create order');
    const ids: number[] = (data.productsIds ?? []).map(Number);
    let total = 0;
    if (ids.length) {
      const rows = await this.db.select().from(products).where(inArray(products.id, ids));
      total = rows.reduce((s: number, r: any) => s + Number(r.price), 0);
    }
    await this.db.insert(carts).values({
      productsIds: ids,
      totalPrice: String(total),
      status: data.status ?? 'active',
      userId: actor.role === 'admin' ? Number(data.userId) : Number(actor.id),
    });
    this.logger.log('create order: done');
  }

  private async owned(id: number, actor: Actor): Promise<any> {
    const rows = await this.db.select().from(carts).where(eq(carts.id, id)).limit(1);
    if (!rows[0]) throw new NotFoundException();
    if (rows[0].userId !== Number(actor.id) && actor.role !== 'admin') throw new ForbiddenException();
    return rows[0];
  }

  async findAll(actor: Actor): Promise<any[]> {
    this.logger.log('findAll orders');
    if (actor.role === 'admin') return this.db.select().from(carts);
    return this.db.select().from(carts).where(eq(carts.userId, Number(actor.id)));
  }

  async findOne(id: number, actor: Actor): Promise<any> {
    this.logger.log(`findOne order: id=${id}`);
    return this.owned(id, actor);
  }

  async updateStatus(id: number, status: 'active' | 'checked_out' | 'abandoned' | 'completed', actor: Actor): Promise<void> {
    this.logger.log(`updateStatus order: id=${id} status=${status}`);
    await this.owned(id, actor);
    const res = await this.db.update(carts).set({ status }).where(eq(carts.id, id)).returning();
    if (!res[0]) throw new NotFoundException();
  }

  async markReceived(id: number, actor: Actor): Promise<void> {
    this.logger.log(`markReceived order: id=${id}`);
    await this.updateStatus(id, 'completed', actor);
  }

  async remove(id: number, actor: Actor): Promise<void> {
    this.logger.log(`remove order: id=${id}`);
    await this.owned(id, actor);
    await this.db.delete(carts).where(eq(carts.id, id));
  }
}
