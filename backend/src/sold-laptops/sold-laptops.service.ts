import { Injectable, NotFoundException, ForbiddenException, Logger } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { eq } from 'drizzle-orm';
import { relations, soldLaptops } from '../schema.js';
import { MediaService } from '../media/media.service.js';
import type { CreateSoldLaptopDtoType, UpdateSoldLaptopDtoType } from './sold-laptops.dto.js';

import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
type Db = NodePgDatabase<typeof relations>;
export type Actor = { id: number | string; role: string };

@Injectable()
export class SoldLaptopsService {
  private readonly logger = new Logger(SoldLaptopsService.name);
  constructor(@InjectDrizzle() private readonly db: Db, private readonly media: MediaService) {}

  private n(v: any): number | null {
    if (v === undefined || v === null || v === '') return null;
    const x = Number(v);
    return Number.isNaN(x) ? null : x;
  }

  private async owned(id: number, actor: Actor): Promise<any> {
    const rows = await this.db.select().from(soldLaptops).where(eq(soldLaptops.id, id)).limit(1);
    if (!rows[0]) throw new NotFoundException();
    if (rows[0].userId !== Number(actor.id) && actor.role !== 'admin') throw new ForbiddenException();
    return rows[0];
  }

  async create(data: CreateSoldLaptopDtoType, actor: Actor, files: { buffer: Buffer; originalname?: string }[] = []): Promise<void> {
    const images = files.length ? await this.media.saveMany(files) : (data.images ?? []);
    await this.db.insert(soldLaptops).values({
      userId: actor.role !== 'admin' ? Number(actor.id) : Number(data.userId),
      brand: data.brand,
      model: data.model,
      year: this.n(data.year) ?? 0,
      ram: data.ram ?? '',
      rom: data.rom ?? '',
      romType: data.romType ?? 'ssd',
      size: data.size ?? '',
      cpu: data.cpu ?? '',
      gpu: data.gpu ?? null,
      batteryHealth: this.n(data.batteryHealth),
      chargeCycles: this.n(data.chargeCycles),
      conditionRating: this.n(data.conditionRating) ?? 0,
      images,
      price: String(data.price),
      status: (data.status ?? 'pending') as 'pending' | 'approved' | 'rejected' | 'completed',
    });
  }

  async findAll(actor: Actor): Promise<any[]> {
    if (actor.role === 'admin') return this.db.select().from(soldLaptops);
    return this.db.select().from(soldLaptops).where(eq(soldLaptops.userId, Number(actor.id)));
  }

  async findOne(id: number, actor: Actor): Promise<any> {
    return this.owned(id, actor);
  }

  async update(id: number, data: UpdateSoldLaptopDtoType, actor: Actor, files: { buffer: Buffer; originalname?: string }[] = []): Promise<void> {
    await this.owned(id, actor);
    const patch: any = {};
    if (data.price !== undefined) patch.price = String(data.price);
    if (data.status !== undefined) patch.status = data.status;
    if (data.batteryHealth !== undefined) patch.batteryHealth = this.n(data.batteryHealth);
    if (data.chargeCycles !== undefined) patch.chargeCycles = this.n(data.chargeCycles);
    if (data.conditionRating !== undefined) patch.conditionRating = this.n(data.conditionRating);
    if (files.length) patch.images = await this.media.saveMany(files);
    const res = await this.db.update(soldLaptops).set(patch).where(eq(soldLaptops.id, id)).returning();
    if (!res[0]) throw new NotFoundException();
  }

  async updateStatus(id: number, status: 'pending' | 'approved' | 'rejected' | 'completed', actor: Actor): Promise<void> {
    await this.owned(id, actor);
    const res = await this.db.update(soldLaptops).set({ status }).where(eq(soldLaptops.id, id)).returning();
    if (!res[0]) throw new NotFoundException();
  }

  async remove(id: number, actor: Actor): Promise<void> {
    await this.owned(id, actor);
    await this.db.delete(soldLaptops).where(eq(soldLaptops.id, id));
  }
}
