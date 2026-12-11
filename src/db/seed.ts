import { DbService } from './db.service';

/**
 * Demo data. Each customer is a story the agent has to solve:
 *  - priya:  charged twice for one order (duplicate capture) -> refund the extra charge
 *  - rahul:  payment failed but money debited (no capture at gateway) -> explain bank reversal, no refund
 *  - anita:  wants a refund for a delivered order after 30 days -> policy says no, escalate politely
 *  - vikram: order cancelled before shipping, paid -> full refund
 *  - meera:  large order (₹12,000) cancelled -> refund needs senior approval
 */
export async function seed(db: DbService): Promise<void> {
  await db.query(`TRUNCATE agent_steps, tickets, idempotency_keys, refunds, payment_events, payments, orders, customers RESTART IDENTITY CASCADE`);

  const days = (n: number) => `now() - interval '${n} days'`;

  await db.query(`INSERT INTO customers (id, name, email) VALUES
    ('cus_priya','Priya Sharma','priya@example.com'),
    ('cus_rahul','Rahul Verma','rahul@example.com'),
    ('cus_anita','Anita Desai','anita@example.com'),
    ('cus_vikram','Vikram Singh','vikram@example.com'),
    ('cus_meera','Meera Nair','meera@example.com')`);

  await db.query(`INSERT INTO orders (id, customer_id, item, amount_paise, status, created_at) VALUES
    ('ord_1001','cus_priya','Wireless earbuds',249900,'shipped', ${days(2)}),
    ('ord_1002','cus_rahul','Phone case',59900,'payment_failed', ${days(1)}),
    ('ord_1003','cus_anita','Running shoes',399900,'delivered', ${days(45)}),
    ('ord_1004','cus_vikram','Desk lamp',149900,'cancelled', ${days(3)}),
    ('ord_1005','cus_meera','Air purifier',1200000,'cancelled', ${days(4)})`);

  await db.query(`INSERT INTO payments (id, order_id, amount_paise, method, status, gateway_ref, created_at) VALUES
    ('pay_2001','ord_1001',249900,'upi','captured','gw_a1', ${days(2)}),
    ('pay_2002','ord_1001',249900,'upi','captured','gw_a2', ${days(2)}),
    ('pay_2003','ord_1002',59900,'card','failed','gw_b1', ${days(1)}),
    ('pay_2004','ord_1003',399900,'card','captured','gw_c1', ${days(45)}),
    ('pay_2005','ord_1004',149900,'upi','captured','gw_d1', ${days(3)}),
    ('pay_2006','ord_1005',1200000,'netbanking','captured','gw_e1', ${days(4)})`);

  await db.query(`INSERT INTO payment_events (event_id, payment_id, order_id, type, payload) VALUES
    ('evt_1','pay_2001','ord_1001','payment.captured','{"retry":false}'),
    ('evt_2','pay_2002','ord_1001','payment.captured','{"retry":true,"note":"client retried after timeout"}'),
    ('evt_3','pay_2003','ord_1002','payment.failed','{"reason":"bank_timeout","bank_debit_possible":true}'),
    ('evt_4','pay_2004','ord_1003','payment.captured','{}'),
    ('evt_5','pay_2005','ord_1004','payment.captured','{}'),
    ('evt_6','pay_2006','ord_1005','payment.captured','{}')`);
}

if (require.main === module) {
  (async () => {
    const db = new DbService();
    await db.migrate();
    await seed(db);
    console.log('Seeded demo data.');
    await db.pool.end();
  })().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
