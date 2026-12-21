import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
  Logger,
} from '@nestjs/common';
import { AuthGuard, type AuthedRequest } from '../common/auth.guard.js';
import { ShippingService } from './shipping.service.js';
import { CreateShippingDto, UpdateShippingDto } from './shipping.dto.js';
import type { CreateShippingDtoType, UpdateShippingDtoType } from './shipping.dto.js';
import { z } from 'zod';

@Controller('shipping')
@UseGuards(AuthGuard)
export class ShippingController {
  private readonly logger = new Logger(ShippingController.name);
  constructor(private readonly svc: ShippingService) {}

  @Post()
  async create(
    @Req() req: AuthedRequest,
    @Body({ schema: CreateShippingDto }) body: CreateShippingDtoType,
  ): Promise<{ status: string }> {
    this.logger.log('POST /shipping');
    await this.svc.create(body, req.user);
    return { status: 'ok' };
  }

  @Get()
  async findAll(@Req() req: AuthedRequest): Promise<{ shippings: any[] }> {
    this.logger.log('GET /shipping');
    const rows = await this.svc.findAll(req.user);
    return { shippings: rows };
  }

  @Get(':id')
  async findOne(
    @Req() req: AuthedRequest,
    @Param('id', { schema: z.coerce.number().int() }) id: number,
  ): Promise<{ shipping: any }> {
    this.logger.log(`GET /shipping/${id}`);
    const r = await this.svc.findOne(id, req.user);
    return {
      shipping: {
        id: r.id,
        orderId: r.cartId,
        userId: r.userId,
        status: r.status,
        phone: r.phone,
        city: r.city,
        address: r.address,
        price: r.price,
      },
    };
  }

  @Get(':id/status')
  async status(
    @Req() req: AuthedRequest,
    @Param('id', { schema: z.coerce.number().int() }) id: number,
  ): Promise<{ status: string }> {
    this.logger.log(`GET /shipping/${id}/status`);
    const s = await this.svc.getStatus(id, req.user);
    return { status: s };
  }

  @Patch(':id')
  async update(
    @Req() req: AuthedRequest,
    @Param('id', { schema: z.coerce.number().int() }) id: number,
    @Body({ schema: UpdateShippingDto }) body: UpdateShippingDtoType,
  ): Promise<{ status: string }> {
    this.logger.log(`PATCH /shipping/${id}`);
    await this.svc.update(id, body, req.user);
    return { status: 'ok' };
  }

  @Delete(':id')
  async remove(
    @Req() req: AuthedRequest,
    @Param('id', { schema: z.coerce.number().int() }) id: number,
  ): Promise<{ status: string }> {
    this.logger.log(`DELETE /shipping/${id}`);
    await this.svc.remove(id, req.user);
    return { status: 'ok' };
  }
}
