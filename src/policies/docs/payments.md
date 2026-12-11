# Payments policy

## PAY-1 Duplicate charge
If the gateway captured the same order more than once (for example the app retried after a timeout), every extra capture is refunded in full. The original capture stays because the order is valid.

## PAY-2 Failed payment but money debited
If a payment failed at the gateway, we never received the money. Any amount debited by the bank is reversed automatically by the bank within 5-7 business days. We do not issue a refund for a failed payment; share the gateway reference so the customer can follow up with the bank.

## PAY-3 Proof
Always cite the payment id and gateway reference when explaining a charge.
