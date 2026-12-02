# Blind Panel

**Judge the work. Then meet the person.**

Blind Panel is a post-quantum blind judging protocol on QoreChain, for any panel judging any submission: hackathon entries, grant proposals, tenders, job applications, exam scripts. Every submission is sealed in two envelopes with ML-KEM-1024. The panel can open the work. Scores are sealed too, so no judge can follow another. Who made it stays sealed until every score is locked and revealed on chain, and the block order proves it.

Built for **Build Before Q-Day**, category **Encrypted Apps**. Testnet only (`qorechain-diana`).

The project started as *Blind Until Scored*. On-chain identifiers keep that name (`blind-until-scored`, the `bus1` memos and the signed key-binding message), so every existing round still verifies.

- Live: https://blind-until-scored.vercel.app
- Code: https://github.com/emer-eth/blind-panel
- Rehearse a full round in about 90 seconds, with no wallet: open the site and press **Rehearse a round**. Every template (hackathon, grant, tender, hiring, exam) has its own rehearsal.
- Soundcheck (tests a real QoreX wallet): `/soundcheck.html`

## Any panel, any submission

Blind judging only works if nobody peeks early and nobody follows the loudest judge. Today both rest on trust: someone holds the names and promises not to look, and famous names get a head start. Here the order is a fact anyone can check.

The protocol never changes: sealed work, sealed scores, a lock, the results, then names. A template only sets the questions, the criteria and the words ("Team" and "Judge" at a hackathon, "Bidder" and "Evaluator" in a tender). Organizers can edit every question or write their own.

| Template | Envelope 1 (opened by the panel) | Envelope 2 (opened after the results) |
|---|---|---|
| Hackathon | The build: what it does, what to try, the hardest problem | Team, socials, past wins, backers |
| Grant | The problem and the plan | Team, organisation, past funding |
| Two-envelope tender | Technical proposal | Company, price and terms |
| Hiring | Skills, system answers, the take-home | Name, contact, school, past employers |
| Exam | The script | Student, class and school |
| Your own | Any questions you set | Whatever should stay sealed |

### The bias is documented

- Orchestras that auditioned players behind a screen advanced more women (Goldin & Rouse, *American Economic Review*, 2000).
- Reviewers who could see authors' names favoured famous authors and top institutions (Tomkins, Zhang & Heavlin, *PNAS*, 2017).
- Estimates lean toward the first number people see (Tversky & Kahneman, *Science*, 1974). On a panel, the first visible score anchors the rest.

### Why not just trust the admin?

An admin can open names early, quietly edit a score, or let judges see each other's scores. Each of those breaks the promise without leaving a trace. Here each one leaves public, block-ordered evidence, and entrants can rerun every check themselves.

### Why now

- NIST published ML-KEM and ML-DSA as federal standards (FIPS 203 and FIPS 204) in August 2024.
- A public ledger keeps everything for good. Tender prices and applicants' names sealed today must survive a future quantum computer: harvest now, decrypt later.
- Panels are remote, and some include AI judges. Sealed scores keep every judge, human or model, from anchoring on another.

## How it works

