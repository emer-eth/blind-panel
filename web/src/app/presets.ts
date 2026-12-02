// Templates: the same questions for everyone, with word limits and fixed choices, so answers are compared like
// for like and carry fewer fingerprints (formatting, length, pet structures). Organizers can edit them.
// Rehearsal applicants are fictional and labelled as samples.
import type { RoundDraft, Who, Work } from "./flows";

export type Mode = "hackathon" | "grant" | "tender" | "hiring" | "exam";
export const MODES: Mode[] = ["hackathon", "grant", "tender", "hiring", "exam"];
export type Question = { id: string; prompt: string; kind: "text" | "choice"; limit?: number; options?: string[] };

type Words = {
  name: string; round: string; applicant: string; applicants: string; panel: string; reviewer: string;
  work: string; who: string; whoFields: [string, string][];
};
export const WORDS: Record<Mode, Words> = {
  hackathon: { name: "Hackathon", round: "Hackathon judging", applicant: "Team", applicants: "Teams", panel: "Judges", reviewer: "Judge", work: "The build", who: "The team",
    whoFields: [["name", "Team and members"], ["contact", "Contact"], ["background", "Socials, past wins, backers"]] },
  hiring: { name: "Hiring", round: "Hiring round", applicant: "Applicant", applicants: "Applicants", panel: "Panel", reviewer: "Reviewer", work: "The work", who: "Who they are",
    whoFields: [["name", "Name"], ["contact", "Contact"], ["background", "School and past employers"]] },
  tender: { name: "Tender", round: "Tender", applicant: "Bidder", applicants: "Bidders", panel: "Evaluation committee", reviewer: "Evaluator", work: "Technical proposal", who: "Bidder and price",
    whoFields: [["name", "Company"], ["contact", "Contact"], ["background", "Price and terms"]] },
  grant: { name: "Grant", round: "Grant round", applicant: "Proposal", applicants: "Proposals", panel: "Panel", reviewer: "Reviewer", work: "The proposal", who: "Who's applying",
    whoFields: [["name", "Name or team"], ["contact", "Contact"], ["background", "Organisation and past funding"]] },
  exam: { name: "Exam", round: "Exam", applicant: "Script", applicants: "Scripts", panel: "Markers", reviewer: "Marker", work: "The answers", who: "The student",
    whoFields: [["name", "Student name"], ["contact", "Student number"], ["background", "Class and school"]] },
};

