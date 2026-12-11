import { Module } from '@nestjs/common';
import { DbService } from './db/db.service';
import { LedgerService } from './ledger/ledger.service';
import { PolicyService } from './policies/policy.service';
import { SupportAgent } from './agent/agent';
import { ToolExecutor } from './agent/tools';
import { createProvider } from './agent/providers';
import { TicketsService } from './tickets/tickets.service';
import { WorkerService } from './tickets/worker.service';
import { TicketsController } from './tickets/tickets.controller';
import { RefundsController } from './refunds/refunds.controller';
import { WebhooksController } from './webhooks/webhooks.controller';
import { DemoController } from './common/demo.controller';
import { AGENT } from './tokens';

@Module({
  controllers: [TicketsController, RefundsController, WebhooksController, DemoController],
  providers: [
    { provide: DbService, useFactory: () => new DbService() },
    { provide: PolicyService, useFactory: () => new PolicyService() },
    LedgerService,
    {
      provide: AGENT,
      inject: [DbService, LedgerService, PolicyService],
      useFactory: (db: DbService, ledger: LedgerService, policies: PolicyService) =>
        new SupportAgent(createProvider(), new ToolExecutor(db, ledger, policies), db, policies),
    },
    TicketsService,
    WorkerService,
  ],
})
export class AppModule {}
