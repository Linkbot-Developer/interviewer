// The fixed job, the fifteen candidate answers and the scripted model replies the cost test runs through the engine.

export const JOB = {
  title: "Senior Backend Engineer",
  seniority: "Senior",
  lengthMinutes: 30,
  language: "en-US",
  description: `We are hiring a Senior Backend Engineer to join the payments platform team at a fast-growing logistics company. You will design, build and run the services that move money between shippers, carriers and warehouses in twelve countries.

What you will do:
- Own the design and delivery of backend services in TypeScript and Node.js, running on AWS with Docker and Kubernetes.
- Build reliable REST and GraphQL APIs used by our web and mobile apps and by partner integrations.
- Model and query data in PostgreSQL, and keep it consistent across services with events and idempotent jobs.
- Improve observability, on-call runbooks and incident response; you will be part of a weekly on-call rotation.
- Review code, mentor two mid-level engineers, and help the team plan the roadmap with product and finance stakeholders.
- Keep the platform secure and compliant with PCI DSS, including access reviews and audit evidence.

What we are looking for:
- Six or more years building production backend systems, at least two of them on payment, billing or ledger systems.
- Strong TypeScript or another typed language, and solid SQL.
- Experience running services on AWS, with CI/CD pipelines and infrastructure as code.
- A track record of leading a project from design to launch, and of improving reliability with measurable results.
- Clear written communication in English; most of the team is remote across Asia and Europe.

Nice to have: experience with double-entry ledgers, currency conversion, fraud signals, or Kafka.

We offer a hybrid setup with an office in Jakarta, a learning budget, and private health cover. The interview process has an AI interview, a technical session with two engineers, and a final conversation with the head of engineering.`,
};

/** Fifteen answers of realistic length, including one "say that again", one "I don't know" and one question about the role. */
export const ANSWERS = [
  "Sure. I have been a backend engineer for about eight years. I started at a bank building internal reporting tools in Java, then moved to an e-commerce company where I worked on the checkout and the payment service for four years. For the last two years I have led a small team on the billing platform of a software company, mostly TypeScript on AWS. I applied because payments across several countries is exactly the problem I want to keep working on, and logistics is a domain I find interesting.",
  "I think the ledger migration at my current job. We moved invoices and payments from a single shared database into a proper double-entry ledger service. It took about five months, we did it without downtime, and the finance team stopped doing manual reconciliation at the end of each month, which used to take them three days.",
  "Can you repeat that?",
  "I am looking for a team that owns a critical system end to end, where reliability really matters, and where I can keep growing as a technical lead without moving fully into management.",
  "We had a problem where payment webhooks from our provider were sometimes processed twice, so a few customers were charged twice. My task was to stop it quickly and make sure it could not happen again. I added an idempotency key table in PostgreSQL, made the handler check and record the key in the same transaction, and added an alert on duplicate attempts. I also wrote a script to find and refund the affected charges. After that we had zero double charges in the following year, and we reused the pattern for three other integrations.",
  "I don't know, I have not really had a conflict like that.",
  "There was a disagreement with a product manager about launching a new pricing page before the billing changes were fully tested. I asked for a short meeting, showed the list of failing edge cases and what each would cost us in refunds, and we agreed to launch to ten percent of customers first. We fixed two bugs in that phase and launched to everyone a week later.",
  "I would start from the business events: a shipment is booked, picked up, delivered, and each of those creates entries in a ledger with a debit and a credit side. I would keep the ledger append-only and make every write idempotent, with an outbox table so the events are published reliably to the other services. For currency I would store the amount in minor units with the currency code and the exchange rate used, and never convert in place.",
  "Is the role remote?",
  "For latency I would first measure where the time goes with tracing, because often it is the database. In my last project the p95 of the invoice API was around 1.2 seconds, and after adding two indexes, removing an N plus one query and caching the tax rules, it went down to about 180 milliseconds.",
  "I would page the on-call, check the dashboards to see whether it is our side or the provider, and if payments are failing I would switch traffic to the backup provider we keep configured. Then I would post an update in the incident channel every fifteen minutes, and after it is fixed I would write a blameless review with the timeline and two or three concrete follow-ups.",
  "I would talk to the engineer privately first to understand what is going on, whether it is unclear requirements, too much work, or something outside work. Then we would agree on a small, concrete goal for the next sprint and I would pair with them on the first part.",
  "What does the on-call rotation look like?",
  "Not really, I think you covered the important parts. I would just like to say that I am excited about the multi-country payments work.",
  "Thank you, that was all from me.",
];

/** Returns the short spoken line the model writes for a per-turn instruction. */
export function reply(directive: string): string {
  if (directive.includes("The interview is starting now")) return "[[stay]] Hi Ana, I'm Anna, an AI interviewer, and our conversation today has six short parts.";
  if (directive.includes("exactly one gentle follow-up")) return "[[stay]] That's a normal answer. Have you come across anything similar on another team?";
  if (directive.includes("Ask exactly one short follow-up")) return "[[stay]] Got it. What was your own part in getting that down?";
  if (directive.includes("bridge in one short sentence to the next part")) return "[[advance]] Thanks, that covers this part.";
  if (directive.includes("The candidate has asked you something")) return "[[stay]] The job description mentions a hybrid setup with an office in Jakarta, and the recruitment team can tell you more.";
  if (directive.includes("Write a short lead-in")) return "[[stay]] Mm-hm, so the ledger work took about five months.";
  if (directive.includes("did not catch that") || directive.includes("happy to repeat it")) return "[[stay]] Sure, here it is again.";
  if (directive.includes("Current round:")) return "[[stay]] Understood. Is there anything you'd like to ask me about the role or the team?";
  return "[[stay]] Right.";
}