1. **The organizer opens a round.** The round's title, criteria, weights, panel and closing time go in a document; a transaction carries its hash. The page counts down to the close, and any application whose block timestamp is after it is ignored.
2. **The panel binds keys.** Each reviewer makes an ML-KEM-1024 key in the browser and signs a message naming it with their account's **ML-DSA-87 hybrid** signature. Anyone can check the binding with the chain (`verifyMessageWithChain`, `requirePq: true`). Where the wallet allows it, the same key is also put in the chain's **KEM key registry** (`MsgRegisterKEMKey`) and the app shows that the two match.
3. **Applicants seal two envelopes.** The work is sealed to every panel key. Who they are is sealed to their own key, with a SHA-256 commitment of the exact bytes, so it can't be swapped later. The application records a fingerprint of the panel keys it was sealed to.
4. **Reviewers score the work, sealed.** Each score goes on chain as a SHA-256 commitment over the round, the applicant, the reviewer's own address, the scores and a random salt. The scores and salt are also sealed to the reviewer's own ML-KEM key, so their key backup can always recover them. Nobody, the organizer included, sees a score before the lock, so nobody can anchor on anyone else. Because the address is inside the commitment, copying another reviewer's commitment gets you nothing you can reveal.
5. **The organizer locks.** The lock transaction carries the hash of the table of commitments it froze. Seals after it don't count.
6. **Reviewers reveal.** Each reveal shows the scores and salt, and every reader checks them against the commitment. A score can't change after the lock, only be revealed or left sealed.
7. **The organizer publishes the results.** That closes the reveal. Anything still sealed doesn't count, and the record says so.
8. **Applicants unveil.** Only after the results, each applicant opens their own identity envelope and re-seals it to the panel. Reviewers check it against the commitment. So every score is fixed and public before any name opens.

The page folds the round's transactions in block order and shows what they prove:

- Panel keys bound at block *k*, before the first application at *a*.
- All applications sealed before submissions closed (the closing time, or the lock if it came first).
- All *n* scores sealed before the lock at block *L*.
- Every score revealed after the lock, each matching its commitment (or how many never were).
- Results published at block *P*, and every identity opened after it.
- Each reviewer's binding verified on chain (and matching the KEM registry where present).

### Guarding against recognition

Sealing the name isn't enough if the work gives the person away: a link, a named employer, a project a reviewer has heard of. Three things push back:

- **Templates.** The organizer sets the questions every applicant answers, with word limits and fixed choices. There are starter templates for hackathons, grants, tenders, hiring and exams, and every question can be edited. Answers compare like for like and carry fewer personal fingerprints.
- **The leak check.** Before sealing, the page checks the answers against the applicant's own identity envelope: their name, contact, school and employer. It also looks for links, emails, phone numbers, handles and profile sites, highlights what it finds and offers to remove each one. It runs entirely in the browser, before anything is sealed. Sealing with a flagged item needs a second press.
- **"I think I know who this is."** A reviewer who recognises an applicant steps aside with a `recuse` transaction. Their score for that applicant is withdrawn, or refused if it comes later. The recusal is part of the public record and the lock document.

Writing style alone can still identify someone. Fixing that would mean rewriting their words, and sending sealed text to a rewriting service would break the privacy promise, so recusal is the honest backstop.

### On chain

A round is a mailbox address derived from its id (`bech32("qor", sha256("blind-until-scored/round/<id>")[0:20])`); nobody holds its key. Every step is a 1 uqor `MsgSend` to it with a memo:

```
bus1 open    <round> <sha256 of round document>
bus1 key     <round> <sha256 of key binding>
bus1 apply   <round> <sha256 of application>
bus1 seal    <round> <applicant #> <sha256 of sealed score>
bus1 recuse  <round> <applicant #>
bus1 lock    <round> <sha256 of the frozen commitments>
bus1 reveal  <round> <applicant #> <1–10 per criterion> <salt>
bus1 results <round> <sha256 of results>
bus1 unveil  <round> <applicant #> <sha256 of unveil envelope>
```

Anyone can rebuild a round from `GET /cosmos/tx/v1beta1/txs?query=transfer.recipient='<mailbox>'`. The rules (who may do what, and when) are applied by every reader in the same way; anything out of turn shows as "ignored" with the reason.

### Off chain

Memos hold 256 characters and a sealed envelope is a few KB, so envelopes and bindings are stored by SHA-256 (Vercel Blob in production, files in development). The store is untrusted: every reader re-hashes what it gets and drops anything that doesn't match the hash on chain.

### Keys

QoreX signs and broadcasts but doesn't decrypt for websites, and it keeps `MsgRegisterKEMKey` to its own screens. The Soundcheck page confirmed both against a real wallet. So sealing keys are made and kept in the browser (with a backup file) and bound to the account by the ML-DSA-87 signature. Rehearsal wallets, which sign in the page, also publish their key in the registry.

