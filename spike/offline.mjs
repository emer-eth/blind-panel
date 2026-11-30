// Spike 1, offline: seal one "skills" section to two reviewers at once, open it with each,
// and check that a third key (the candidate's, or anyone else's) cannot.
import { generateSealKeys, open, recipientOf, seal } from "@qorechain/qoreseal";

const chainId = "qorechain-diana", purpose = "bus/skills";
const reviewerA = generateSealKeys(), reviewerB = generateSealKeys(), outsider = generateSealKeys();
const text = "Candidate #7 — skills: built a payments API serving 2M requests/day; take-home score sheet attached.";
const t0 = performance.now();
const envelope = seal({ chainId, purpose, recipients: [recipientOf(reviewerA), recipientOf(reviewerB)], plaintext: new TextEncoder().encode(text) });
console.log(`sealed ${text.length} chars to 2 reviewers -> ${envelope.length} bytes in ${(performance.now() - t0).toFixed(0)} ms`);
for (const [name, keys] of [["reviewer A", reviewerA], ["reviewer B", reviewerB]]) {
  const out = new TextDecoder().decode(open({ chainId, purpose, envelope, keys }));
  console.log(`${name} opens it: ${out === text ? "✅ same text" : "❌ different"}`);
}
try { open({ chainId, purpose, envelope, keys: outsider }); console.log("outsider opened it ❌"); }
catch (e) { console.log(`outsider is refused ✅ (${e.constructor.name}: ${String(e.message).slice(0, 60)})`); }
try { open({ chainId, purpose: "bus/identity", envelope, keys: reviewerA }); console.log("wrong purpose opened ❌"); }
catch { console.log("same envelope under another section's purpose is refused ✅"); }
