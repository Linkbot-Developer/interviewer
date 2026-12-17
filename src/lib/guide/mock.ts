import { normalizeGuide } from "./normalize";
import type { Guide, GuideDraft } from "./schema";

const SKILLS = [
  "React", "TypeScript", "JavaScript", "Next.js", "Vue", "Angular", "CSS", "HTML", "accessibility", "performance",
  "testing", "design systems", "GraphQL", "REST", "Node.js", "Python", "Java", "Go", "SQL", "AWS", "Docker",
  "Kubernetes", "CI/CD", "data analysis", "machine learning", "stakeholder management", "mentoring", "roadmap",
  "sales", "negotiation", "customer support", "budgeting", "forecasting", "recruiting", "copywriting", "SEO",
];

/** The first four known skills named in the description, matched case-insensitively at a word start. */
function extractSkills(description: string): string[] {
  const text = description.toLowerCase();
  const found = SKILLS.filter((skill) => {
    const at = text.indexOf(skill.toLowerCase());
    if (at < 0) return false;
    const before = text[at - 1];
    return before === undefined || !/[a-z0-9]/.test(before);
  });
  return found.slice(0, 4);
}

/** A generic guide for when no text model is configured, filled in with skill keywords from the job description. */
export function templateGuide(job: { title: string; description: string; seniority: string; lengthMinutes: number }): Guide {
  const skills = extractSkills(job.description);
  const main = skills[0] ?? "the core skills of this role";
  const second = skills[1] ?? "your main tools";
  const senior = /senior|lead|manager|director/i.test(job.seniority);

  const draft: GuideDraft = {
    rounds: [
      {
        type: "intro",
        title: "Introduction",
        goal: "Put the candidate at ease, confirm their background and their reason for applying.",
        minutes: 10,
        questions: [
          `To start, could you give me a short overview of your background and what led you to apply for the ${job.title} role?`,
          "Which part of your recent work are you most proud of, and why?",
          "What are you looking for in your next role?",
        ],
        competencies: [
          {
            name: "Motivation and role fit",
            description: "Clear, specific reasons for wanting this role that connect to their experience.",
            weight: 2,
            rubric: {
              low: "Cannot explain why this role; background is unrelated or described vaguely.",
              mid: "Gives a reasonable motivation with some link to past experience.",
              high: "Gives a specific, well-reasoned motivation that maps their experience onto the role.",
            },
          },
        ],
      },
      {
        type: "behavioral",
        title: "Past experience",
        goal: "Collect concrete examples of past behaviour using situation, task, action and result.",
        minutes: 25,
        questions: [
          "Tell me about a time you disagreed with a teammate. What was the situation, and what did you do?",
          "Tell me about a project that went wrong. What did you do, and what did you change afterwards?",
          senior
            ? "Tell me about a time you helped someone else on your team grow. What did you do specifically?"
            : "Tell me about a time you had to learn something quickly to deliver a piece of work.",
          "Give me an example of feedback that was difficult to accept. What did you do with it?",
        ],
        competencies: [
          {
            name: "Collaboration",
            description: "Works through disagreement and shares ownership of outcomes.",
            weight: 3,
            rubric: {
              low: "Blames others or gives no concrete example of working with people.",
              mid: "Gives an example with their own actions, with limited reflection on the other side.",
              high: "Gives a specific example, explains both perspectives, their own actions and the result.",
            },
          },
          {
            name: "Ownership and learning",
            description: "Takes responsibility for results and changes behaviour after setbacks.",
            weight: 3,
            rubric: {
              low: "Does not name a personal mistake or lesson.",
              mid: "Names a setback and a general lesson.",
              high: "Names a specific setback, their own part in it and a concrete change they made after it.",
            },
          },
        ],
      },
      {
        type: "technical",
        title: "Role-specific depth",
        goal: `Check working depth in ${skills.length ? skills.join(", ") : "the core skills in the job description"}.`,
        minutes: 30,
        questions: [
          `Tell me about a recent piece of work where you used ${main}. What did you build, and what choices did you make between different options?`,
          `How do you decide that something you built with ${second} is ready to release?`,
          "Describe the hardest problem you fixed recently. How did you find the cause?",
          senior
            ? "How have you set or changed technical standards for a team, and how did you get people to follow them?"
            : "Which skill are you trying to improve at the moment, and how?",
        ],
        competencies: [
          {
            name: "Technical depth",
            description: `Explains how and why, not only what, in ${main}.`,
            weight: 5,
            rubric: {
              low: "Stays at buzzword level; cannot explain how their own work functioned.",
              mid: "Explains what they built and some reasoning behind decisions.",
              high: "Explains decisions, alternatives considered and trade-offs with specific detail.",
            },
          },
          {
            name: "Quality and problem solving",
            description: "Has a method for verifying work and for finding root causes.",
            weight: 4,
            rubric: {
              low: "No described method for testing or debugging.",
              mid: "Describes a sensible but generic method.",
              high: "Describes a systematic method with a concrete example and its outcome.",
            },
          },
        ],
      },
      {
        type: "situational",
        title: "Situational case",
        goal: "See how the candidate reasons through a realistic scenario for this role.",
        minutes: 20,
        questions: [
          `Imagine you join as ${job.title}. A project is two weeks late and the client is unhappy. What do you do in your first week?`,
          "You are asked to deliver something by Friday that you believe needs two weeks to do properly. How do you handle it?",
          "Two priorities you own are both urgent and you can only finish one. How do you decide, and who do you tell?",
        ],
        competencies: [
          {
            name: "Judgement and prioritisation",
            description: "Structures an ambiguous situation, weighs options and communicates the choice.",
            weight: 4,
            rubric: {
              low: "Jumps to a single action without weighing options or risks.",
              mid: "Weighs some options and reaches a reasonable plan.",
              high: "Clarifies the goal, weighs options and risks, and explains who they would involve and why.",
            },
          },
        ],
      },
      {
        type: "candidate_questions",
        title: "Your questions",
        goal: "Answer the candidate's questions about the role using the job description only.",
        minutes: 10,
        questions: [
          "That covers my questions. What would you like to know about the role?",
          "Is there anything else about the role or the team you would like to ask?",
          "Do you have any other questions before we finish?",
        ],
        competencies: [],
      },
      {
        type: "wrap_up",
        title: "Wrap-up",
        goal: "Give the candidate a chance to add anything, explain next steps and close politely.",
        minutes: 5,
        questions: [
          "Before we finish, is there anything you would like to add that we have not covered?",
          "Is there anything you said earlier that you would like to clarify?",
          "Is there anything else you would like the recruitment team to know?",
        ],
        competencies: [],
      },
    ],
  };
  return normalizeGuide(draft, job.lengthMinutes);
}