export const TEMPLATE: Record<Mode, Omit<RoundDraft, "panel" | "closesAt">> = {
  hackathon: {
    mode: "hackathon", title: "Open Build Week, final judging",
    brief: "Entries are judged on the build alone. Team names, socials and past wins open only after every score is locked.",
    criteria: [{ name: "Execution", weight: 35 }, { name: "Originality", weight: 25 }, { name: "Craft", weight: 20 }, { name: "Potential", weight: 20 }],
    questions: [
      { id: "track", prompt: "Track", kind: "choice", options: ["Payments", "AI agents", "Privacy", "Games"] },
      { id: "what", prompt: "What it does, in plain words", kind: "text", limit: 60 },
      { id: "try", prompt: "What should a judge try, and what happens?", kind: "text", limit: 120 },
      { id: "hard", prompt: "The hardest problem you solved", kind: "text", limit: 120 },
    ],
  },
  hiring: {
    mode: "hiring", title: "Backend engineer, payments",
    brief: "We're judging the work first. Names, schools and past employers stay sealed until every score is locked.",
    criteria: [{ name: "Skills match", weight: 40 }, { name: "Work sample", weight: 40 }, { name: "Communication", weight: 20 }],
    questions: [
      { id: "years", prompt: "Years of professional experience", kind: "choice", options: ["0–2", "3–5", "6–9", "10+"] },
      { id: "system", prompt: "Describe a system you built or scaled. What broke first, and what did you change?", kind: "text", limit: 150 },
      { id: "sample", prompt: "Work sample: summarise your take-home result and the trade-offs you made.", kind: "text", limit: 120 },
      { id: "learn", prompt: "What would you want to learn in this role?", kind: "text", limit: 60 },
    ],
  },
  tender: {
    mode: "tender", title: "Bike-share fleet maintenance, 2027–2029",
    brief: "Two-envelope tender: the technical proposal is scored first. Bidder names and prices open only after the technical scores are locked.",
    criteria: [{ name: "Technical approach", weight: 50 }, { name: "Delivery plan", weight: 30 }, { name: "Sustainability", weight: 20 }],
    questions: [
      { id: "approach", prompt: "Technical approach", kind: "text", limit: 200 },
      { id: "delivery", prompt: "Delivery plan and response times", kind: "text", limit: 150 },
      { id: "fleet", prompt: "Largest fleet you have maintained", kind: "choice", options: ["Under 200", "200–1,000", "Over 1,000"] },
      { id: "green", prompt: "Sustainability measures", kind: "text", limit: 100 },
    ],
  },
  grant: {
    mode: "grant", title: "Community tools grant, spring round",
    brief: "Proposals are scored on the idea and the plan. Names, organisations and past funding open after the scores are locked.",
    criteria: [{ name: "Impact", weight: 40 }, { name: "Feasibility", weight: 35 }, { name: "Clarity", weight: 25 }],
    questions: [
      { id: "problem", prompt: "The problem, in plain words", kind: "text", limit: 120 },
      { id: "plan", prompt: "What you'll do with the grant", kind: "text", limit: 150 },
      { id: "stage", prompt: "Stage", kind: "choice", options: ["Idea", "Prototype", "Live with users"] },
      { id: "measure", prompt: "How you'll know it worked", kind: "text", limit: 80 },
    ],
  },
  exam: {
    mode: "exam", title: "Post-quantum basics, end-of-term paper",
    brief: "Scripts are marked anonymously. Student names open only after every mark is locked.",
    criteria: [{ name: "Accuracy", weight: 50 }, { name: "Reasoning", weight: 30 }, { name: "Clarity", weight: 20 }],
    questions: [
      { id: "q1", prompt: "Question 1. Why is ML-KEM used to agree a key rather than to encrypt the whole message?", kind: "text", limit: 150 },
      { id: "q2", prompt: "Question 2. Give one 'harvest now, decrypt later' risk for a business.", kind: "text", limit: 120 },
    ],
  },
};

/** Rounds opened before templates existed asked three free-text questions. */
export const LEGACY_QUESTIONS: Question[] = [
  { id: "headline", prompt: "Headline", kind: "text" },
  { id: "skills", prompt: "Skills and experience", kind: "text" },
  { id: "sample", prompt: "Work sample", kind: "text" },
];

