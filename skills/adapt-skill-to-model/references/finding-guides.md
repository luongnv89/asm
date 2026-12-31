# Finding the official guide

URLs move, so treat these as starting points. If one fails, search for "<model name> prompting guide" and accept only the vendor's own domain. Blog posts and third-party "prompting guides" for new models are often guesses.

## Anthropic (Claude)

- Which model is newest or recommended: `https://platform.claude.com/docs/en/about-claude/models/overview.md`
- Guide per model: `https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-<line>-<version>.md`, for example `prompting-claude-opus-5-6.md`
- General techniques and links to every model guide: `https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices.md`
- Page index: `https://platform.claude.com/llms.txt`
- Writing skills: `https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices.md`
- If a `claude-api` skill is installed, its `shared/prompt-audit.md` and `shared/model-migration.md` hold detailed per-model notes. Useful when the web isn't reachable.

Claude guides mostly address people calling the API directly. Some say their prompt snippets aren't needed inside Claude Code, which has its own prompts. Respect that when the skill runs there.

## OpenAI (GPT, Codex)

- Newest model and its guide: `https://developers.openai.com/api/docs/guides/latest-model`
- Prompting guide: `https://developers.openai.com/api/docs/guides/prompt-guidance.md`. Older models: the same page with `?model=<id>`
- Skills in Codex: `https://learn.chatgpt.com/docs/build-skills.md`

## Google (Gemini)

- Newest model: `https://ai.google.dev/gemini-api/docs/latest-model`
- Prompting: `https://ai.google.dev/gemini-api/docs/prompting-strategies`
- Migration: `https://docs.cloud.google.com/gemini/platform/models/migrate`
- Skills in Gemini CLI: `https://geminicli.com/docs/cli/creating-skills/`

The Google Cloud pages are long and start with navigation, so a fetch can return only menus. Ask for a later part of the page or use the `ai.google.dev` version.

## Any other vendor

Search for the model name with "prompting guide", "best practices" or "model card" on the vendor's domain, its GitHub organization, or its Hugging Face model page. For open models the model card and chat template are often the only guide.

## Getting the full text

- Prefer the `.md` version of a page.
- Fetch tools that summarize can drop details. Ask for the exact wording of the recommendations and prompt snippets, and fetch again for any section that came back as a one-line summary.
- Confirm the page is about the model you want. A generic URL can redirect to a newer or older model's guide.
- Follow "what's new" and "migration" links from the guide. Behavior changes are often there and not in the prompting page.
