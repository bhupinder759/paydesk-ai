import { Controller, Get, Headers, HttpException, HttpStatus, Inject, Param, Post, Query } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { config } from '../config';
import { DbService } from '../db/db.service';
import { LedgerError, LedgerService } from '../ledger/ledger.service';

const STATUS: Record<LedgerError['code'], HttpStatus> = {
  not_found: HttpStatus.NOT_FOUND,
  forbidden: HttpStatus.FORBIDDEN,
  invalid: HttpStatus.BAD_REQUEST,
  conflict: HttpStatus.CONFLICT,
};

/** The human side of the loop: support staff approve or reject what the agent proposed. */
@Controller('api/refunds')
export class RefundsController {
  constructor(
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(DbService) private readonly db: DbService,
  ) {}

  @Get()
  list(@Query('status') status?: string) {
    return this.db.query(
      `SELECT r.*, o.id AS order_id, o.item FROM refunds r JOIN payments p ON p.id = r.payment_id JOIN orders o ON o.id = p.order_id
        WHERE ($1::text IS NULL OR r.status = $1) ORDER BY r.created_at DESC LIMIT 50`,
      [status ?? null],
    );
  }

  @Post(':id/approve')
  approve(@Param('id') id: string, @Headers('authorization') auth?: string, @Headers('idempotency-key') key?: string) {
    return this.decide(id, 'approved', auth, key);
  }

  @Post(':id/reject')
  reject(@Param('id') id: string, @Headers('authorization') auth?: string, @Headers('idempotency-key') key?: string) {
    return this.decide(id, 'rejected', auth, key);
  }

  private async decide(id: string, decision: 'approved' | 'rejected', auth?: string, key?: string) {
    if (!isAdmin(auth)) throw new HttpException({ error: 'unauthorized' }, HttpStatus.UNAUTHORIZED);
    try {
      return await this.ledger.decide(id, decision, 'support_admin', key ?? '');
    } catch (e) {
      if (e instanceof LedgerError) throw new HttpException({ error: e.code, message: e.message }, STATUS[e.code]);
      throw e;
    }
  }
}

function isAdmin(auth?: string): boolean {
  const given = Buffer.from((auth ?? '').replace(/^Bearer\s+/i, ''));
  const want = Buffer.from(config.adminToken);
  return given.length === want.length && timingSafeEqual(given, want);
}
