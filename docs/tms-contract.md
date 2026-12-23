# What the TMS actually does

Found by probing the sandbox on 23 Dec 2026. The test double in `test/support/fakeTms.ts` copies this behaviour.

| Area | Behaviour | What we do |
|---|---|---|
| Rate limit | 30 calls in 60 s per key, failed calls included. 429 has `Retry-After` | Sliding window at 28, shared by everything using that key |
| Order | New NDRs are added to the **last** page. `per_page` is capped at 50 | Read the last page every tick |
| Same key, same body | First response again, with `idempotent-replay: true` | Retry with the same key |
| Same key, **different body** | 200 with the **first** result, no error | Payload hash in the key; check the returned state |
| Different key, second slot | **Accepted: the courier is booked twice** | One live re-attempt per NDR in our database |
| 422 responses | Not stored against the key | A corrected retry is safe |
| Return after booking, or the reverse | Accepted | Refused by us; goes to the desk |
| Address or prepaid change | NDR stays open | Always ask for a slot next |
| Opt-out | Later writes return 409 `OPTED_OUT` | We stop first, on our side |
| Sundays, or more than 3 days ahead | 422 `BAD_DATE` | Never offered |
| Pincode check | Returns `valid` and `serviceable`, no city | City comes from the India Post list |
| Sandbox NDRs | Same phone, address and remark whatever the reason | Trust `reason_code`, not the remark |
| Random failures | A few percent return 500 | Retry with backoff |

A successful write whose response is lost was not seen while probing. It is covered by tests that drop the connection, time out, return 500 or return garbage after the write has succeeded.
