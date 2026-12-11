# Docs

| File                                                                       | What it is                                                                                                         | Phase            |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ---------------- |
| [`api-contracts.md`](api-contracts.md)                                     | Endpoint list, chat socket events and close codes, and the `notify()` and `screen()` signatures                    | 0, 13c           |
| [`srs.md`](srs.md)                                                         | Software requirements (draft) with stable `FR-*` and `NFR-*` IDs                                                   | 0-10, 13c        |
| [`use-cases.md`](use-cases.md)                                             | Use case diagram and descriptions                                                                                  | 2, 9, 13c        |
| [`class-diagram.md`](class-diagram.md)                                     | Data model, strategies, composite, adapters and the screening chain                                                | 6, 8, 9, 12, 13c |
| [`moderation-flow.md`](moderation-flow.md)                                 | Activity diagrams for reports and auto-hide, user actions, chat mutes, ID conflicts, reversal                      | 7, 13c           |
| [`screening-flow.md`](screening-flow.md)                                   | Activity diagrams for post screening (rules only), chat messages, review on report, asking a mod, the review queue | 8, 13c           |
| [`screens.md`](screens.md)                                                 | Screen and flow specification for every built screen                                                               | 0-10, 13c        |
| [`planner-flow.md`](planner-flow.md)                                       | Activity diagrams for the grade planner: target to advice, and how a grade is predicted                            | 9b               |
| [`lostfound-flow.md`](lostfound-flow.md)                                   | Sequence diagrams for lost and found: post with photos, possible match, contact reveal, resolve and purge          | 12               |
| [`chat-flow.md`](chat-flow.md)                                             | Sequence diagrams for program chat: send and broadcast, reconnect, moderation and mutes, purge                     | 13c              |
| [`resource-flow.md`](resource-flow.md)                                     | Sequence diagrams for material requests, links, accepting, reports, expiry and purge                               | 10               |
| [`legal-drafts.md`](legal-drafts.md)                                       | Draft terms, disclaimer, takedown policy, chat rules and chat privacy note (for D to finalise)                     | 10, 13c          |
| [`test-data/planner-test-degree.json`](test-data/planner-test-degree.json) | Small test degree for the planner's hand-calculated scenarios (staging only)                                       | 9b               |
| [`reject-reasons.md`](reject-reasons.md)                                   | The author-facing message for each reject category                                                                 | 8                |
| [`elicitation-survey.md`](elicitation-survey.md)                           | Student survey and how its answers feed the SRS                                                                    | 0                |
| [`data-formats.md`](data-formats.md)                                       | Curriculum and faculty list formats for D                                                                          | 4, 6             |
| [`test-cases.md`](test-cases.md)                                           | Manual test cases linked to SRS IDs                                                                                | 0-10, 13c        |
| [`contrast-check.md`](contrast-check.md)                                   | Computed contrast ratios for all five palettes                                                                     | 1, 4b            |

Diagrams are Mermaid, so GitHub renders them. Update these when the build changes; the SRS must match what ships.
