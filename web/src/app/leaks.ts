// The leak check: before anything is sealed, look for things in the work that would tell a reviewer who wrote
// it. The applicant has just typed who they are into the second envelope on the same screen, so we can check
// the work against exactly that: their name, contact, school, employer. Runs in the browser; nothing is sent.

export type Leak = { q: string; kind: "identity" | "link" | "email" | "phone" | "handle"; match: string; start: number; end: number; why: string };

const COMMON = new Set(("the and for with from into over under after before about previously currently formerly self taught self-taught " +
  "bsc msc ba ma phd mba hons degree university college school institute academy computer science engineering business studies " +
  "company team group ltd llc inc plc co op co-op services fixed over years plus fees price terms none sample class year student number " +
  "january february march april may june july august september october november december").split(" "));

/** Words and phrases from the identity envelope worth looking for in the work. */
export function identityTerms(who: Record<string, string>): { term: string; field: string; exact: boolean }[] {
  const out = new Map<string, string>();
  const add = (t: string, field: string) => {
    const s = t.trim().replace(/\s*\(sample\)\s*$/i, "");
    if (s.length >= 3 && !COMMON.has(s.toLowerCase()) && !/^[\d\s.,€$£%+–-]+$/.test(s)) out.set(s, field);
  };
  /** "Small Wheels Co-op" also yields "Small Wheels" and "Wheels Co-op". */
  const phrases = (p: string, field: string) => {
    const w = p.split(/\s+/);
    for (let i = 0; i < w.length; i++) for (let j = i + 2; j <= w.length; j++) add(w.slice(i, j).join(" "), field);
  };
  for (const [field, raw] of Object.entries(who)) {
    const v = (raw ?? "").trim();
    if (!v) continue;
    if (field === "name") {
      add(v, "your name");
      phrases(v.replace(/\(sample\)/i, "").trim(), "your name");
      for (const part of v.replace(/\(sample\)/i, "").split(/\s+/)) add(part, "your name");
    } else if (field === "contact") {
      add(v, "your contact");
      const local = v.match(/^([^@\s]+)@/)?.[1];
      if (local) add(local, "your contact");
    } else {
      // Proper names in free text: runs of capitalised words, e.g. "Lumen Pay", "Carrow University".
      for (const m of v.matchAll(/\b[A-Z][\w'&-]+(?:\s+(?:of|de|la|&)?\s*[A-Z][\w'&-]+)*/g)) {
        add(m[0], "your background");
        phrases(m[0], "your background");
        for (const w of m[0].split(/\s+/)) if (w.length >= 4) add(w, "your background");
      }
    }
  }
  // A single capitalised word ("Small", "Lumen") only counts when it's capitalised in the answer too,
  // so "a small team" doesn't trip on a company called Small Wheels.
  return [...out].map(([term, field]) => ({ term, field, exact: !/[\s@.]/.test(term) && /^[A-Z]/.test(term) }));
}

const PATTERNS: { kind: Leak["kind"]; re: RegExp; why: string }[] = [
  { kind: "email", re: /[\w.+-]+@[\w-]+\.[\w.-]+/g, why: "an email address" },
  { kind: "link", re: /\b(?:https?:\/\/|www\.)\S+|\b[\w-]+\.(?:com|org|net|io|dev|app|xyz|co|uk|ng|example)(?:\/\S*)?/gi, why: "a link" },
  { kind: "handle", re: /(?:^|\s)@[A-Za-z0-9_]{2,}/g, why: "a social handle" },
  { kind: "link", re: /\b(?:github|gitlab|linkedin|twitter|x\.com|behance|dribbble|orcid)\b/gi, why: "a profile site" },
  { kind: "phone", re: /\+?\d[\d\s().-]{7,}\d/g, why: "a phone number" },
];

export function findLeaks(answers: Record<string, string>, who: Record<string, string>): Leak[] {
  const terms = identityTerms(who);
  const leaks: Leak[] = [];
  for (const [q, text] of Object.entries(answers)) {
    if (!text) continue;
    const taken: [number, number][] = [];
    const push = (l: Leak) => {
      if (taken.some(([a, b]) => l.start < b && l.end > a)) return;
      taken.push([l.start, l.end]);
      leaks.push(l);
    };
    for (const { kind, re, why } of PATTERNS) {
      for (const m of text.matchAll(re)) {
        const lead = m[0].match(/^\s*/)![0].length;
        push({ q, kind, match: m[0].slice(lead), start: m.index! + lead, end: m.index! + m[0].length, why });
      }
    }
    // Longest terms first, so "Lumen Pay" wins over "Lumen".
    for (const { term, field, exact } of terms.sort((a, b) => b.term.length - a.term.length)) {
      const re = new RegExp(`(?<![\\w])${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w])`, exact ? "g" : "gi");
      for (const m of text.matchAll(re)) push({ q, kind: "identity", match: m[0], start: m.index!, end: m.index! + m[0].length, why: `matches ${field}` });
    }
  }
  return leaks.sort((a, b) => (a.q === b.q ? a.start - b.start : 0));
}

export function redact(text: string, l: Leak) {
  return text.slice(0, l.start) + "[removed]" + text.slice(l.end);
}

export const words = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);
