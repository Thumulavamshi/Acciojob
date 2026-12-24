/** Runs the test double as a server that loses a third of its write responses after saving them. Used by CI. */
import { FakeTms } from '../test/support/fakeTms.js';
const t = new FakeTms(); t.flaky = 0.33; await t.start(Number(process.env.PORT ?? 9090)); console.log(`fake TMS on ${t.url}`);