export type Preset = { work: Work; leaky?: Work; who: Who; scores: (number[] | null)[] };
/** Rehearsal applicants. `leaky` is what the form is pre-filled with, so the leak check has something to catch. */
export const APPLICANTS: Record<Mode, Record<string, Preset>> = {
  hackathon: {
    A: {
      work: {
        track: "Payments",
        what: "A shared house kitty. Flatmates add receipts, and every Sunday it settles who owes whom.",
        try: "Add two receipts as different flatmates, then press Settle. Each person gets one transfer, never a chain of IOUs.",
        hard: "Keeping transfers to a minimum. We match net balances, so six flatmates settle in at most five transfers, and the tests prove it.",
      },
      leaky: {
        try: "Add two receipts as different flatmates, then press Settle. Each person gets one transfer. Code: github.com/kittylabs/kitty, follow @kittylabs",
        hard: "Keeping transfers to a minimum. Kitty Labs matches net balances, so six flatmates settle in at most five transfers.",
      },
      who: { name: "Kitty Labs (sample)", contact: "team@example.com", background: "@kittylabs on X; won Best UX at a spring hackathon" },
      scores: [[9, 8, 8, 8], [8, 9, 8, 7]],
    },
    B: {
      work: {
        track: "AI agents",
        what: "A chatbot that answers questions about your documents.",
        try: "Sign up, upload a PDF and ask it a question.",
        hard: "Getting large uploads to work.",
      },
      who: { name: "Northstar Devs (sample)", contact: "hello@example.com", background: "Three-time hackathon winners; backed by a well-known studio" },
      scores: [[6, 4, 6, 5], null], // Judge 2 recognises a well-known team and steps aside
    },
  },
  grant: {
    A: {
      work: {
        problem: "Small food banks track stock on paper, so donated food expires on the shelf.",
        plan: "A free stock app for volunteers: scan in, scan out, and a weekly list of what expires next. Pilot with four food banks over six months.",
        stage: "Prototype",
        measure: "Less food thrown away at the pilot sites, counted every month.",
      },
      leaky: { plan: "A free stock app for volunteers: scan in, scan out, and a weekly list of what expires next. Harrow Food Tech will pilot it with four food banks. Demo: harrowfood.example" },
      who: { name: "Harrow Food Tech (sample)", contact: "grants@example.com", background: "Volunteer group; small council grant in 2025" },
      scores: [[9, 8, 8], [8, 8, 9]],
    },
    B: {
      work: { problem: "People need better community apps.", plan: "Build a platform and grow a community around it.", stage: "Idea", measure: "Downloads." },
      who: { name: "Quill Foundation (sample)", contact: "hello@example.com", background: "Funded in each of the last three rounds" },
      scores: [[5, 4, 5], null],
    },
  },
  exam: {
    A: {
      work: {
        q1: "ML-KEM only agrees a short shared secret. That secret keys a fast symmetric cipher such as AES-GCM, which encrypts the message itself. Public-key maths on every byte would be slow and the ciphertext large.",
        q2: "Customer records copied today, still encrypted, could be opened once a large quantum computer exists. Anything that must stay secret for ten years is already at risk.",
      },
      leaky: { q2: "Customer records copied today could be opened once a large quantum computer exists, as Riverside Academy's own data policy warns. Lina, 12B." },
      who: { name: "Lina Haddad (sample)", contact: "Student 20417", background: "Class 12B, Riverside Academy" },
      scores: [[9, 8, 8], [9, 9, 8]],
    },
    B: {
      work: { q1: "Because it encrypts the key.", q2: "Hackers." },
      who: { name: "Tom Reyes (sample)", contact: "Student 20488", background: "Class 12C, Riverside Academy" },
      scores: [[4, 3, 5], null],
    },
  },
  hiring: {
    A: {
      work: {
        years: "6–9",
        system: "A card-payments API that went from 40 to 900 requests a second. The first thing to break was retries: duplicate charges under load. I added idempotency keys at the edge and moved settlement to an outbox, which ended the duplicates.",
        sample: "Sliding-window rate limiter: all 20 tests pass. I chose a sorted set over a token bucket for exact limits, and wrote a one-page note on memory cost.",
        learn: "How you run incident reviews across teams.",
      },
      leaky: {
        system: "A card-payments API at Lumen Pay that went from 40 to 900 requests a second. The first thing to break was retries: duplicate charges under load. I added idempotency keys at the edge and moved settlement to an outbox. Write-up: github.com/ada-mensah/outbox",
      },
      who: { name: "Ada Mensah (sample)", contact: "ada@example.com", background: "Self-taught; previously at Lumen Pay" },
      scores: [[9, 9, 7], [8, 9, 8]],
    },
    B: {
      work: {
        years: "3–5",
        system: "A nightly batch settlement job. It broke when volumes doubled and the job overran into business hours. I split it into hourly runs.",
        sample: "Rate limiter: 16 of 20 tests pass. No write-up.",
        learn: "Event-driven systems.",
      },
      who: { name: "Hugo Pemberton (sample)", contact: "hugo@example.com", background: "BSc Computer Science, Carrow University; previously at Stanmore Bank" },
      scores: [[7, 6, 7], null], // Reviewer 2 recognises this applicant and steps aside
    },
  },
  tender: {
    A: {
      work: {
        approach: "In-house mechanics with two electric service vans. Spare parts stocked per station from failure data, so most fixes happen on the spot.",
        delivery: "48-hour fix target, 4-hour response for safety faults, weekly availability report.",
        fleet: "200–1,000",
        green: "Electric vans, refurbished parts first, batteries returned to the maker for recycling.",
      },
      leaky: { approach: "Small Wheels runs in-house mechanics with two electric service vans. Spare parts stocked per station from failure data. See smallwheels.example/fleet" },
      who: { name: "Small Wheels Co-op (sample)", contact: "bids@example.com", background: "€1.42M over 3 years, fixed" },
      scores: [[9, 8, 9], [8, 8, 9]],
    },
    B: {
      work: {
        approach: "Repairs through a network of partner bike shops.",
        delivery: "5-day fix target. Call-outs on request.",
        fleet: "Over 1,000",
        green: "Partners follow their own policies.",
      },
      who: { name: "MegaFleet Services (sample)", contact: "tenders@example.com", background: "€1.18M over 3 years, plus call-out fees" },
      scores: [[6, 5, 5], null],
    },
  },
};
