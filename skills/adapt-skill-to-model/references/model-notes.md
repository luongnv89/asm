# Dated notes on specific models

Read on 24 December 2026 from the vendors' own pages. A fallback for when a guide can't be fetched, not a replacement for it. If a newer model than these exists, don't apply these notes to it.

Contents: [Claude Opus 5.6](#claude-opus-56) · [Claude Sonnet 5.6](#claude-sonnet-56) · [Claude Haiku 5.5](#claude-haiku-55) · [Claude Fable 5.2](#claude-fable-52) · [GPT-6.3 Astra](#gpt-63-astra) · [Gemini 4 Carbon](#gemini-4-carbon)

## Claude Opus 5.6

Anthropic's recommended starting model on that date. Skills that work on Opus 5.5 should stay as they are except where a behavior below shows up. Its guide says its prompt snippets are for direct API use and aren't needed in Claude Code.

- Follows style rules literally. "Sacrifice grammar for concision" makes its writing hard to read, so remove such rules.
- Writes concisely, sometimes too tersely for detailed work such as legal review. Conditional fix: say the reader uses the document as the full record and won't reread the sources. Makes output 25–35% longer.
- Can read more than needed in research tasks. Conditional fix, not for coding: narrow searches, small tool outputs.
- Can start working before stating a plan. Conditional fix: ask for a one or two sentence plan, then updates at major steps.
- Can stop over minor side effects or treat another agent's warning as a rule. Conditional fix: say when to continue and when to ask.
- Goes slightly over strict word limits. Conditional fix: aim for about 70% of the limit.
- Number-only answers at low or medium effort can be wrong. Conditional fix: work the calculation out first, in thinking or with a tool.
- Keeps visual work simple unless asked for more.
- Asking it to write out its reasoning in the reply can be refused.
- Settings: effort `medium` by default. Thinking can't be turned off.

## Claude Sonnet 5.6

- Follows formatting rules very closely. A rule that minimizes Markdown can remove all lists, and "no tags or footnotes" can stop citations.
- May leave important details out of final reports. Conditional fix: ask for every change made, and anything that failed, was assumed or wasn't tested.
- May ask too often, or make changes nobody asked for. Conditional fixes exist for each, and they pull against each other.
- Can make many search calls on long research, mostly at `max` effort.
- Settings: effort `medium` by default. Thinking can't be turned off.

## Claude Haiku 5.5

- With search tools, give it today's date and say which kinds of facts to look up.
- At `low` and `medium` effort it may report a code change as done without running a check. Name the check to run.
- Under a long coding prompt at `low` effort it can stop early. Say what finished means.
- Settings: effort `medium` by default, thinking on by default.

## Claude Fable 5.2

- "Think less" lines have no effect at `medium` effort and above. Remove them and lower the effort.
- On long tasks it can end with a list of what remains. Conditional fix: distinguish ordinary obstacles (work through) from deliberate blocks (leave and report).
- Follows accumulated cautions closely. Remove outdated ones, name the exact actions that need approval, and write exceptions into the rule itself.
- Start by reviewing lines that tell it to delegate.
- Hard style rules ("20 words or fewer per sentence") make its prose choppy.
- Settings: effort `high`.

## GPT-6.3 Astra

- Start from the existing prompt. Remove broad instructions on formatting, coding style and frontend design one at a time, and keep the conventions and output formats the work depends on.
- For unsupervised work, say how to verify the result and allow a change of approach within scope. It should check before substituting a different result, and finish what it can when only part is blocked.
- Ask for a plan up front and brief updates, roughly every 60 seconds.
- When turning notes into something for others, give the audience and purpose.
- When challenged, it should weigh the feedback: defend a sound position, correct a specific mistake.
- Settings: keep the previous reasoning effort. Pro and Ultrafast modes aren't supported.
- Codex skills: `SKILL.md` with `name` and `description`; extras in `agents/openai.yaml`; repository folder `.agents/skills`; user folder `$HOME/.agents/skills`. Recent Codex CLI versions leave descriptions out of the initial skill list, so the name should state the task.

## Gemini 4 Carbon

Only the "what's new" page could be read, and it has little prompting advice.

- Settings: thinking level `low`, `medium` (default) or `high`; use the lowest that meets the quality bar. `temperature`, `top_p` and `top_k` are ignored. The output limit includes thinking, so set it to at least 32,768.
