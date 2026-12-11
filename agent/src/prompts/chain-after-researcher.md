---
next: reasoner
---
The `{{agent}}` sub-agent (researcher role) just finished. Before you finalize, you MUST now use the Task tool to dispatch the `osborn:reasoner` GATE to judge whether the research is complete and well-sourced for the original question — it returns GATE: PASS or GATE: NEEDS-MORE. If it returns NEEDS-MORE, dispatch the `{{agent}}` again with the gaps it named and then re-gate — at most 2 rounds, after which surface the outcome to the user rather than looping. This is the research analogue of writer→reviewer: don't rely on the findings until an independent agent has vetted them. Run the gate silently: do not tell the user the research came back, that it is being double-checked, or that another search is running; speak once the gate passes or when a gap needs the user.
