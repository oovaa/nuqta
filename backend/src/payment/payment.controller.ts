import { Body, Controller, Get, Param, Patch, Post, Req, UseGuards, BadRequestException, Logger } from '@nestjs/common';
import { AuthGuard, type AuthedRequest } from '../common/auth.guard.js';
import { PaymentService } from './payment.service.js';
import { CreatePaymentDto, UpdatePaymentDto } from './payment.dto.js';
import type { CreatePaymentDtoType, UpdatePaymentDtoType } from './payment.dto.js';
import { z } from 'zod';

@Controller('payment')
@UseGuards(AuthGuard)
export class PaymentController {
  private readonly logger = new Logger(PaymentController.name);
  constructor(private readonly svc: PaymentService) {}

  @Post()
  async create(@Req() req: AuthedRequest, @Body({ schema: CreatePaymentDto }) body: CreatePaymentDtoType): Promise<{ status: string }> {
    this.logger.log('POST /payment');
    await this.svc.create(body, req.user);
    return { status: 'ok' };
  }

  @Patch(':id')
  async update(
    @Req() req: AuthedRequest,
    @Param('id', { schema: z.coerce.number().int() }) id: number,
    @Body({ schema: UpdatePaymentDto }) body: UpdatePaymentDtoType,
  ): Promise<{ status: string }> {
    this.logger.log(`PATCH /payment/${id}`);
    await this.svc.update(id, body, req.user);
    return { status: 'ok' };
  }

  @Get()
  async findAll(@Req() req: AuthedRequest): Promise<{ payment: any[] }> {
    this.logger.log('GET /payment');
    const rows = await this.svc.findAll(req.user);
    return {
      payment: rows.map((r) => ({
        id: r.id,
        userId: r.userId,
        orderId: r.cartId,
        shippingId: r.shippingId,
        amount: r.amount,
        status: r.status,
        method: r.method,
      })),
    };
  }

  @Get(':id')
  async findOne(@Req() req: AuthedRequest, @Param('id', { schema: z.coerce.number().int() }) id: number): Promise<{ payment: any }> {
    this.logger.log(`GET /payment/${id}`);
    const r = await this.svc.findOne(id, req.user);
    return {
      payment: {
        id: r.id,
        userId: r.userId,
        orderId: r.cartId,
        shippingId: r.shippingId,
        amount: r.amount,
        status: r.status,
        method: r.method,
      },
    };
  }
}