/** One question and its short answer on the Help screen. */
export type HelpItem = { q: string; a: string };

/** A topic on the Help screen. `id` is the heading's anchor for the jump chips. */
export type HelpSection = { id: string; title: string; items: readonly HelpItem[] };

/**
 * Everything the Help screen says, in screen order. Static copy, kept here instead of the database
 * so a change is a normal reviewed commit.
 */
export const helpSections: readonly HelpSection[] = [
  {
    id: "help-courses",
    title: "Course map and grades",
    items: [
      {
        q: "What do the course marks mean?",
        a: "A filled mark is a course you have passed, a hollow one is open to take now, a struck one is still locked behind a prerequisite, and a half-filled one was waived.",
      },
      {
        q: "How do I record a grade?",
        a: "Open Courses, tap the course, and add an attempt with the grade and the term you took it. Add every attempt, retakes included, so your CGPA matches your transcript.",
      },
      {
        q: "My program or a course looks wrong.",
        a: "Course maps come from NSU's published curricula and are kept up to date by student moderators. If something is missing or wrong, tell the admins using the contact at the end of this page.",
      },
    ],
  },
  {
    id: "help-cgpa",
    title: "CGPA and the planner",
    items: [
      {
        q: "How is my CGPA worked out?",
        a: "Each course counts once, with its best grade. An F counts as 0.0, while I, W, waived and non-credit courses are left out, the same way NSU counts them.",
      },
      {
        q: "What does the planner do?",
        a: "Set a target CGPA and the planner predicts your finish from your grades so far, then suggests the retakes that would raise your CGPA the most.",
      },
    ],
  },
  {
    id: "help-routine",
    title: "Routine",
    items: [
      {
        q: "Where do my classes come from?",
        a: "You add them once on the Routine screen, under More. Home then shows today's classes and the next one coming up, in Dhaka time.",
      },
    ],
  },
  {
    id: "help-materials",
    title: "Materials",
    items: [
      {
        q: "How do I ask for notes or slides?",
        a: "Post a request on Materials with a course, a faculty, or both. Students who took that course get a notification, and you choose how long the request stays open.",
      },
      {
        q: "What is Help others?",
        a: "A tab listing open requests for courses you have recorded, with requests from your own faculty first, so you can send something that helps.",
      },
      {
        q: "Who can see what I share?",
        a: "Only the student who asked sees what you send them, along with your username.",
      },
    ],
  },
  {
    id: "help-reports",
    title: "Reports and moderation",
    items: [
      {
        q: "Why is my post waiting for a moderator?",
        a: "Every post is checked automatically when you create or edit it. If something looks off, it waits for a student moderator to approve it before anyone else sees it.",
      },
      {
        q: "What happens when I report a post?",
        a: "It goes to the moderators' queue. When three different students report the same post, it is hidden until a moderator looks at it. Moderators never delete outright, and every action they take is logged.",
      },
      {
        q: "My post was rejected by mistake.",
        a: "Edit it and submit it again, or tap Ask a moderator to look on the post to send it back to the moderators.",
      },
    ],
  },
  {
    id: "help-bans",
    title: "Bans and appeals",
    items: [
      {
        q: "What happens when an account is suspended?",
        a: "The account can no longer sign in, and the sign-in screen shows the reason along with the admins' email address when one is set.",
      },
      {
        q: "How do I appeal?",
        a: "Email the admins from the address on the sign-in screen with your username and why you think the suspension is wrong. An admin can reverse any logged action.",
      },
    ],
  },
  {
    id: "help-privacy",
    title: "Privacy",
    items: [
      {
        q: "Who can see my student ID?",
        a: "No one else. Other students only ever see your username.",
      },
      {
        q: "When do people see my phone number?",
        a: "Contact details are never shown in a feed. Another signed-in student has to tap to reveal them, and the number of reveals they can make is limited.",
      },
      {
        q: "Does the AI see who I am?",
        a: "No. Your username and student ID are never sent to an AI service.",
      },
    ],
  },
  {
    id: "help-install",
    title: "Installing the app",
    items: [
      {
        q: "Android",
        a: "In Chrome, open the menu and tap Install app or Add to Home screen.",
      },
      {
        q: "iPhone and iPad",
        a: "In Safari, tap Share, then Add to Home Screen. Notifications on iOS work only from the Home Screen app.",
      },
      {
        q: "Does it work offline?",
        a: "No. Everything is loaded live, so with no connection the app shows a You are offline screen until you are back online.",
      },
    ],
  },
];

/**
 * The sections and questions that match a search. A section whose title matches keeps every
 * question; otherwise only the questions whose text matches stay, and empty sections drop out.
 * A blank query returns everything.
 */
export function filterHelp(sections: readonly HelpSection[], query: string): HelpSection[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...sections];
  const has = (text: string) => text.toLowerCase().includes(needle);
  return sections.flatMap((section) => {
    if (has(section.title)) return [section];
    const items = section.items.filter((item) => has(item.q) || has(item.a));
    return items.length > 0 ? [{ ...section, items }] : [];
  });
}

/** How many questions a list of sections holds. */
export function countItems(sections: readonly HelpSection[]): number {
  return sections.reduce((sum, section) => sum + section.items.length, 0);
}
