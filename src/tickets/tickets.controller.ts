import { Body, Controller, Get, Inject, MessageEvent, Param, Post, Req, Sse } from '@nestjs/common';
import type { Request } from 'express';
import { from, interval, Observable } from 'rxjs';
import { concatMap, takeWhile } from 'rxjs/operators';
import { TicketsService } from './tickets.service';

const FINAL = new Set(['resolved', 'needs_human', 'failed']);

@Controller('api/tickets')
export class TicketsController {
  constructor(@Inject(TicketsService) private readonly tickets: TicketsService) {}

  @Post()
  create(@Body() body: unknown, @Req() req: Request) {
    return this.tickets.create(body, req.ip ?? 'unknown');
  }

  @Get()
  recent() {
    return this.tickets.recent();
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.tickets.get(id);
  }

  /** Server-Sent Events: streams each agent step as it is written, then the final status. */
  @Sse(':id/events')
  events(@Param('id') id: string): Observable<MessageEvent> {
    let lastId = 0;
    let done = false;
    let polls = 0;
    return interval(400).pipe(
      takeWhile(() => !done && polls++ < 400),
      concatMap(() =>
        from(
          (async () => {
            const out: MessageEvent[] = [];
            for (const s of await this.tickets.steps(id, lastId)) {
              lastId = Number(s.id);
              out.push({ type: 'step', data: s });
            }
            const st = await this.tickets.status(id);
            if (!st || FINAL.has(st.status)) {
              done = true;
              out.push({ type: 'final', data: st ?? { status: 'not_found' } });
            }
            return out;
          })(),
        ),
      ),
      concatMap((events) => from(events)),
    );
  }
}
