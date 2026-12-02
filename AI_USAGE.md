# How AI was used

Blind Panel was built by one person working with **Claude (Claude Code, Opus 5.5)** as a pair programmer, from 1 to 2 December 2026.

## What the builder did

- Chose the problem (blind review where the order of scoring and unveiling can be proven) and rejected earlier ideas that were too close to existing entries.
- Set the constraints: testnet only, no secrets in the browser report, no fake users (rehearsal applicants are labelled samples), and a page that works for judges without a wallet.
- Funded the dev wallet from the faucet and ran the Soundcheck with a real QoreX wallet on a phone. That test showed that QoreX refuses `MsgRegisterKEMKey` from websites and doesn't decrypt for them, which decided the key design.
- Pushed the product past its first framing: decided a CV-only tool was too weak and that Blind Panel should judge any submission, then used an outside readiness scan of the live page as a critique to act on.
- Reviewed each stage, approved deploys and set up the Vercel project.

## What Claude did

- **Research.** Read the QoreSeal and QoreSign kit types and docs to find the supported calls (`seal`/`open` in `mlkem` mode, `verifyMessageWithChain`, `signHybrid`, `MsgRegisterKEMKey`). It also checked the testnet's limits directly: 256-character memos, minimum gas price, tx search by event, and block time.
- **Spikes.** Wrote the offline and testnet spikes that proved sealing to two reviewers and opening by address before any UI existed.
- **Soundcheck.** Built a page to test what a real wallet allows, plus a Playwright stand-in wallet that signs with a test key, so every path was checked on testnet before the builder tried it.
- **The app.** Designed the round-as-mailbox ledger, the memo format, the rules for folding a round, the two-envelope application with a commitment, and the rehearsal cast. Wrote the code, the content-addressed document store and the faucet.
- **Testing.** Ran `e2e/rehearsal.mjs`, which plays a whole round on the real testnet in a headless browser. It checks the order proofs and what each role can and can't read, on desktop and phone widths.
- **Templates.** Turned the hiring demo into a general protocol: hackathon, grant, tender, hiring and exam templates with their own wording and sample entries, each run as a full round on testnet before it shipped.
- **The page and the video.** Added the evidence, "why not trust an admin" and "why now" sections, plain-HTML content and link previews for crawlers, and a Playwright recorder that films a real testnet round with captions and ElevenLabs narration, cutting only the waits for blocks.
- **Debugging.** For example, Vercel's runtime couldn't load `@cosmjs/crypto`. Claude replaced the three helpers it used with direct protobuf encoding and verified a live transaction before redeploying.

## Where the AI was checked

- Every claim the page makes ("binding verified", "signed before the lock") is computed from the chain on each load, not written by hand.
- The real-wallet behaviour came from the builder's Soundcheck report, not from assumptions.
- Limits the design doesn't solve are listed in the README.
