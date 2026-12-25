# Instruction types that go stale

Contents: [How to use this](#how-to-use-this) · [Usually stale on stronger models](#usually-stale-on-stronger-models) · [Depends on the target](#depends-on-the-target) · [Looks stale but isn't](#looks-stale-but-isnt) · [Smaller or faster targets](#smaller-or-faster-targets) · [Changing platform](#changing-platform)

## How to use this

These patterns hold across recent flagship models from several vendors. The target's own guide wins wherever it disagrees.

## Usually stale on stronger models

| Pattern                                                                    | Why it hurts                                                                                                                      | Do this                                                                                   |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Shouted emphasis: `CRITICAL`, `YOU MUST`, `NEVER` on ordinary points       | Written to get an inattentive model to notice. Attentive models over-apply it, and when everything is critical nothing is.        | State the rule once at normal volume, with its reason.                                    |
| Generic boosters: "be thorough", "don't be lazy", "take a deep breath"     | They name no action.                                                                                                              | Delete.                                                                                   |
| "Think step by step", scratchpad or thinking tags, "show your reasoning"   | Reasoning models do this internally. Writing it out again costs tokens, and some models refuse requests to print their reasoning. | Delete. If the user needs a rationale, ask for a short explanation of the result.         |
| Numbered scripts for judgment work                                         | The model's own plan is usually better, and it follows the script even where it doesn't fit.                                      | Give the goal, the constraints and how to tell it's done. Keep steps where order matters. |
| Explaining what the model already knows                                    | Uses context and hides the parts only this skill knows.                                                                           | Delete.                                                                                   |
| One gold example                                                           | The model copies its length, tone and structure.                                                                                  | Several varied examples, or a description. Keep it if the format must match exactly.      |
| Long lists of "don't" with no reasons                                      | Describes failures the target may not have.                                                                                       | Say what good looks like. Keep the ones with a real reason.                               |
| The same rule in several places                                            | The model has to reconcile different wordings.                                                                                    | Say it once where it applies.                                                             |
| Workarounds naming an old model, or text such as "X now works differently" | Fixes for a model that isn't running.                                                                                             | Delete, or state only the current rule.                                                   |
| Hedges on real requirements: "try to", "if possible"                       | Read literally, as permission to skip.                                                                                            | State the requirement.                                                                    |
| Vague style bans: "avoid a generic AI look"                                | Often swaps one default for another.                                                                                              | Name the specific things to avoid, or the style wanted.                                   |

## Depends on the target

Models differ in _opposite_ directions here, so look for each in the target's guide and don't act without it:

- **Verification**: "double-check your work" is wasted on some models and needed on others. A specific check ("run the tests") is nearly always worth keeping.
- **Progress updates**: some models narrate too much, others go silent. "Don't narrate" written for the first kind hurts the second.
- **Length and detail**: some run long and need limits, others run terse and need permission to be complete.
- **Autonomy**: some stop to ask too often, others do more than was asked.
- **Delegation to subagents**: some overuse it, others need encouragement.
- **Searching and reading**: some over-research, others answer from memory.
- **Formatting rules**: check how literally the target takes them. A blanket ban can remove structure readers need.

## Looks stale but isn't

Keep the substance of these, even when written in capitals. Lowering the volume is fine.

- Rules with a business, legal, safety or data reason, and the reason itself.
- Approval steps before destructive, irreversible or outward-facing actions.
- Exact commands and strict sequences for fragile operations.
- Formats read by a program, and hard limits set by something outside the skill, such as a form's character count.
- Facts about the user's environment: names, paths, schemas, conventions, audience.
- Prohibitions against a failure the user has seen on the target model.
- Trigger wording in the description. Mild urgency there can be deliberate.

If you can't tell whether a line is a rule or a leftover, keep it and list it in the report as a question.

## Smaller or faster targets

Moving to a smaller model often means adding, within what the guide supports: explicit steps in order, one or two worked examples, defined terms in place of implied ones, a specific check before finishing, and scripts for anything that must be computed exactly. Before removing scaffolding, look for evidence that this target doesn't need it.

## Changing platform

`SKILL.md` with `name` and `description` is a shared open format, so the body mostly carries over. Check these against the target platform's current docs:

- **Frontmatter**: fields outside the shared format may be ignored or rejected. Codex, for example, keeps extras in `agents/openai.yaml`.
- **Tool names**: `AskUserQuestion`, `Task`/`Agent`, `Read`, `WebFetch`, `TodoWrite` and MCP names in one vendor's syntax. Naming the action ("ask the user", "search the files") carries over better than naming a tool.
- **Paths and files**: `.claude/skills` and `CLAUDE.md` against `.agents/skills` and `AGENTS.md`.
- **Invocation**: slash commands, `$skill` or `@skill`, argument placeholders such as `$ARGUMENTS`, and inline command execution.
- **Discovery limits**: how much of the description the platform shows the model, and whether the name alone has to carry the trigger.
- **Subagents, hooks and sandbox rules**: if there's no equivalent, write the step so one agent can do it in sequence.