## Post-quantum pieces

| What | Algorithm | Kit |
|---|---|---|
| Sealing envelopes (`mlkem` mode, multi-recipient) | ML-KEM-1024 | `@qorechain/qoreseal` |
| Binding a sealing key to an account | ML-DSA-87 hybrid message signature, verified by the chain | `@qorechain/qoresign` |
| Every round transaction | secp256k1 + ML-DSA-87 hybrid (PQC extension) | QoreX, or `@qorechain/qoresign` for rehearsal wallets |
| Registering account and recipient keys | `MsgRegisterPQCKey`, `MsgRegisterKEMKey` | `@qorechain/qoresign`, `@qorechain/qoreseal` |

## Rehearsal mode

Judges shouldn't need two wallets to see a blind review, so a rehearsal makes five test wallets in the browser (organizer, two judges, two entrants). Pick any template; each has its own sample entries, including one with a giveaway for the leak check and one a judge recognises and steps aside from. A small faucet function sends each 0.3 testnet QOR. Each wallet then registers its ML-DSA-87 key, and the reviewers register ML-KEM-1024 keys. You can play each cue by hand, switching who you're seeing the round as, or press **Play to the end**. Every step is a real testnet transaction. The applicants' names are labelled samples.

## Run it

```bash
npm install
npm run dev            # http://localhost:5199 (the API routes run inside Vite)
node e2e/rehearsal.mjs [hackathon|grant|tender|hiring|exam]  # a whole round in a headless browser, on testnet
```

The dev faucet reads `.keys/faucet.json` (git-ignored). `node spike/faucet.mjs` makes and funds it from `.keys/dev.json`.

| Path | What it is |
|---|---|
| `web/src/app/round.ts` | Ledger reader, round rules, order checks |
| `web/src/app/flows.ts` | Open, bind, apply, score, lock, unveil; reading what a viewer may read |
| `web/src/app/actors.ts` | QoreX and rehearsal signers, sealing keys, the cast |
| `lib/tx.mjs` | Hybrid-signed transactions (browser and server) |
| `lib/server.mjs`, `api/` | Document store and test faucet |
| `web/src/soundcheck.ts` | Wallet capability test |
| `spike/` | The first offline and testnet checks |

## Testnet addresses

| Address | Role |
|---|---|
| `qor1scrmvgk9zacatfyt7wqssmyr0sy4ld5xw0zwfx` | Builder's dev wallet: spikes, funded the faucet |
| `qor19s6j2m6egg9cplxy2up5m9vtw6x837k8yxluv7` | Rehearsal faucet |
| `qor129cqzwcpv9llrzdwp96nl3qs00j9d9x82hxd5e` | Spike reviewer A |
| `qor14cyu6hnmqwasvsmuqst3sza6fpzamjclk3j0ec` | Spike reviewer B |

Each round's mailbox address is shown on its page.

## Limits, honestly

- A reviewer can refuse to reveal a sealed score. It can't be changed, only withheld, and a withheld score shows in the record and doesn't count.
- Rounds opened before sealed scoring existed keep their public `bus1 score` rule.
- An applicant's account address is visible on chain. Use a fresh account per round for full anonymity.
- An applicant could tell a reviewer who they are off chain. The system proves the panel *couldn't* open identities early, not that nobody spoke.
- If an applicant loses their sealing key (and its backup), they can't unveil.
- Rehearsal wallets live in browser storage and hold test QOR only.

## Credits

Built on QoreChain's kits: `@qorechain/qoreseal` (ML-KEM-1024 envelopes, KEM registry), `@qorechain/qoresign` (hybrid ML-DSA-87 signing and chain verification), `@qorechain/pqc`, and the QoreX wallet. Transaction types from `cosmjs-types`. How AI was used: [AI_USAGE.md](AI_USAGE.md).

MIT licence.
