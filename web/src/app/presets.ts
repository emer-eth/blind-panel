// Sample content for rehearsals. Fictional applicants, labelled as samples everywhere they appear.
import type { RoundDraft, Who, Work } from "./flows";

export type Mode = "hiring" | "tender";
export const WORDS = {
  hiring: {
    round: "Hiring round", applicant: "Applicant", applicants: "Applicants", panel: "Panel",
    work: "The work", workHint: "Skills, what they've built, the work sample",
    who: "Who they are", whoHint: "Name, contact, school, past employers",
    workFields: [["headline", "Headline"], ["skills", "Skills and experience"], ["sample", "Work sample"]] as [string, string][],
    whoFields: [["name", "Name"], ["contact", "Contact"], ["background", "School and past employers"]] as [string, string][],
  },
  tender: {
    round: "Tender", applicant: "Bidder", applicants: "Bidders", panel: "Evaluation committee",
    work: "Technical proposal", workHint: "Approach, delivery plan, evidence",
    who: "Bidder and price", whoHint: "Company, contact, price",
    workFields: [["headline", "Summary"], ["skills", "Approach and delivery plan"], ["sample", "Evidence"]] as [string, string][],
    whoFields: [["name", "Company"], ["contact", "Contact"], ["background", "Price and terms"]] as [string, string][],
  },
} as const;

export const ROUND: Record<Mode, Omit<RoundDraft, "panel">> = {
  hiring: {
    mode: "hiring",
    title: "Backend engineer, payments",
    brief: "We're judging the work first. Names, schools and past employers stay sealed until every score is locked.",
    criteria: [{ name: "Skills match", weight: 40 }, { name: "Work sample", weight: 40 }, { name: "Communication", weight: 20 }],
  },
  tender: {
    mode: "tender",
    title: "Bike-share fleet maintenance, 2027–2029",
    brief: "Two-envelope tender: the technical proposal is scored first. Bidder names and prices open only after the technical scores are locked.",
    criteria: [{ name: "Technical approach", weight: 50 }, { name: "Delivery plan", weight: 30 }, { name: "Sustainability", weight: 20 }],
  },
};

export const APPLICANTS: Record<Mode, Record<string, { work: Work; who: Who; scores: number[][] }>> = {
  hiring: {
    A: {
      work: { headline: "Payments engineer, 6 years", skills: "Go, Postgres, Kafka. Built idempotent payment APIs; led on-call for a card processor.", sample: "Take-home: sliding-window rate limiter, 20/20 tests, plus a one-page note on the trade-offs." },
      who: { name: "Ada Mensah (sample)", contact: "ada@example.com", background: "Self-taught; previously at a 12-person fintech" },
      scores: [[9, 9, 7], [8, 9, 8]],
    },
    B: {
      work: { headline: "Backend engineer, 4 years", skills: "Java, Spring, Oracle. Maintained a batch settlement system.", sample: "Take-home: rate limiter, 16/20 tests; no write-up." },
      who: { name: "Hugo Pemberton (sample)", contact: "hugo@example.com", background: "BSc Computer Science, top-5 university; previously at a large bank" },
      scores: [[7, 6, 7], [6, 6, 8]],
    },
  },
  tender: {
    A: {
      work: { headline: "In-house mechanics, electric vans", skills: "Two depots, 48-hour fix target, spare-parts stock planned per station.", sample: "Ran a 600-bike fleet for 3 years; 97% availability (reports attached)." },
      who: { name: "Small Wheels Co-op (sample)", contact: "bids@example.com", background: "€1.42M over 3 years, fixed" },
      scores: [[9, 8, 9], [8, 8, 9]],
    },
    B: {
      work: { headline: "Subcontracted repair network", skills: "Repairs through partner shops; 5-day fix target.", sample: "Large operator; references available on request." },
      who: { name: "MegaFleet Services (sample)", contact: "tenders@example.com", background: "€1.18M over 3 years, plus call-out fees" },
      scores: [[6, 5, 5], [6, 6, 4]],
    },
  },
};
